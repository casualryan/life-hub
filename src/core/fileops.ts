import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Db } from "./db.ts";

/** One step of a plan, with exact paths. */
export type FileOp =
  | { type: "create_folder"; path: string }
  | { type: "move"; from: string; to: string }
  | { type: "trash"; path: string };

export interface FilePlan {
  id: number;
  created_at: string;
  summary: string;
  operations: FileOp[];
  /** pending: waiting for the user. done/partial: carried out (partial = stopped at a problem). */
  status: "pending" | "done" | "partial" | "cancelled" | "undone";
  /** How many steps were carried out, and what stopped it if anything did. */
  completed: number;
  problem: string | null;
  /** Shown after undo when something could not be put back. */
  undoNote: string | null;
}

export interface FileOpsOptions {
  /** Folders Petunia may work inside (the user's home, other drives). */
  roots: () => string[];
  /** Folders inside the roots that are off limits (application data, this app's own database). */
  blocked: () => string[];
  /** Sends a file or folder to the Recycle Bin. */
  trash: (path: string) => Promise<void>;
}

const MAX_OPS = 200;

/** Files and folders that typically hold keys or passwords. Their contents are never read. */
export function looksSecret(p: string): boolean {
  const parts = p.toLowerCase().split(/[\\/]+/);
  const name = parts[parts.length - 1] ?? "";
  if (parts.some((x) => x === ".ssh" || x === ".gnupg" || x === ".aws" || x === ".azure" || x === ".kube")) return true;
  if (/^\.env(\.|$)/.test(name) || /^id_(rsa|dsa|ecdsa|ed25519)/.test(name)) return true;
  return /\.(pem|key|pfx|p12|kdbx|ppk|keystore|jks)$/.test(name) || /^(credentials|secrets?)(\.[a-z]+)?$/.test(name) || /wallet\.dat$/.test(name);
}

function inside(root: string, p: string): boolean {
  const rel = relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** What the model may send: a destination can be a folder to move into, or a full new path. */
export interface RawOp {
  action?: string;
  path?: string;
  destination?: string;
}

/**
 * File changes proposed by the assistant. Nothing is touched when a plan is
 * proposed; the user approves it, and an approved plan can be undone.
 * Existing files are never overwritten, and deleting means the Recycle Bin.
 */
export class FilePlans {
  constructor(private db: Db, private opts: FileOpsOptions) {
    db.exec(`CREATE TABLE IF NOT EXISTS file_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      summary TEXT NOT NULL,
      operations TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      completed INTEGER NOT NULL DEFAULT 0,
      problem TEXT,
      created_dirs TEXT NOT NULL DEFAULT '[]',
      undo_note TEXT
    )`);
  }

  private allowed(p: string): boolean {
    return isAbsolute(p) && this.opts.roots().some((r) => inside(r, p)) && !this.opts.blocked().some((b) => inside(b, p));
  }

  /** A path whose contents may be read: inside the user's folders, and not something that holds keys or passwords. */
  readable(p: string): boolean {
    return this.allowed(p) && !looksSecret(p);
  }

  /** A path that may be moved or trashed: allowed, and not one of the top-level roots themselves. */
  private movable(p: string): boolean {
    return this.allowed(p) && !this.opts.roots().some((r) => relative(r, p) === "");
  }

  /** Checks a proposal and stores it as pending. Throws with every problem found, so the model can correct the plan. */
  propose(summary: string, raw: RawOp[]): FilePlan {
    if (!Array.isArray(raw) || !raw.length) throw new Error("A plan needs at least one operation.");
    if (raw.length > MAX_OPS) throw new Error(`A plan can have at most ${MAX_OPS} operations. Split it up.`);
    const problems: string[] = [];
    const ops: FileOp[] = [];
    const willExist = new Set<string>(); // folders and files this plan creates
    const willLeave = new Set<string>(); // paths this plan moves away or trashes
    const isFolderThen = (p: string) => willExist.has("dir:" + p) || (existsSync(p) && statSync(p).isDirectory() && !willLeave.has(p));

    raw.forEach((r, i) => {
      const n = `Operation ${i + 1}`;
      const path = r.path ? resolve(r.path) : "";
      if (!r.path || !isAbsolute(r.path)) return void problems.push(`${n}: "path" must be a full path.`);
      // A Scrivener project is a folder of parts that only Scrivener understands: moving the whole
      // project is fine, but nothing inside it may be touched.
      const inProject = (p: string) => /\.scriv[\\/]/i.test(p);
      if (inProject(path) || (r.destination && (inProject(resolve(r.destination)) || (/\.scriv$/i.test(resolve(r.destination)) && existsSync(resolve(r.destination)))))) return void problems.push(`${n}: the inside of a Scrivener project must not be changed. Only Scrivener should do that.`);
      if (r.action === "create_folder") {
        if (!this.allowed(path)) return void problems.push(`${n}: ${path} is outside the folders Life Hub may change.`);
        if (existsSync(path)) return void problems.push(`${n}: ${path} already exists.`);
        willExist.add("dir:" + path);
        ops.push({ type: "create_folder", path });
      } else if (r.action === "move") {
        if (!r.destination || !isAbsolute(r.destination)) return void problems.push(`${n}: "destination" must be a full path.`);
        if (!this.movable(path)) return void problems.push(`${n}: ${path} is outside the folders Life Hub may change.`);
        if (!existsSync(path) || willLeave.has(path)) return void problems.push(`${n}: ${path} does not exist.`);
        const dest = resolve(r.destination);
        // A destination that is (or will be) a folder means "move into it, keeping the name".
        const to = isFolderThen(dest) ? join(dest, basename(path)) : dest;
        if (!this.allowed(to)) return void problems.push(`${n}: ${to} is outside the folders Life Hub may change.`);
        if (to === path) return void problems.push(`${n}: ${path} is already there.`);
        if (inside(path, to)) return void problems.push(`${n}: a folder cannot be moved into itself.`);
        if ((existsSync(to) && !willLeave.has(to)) || willExist.has("file:" + to) || willExist.has("dir:" + to)) {
          return void problems.push(`${n}: something named ${basename(to)} already exists in ${dirname(to)}. Choose a different name; nothing is ever overwritten.`);
        }
        willExist.add("file:" + to);
        willLeave.add(path);
        ops.push({ type: "move", from: path, to });
      } else if (r.action === "trash") {
        if (!this.movable(path)) return void problems.push(`${n}: ${path} is outside the folders Life Hub may change.`);
        if (!existsSync(path) || willLeave.has(path)) return void problems.push(`${n}: ${path} does not exist.`);
        willLeave.add(path);
        ops.push({ type: "trash", path });
      } else {
        problems.push(`${n}: unknown action "${r.action}". Use create_folder, move or trash.`);
      }
    });
    if (problems.length) throw new Error(problems.join(" "));
    const res = this.db
      .prepare("INSERT INTO file_plans(created_at, summary, operations) VALUES(?, ?, ?)")
      .run(new Date().toISOString(), String(summary || "File changes").trim(), JSON.stringify(ops));
    return this.get(Number(res.lastInsertRowid))!;
  }

  get(id: number): FilePlan | null {
    const r = this.db.prepare("SELECT * FROM file_plans WHERE id = ?").get(id) as any;
    if (!r) return null;
    return { id: r.id, created_at: r.created_at, summary: r.summary, operations: JSON.parse(r.operations), status: r.status, completed: r.completed, problem: r.problem ?? null, undoNote: r.undo_note ?? null };
  }

  cancel(id: number): FilePlan | null {
    this.db.prepare("UPDATE file_plans SET status = 'cancelled' WHERE id = ? AND status = 'pending'").run(id);
    return this.get(id);
  }

  /** Carries out a pending plan, one step at a time, stopping at the first problem. */
  async approve(id: number): Promise<FilePlan> {
    const plan = this.get(id);
    if (!plan || plan.status !== "pending") throw new Error("That plan is no longer waiting for approval.");
    // Claimed before any file is touched, so a double click cannot run it twice.
    this.db.prepare("UPDATE file_plans SET status = 'partial' WHERE id = ?").run(id);
    const createdDirs: string[] = [];
    let completed = 0;
    let problem: string | null = null;
    const ensureDir = (dir: string) => {
      const first = mkdirSync(dir, { recursive: true });
      if (first) createdDirs.push(first);
    };
    for (const op of plan.operations) {
      try {
        if (op.type === "create_folder") {
          if (existsSync(op.path)) throw new Error(`${op.path} already exists`);
          ensureDir(op.path);
        } else if (op.type === "move") {
          if (!existsSync(op.from)) throw new Error(`${op.from} is no longer there`);
          if (existsSync(op.to)) throw new Error(`${op.to} already exists, and nothing is ever overwritten`);
          ensureDir(dirname(op.to));
          moveSafely(op.from, op.to);
        } else {
          if (!existsSync(op.path)) throw new Error(`${op.path} is no longer there`);
          await this.opts.trash(op.path);
        }
        completed++;
      } catch (e) {
        problem = `Stopped at step ${completed + 1}: ${(e as Error).message}.`;
        break;
      }
    }
    this.db
      .prepare("UPDATE file_plans SET status = ?, completed = ?, problem = ?, created_dirs = ? WHERE id = ?")
      .run(problem ? "partial" : "done", completed, problem, JSON.stringify(createdDirs), id);
    return this.get(id)!;
  }

  /** Puts back what an approved plan did, newest step first. Items sent to the Recycle Bin stay there. */
  undo(id: number): FilePlan {
    const r = this.db.prepare("SELECT * FROM file_plans WHERE id = ?").get(id) as any;
    const plan = this.get(id);
    if (!plan || (plan.status !== "done" && plan.status !== "partial")) throw new Error("That plan has nothing to undo.");
    const notes: string[] = [];
    let trashed = 0;
    for (const op of plan.operations.slice(0, plan.completed).reverse()) {
      if (op.type === "move") {
        try {
          if (!existsSync(op.to)) throw new Error("it is no longer where it was moved to");
          if (existsSync(op.from)) throw new Error("something else now has its old name");
          mkdirSync(dirname(op.from), { recursive: true });
          moveSafely(op.to, op.from);
        } catch (e) {
          notes.push(`${basename(op.to)} was not moved back: ${(e as Error).message}.`);
        }
      } else if (op.type === "trash") {
        trashed++;
      }
    }
    // Folders the plan created are removed only if they are empty again.
    for (const dir of (JSON.parse(r.created_dirs) as string[]).reverse()) removeEmptyTree(dir);
    if (trashed) notes.push(`${trashed} ${trashed === 1 ? "item is" : "items are"} in the Recycle Bin; restore ${trashed === 1 ? "it" : "them"} from there.`);
    this.db.prepare("UPDATE file_plans SET status = 'undone', undo_note = ? WHERE id = ?").run(notes.join(" ") || null, id);
    return this.get(id)!;
  }
}

/** Moves without ever replacing anything; copies then removes when the destination is on another drive. */
function moveSafely(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
    rmSync(from, { recursive: true });
  }
}

/** Removes a folder and its subfolders if, and only if, they contain no files. */
function removeEmptyTree(dir: string): void {
  try {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) removeEmptyTree(p);
    }
    rmdirSync(dir); // fails, harmlessly, if anything is still inside
  } catch {
    // Not empty or already gone: leave it.
  }
}
