// The list of programs with an open window, for the apps strip. Windows only.
import { execFile, spawn } from "node:child_process";

export interface OpenApp {
  /** The window's own number in Windows. 0 when only the program is known (the older, one-window-per-program way). */
  hwnd: number;
  pid: number;
  /** Program name, e.g. "chrome". */
  name: string;
  /** Window title, e.g. "Inbox - Google Chrome". */
  title: string;
  /** Path of the program file, when Windows lets us see it (used for the icon). */
  path: string | null;
}

export type Runner = (script: string) => Promise<string>;

/** Windows' own background windows that are not programs the user opened. */
const HIDDEN = new Set(["textinputhost", "applicationframehost", "shellexperiencehost", "searchhost", "startmenuexperiencehost", "systemsettingsbroker", "lockapp", "widgets", "nvidia overlay", "nvidia share"]);

const LIST_SCRIPT =
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " +
  "@(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | " +
  "ForEach-Object { [pscustomobject]@{ pid = $_.Id; name = $_.ProcessName; title = $_.MainWindowTitle; path = $(try { $_.Path } catch { $null }) } }) | ConvertTo-Json -Compress";

export const powershell: Runner = (script) =>
  new Promise((resolve, reject) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });

/** Reads PowerShell's JSON (an array, a single object, or nothing) into a tidy list. */
export function parseWindowList(json: string, ownPids: number[] = []): OpenApp[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json.trim() || "[]");
  } catch {
    return [];
  }
  const rows = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const apps: OpenApp[] = [];
  for (const r of rows as any[]) {
    const pid = Number(r?.pid);
    const name = String(r?.name ?? "").trim();
    const title = String(r?.title ?? "").trim();
    if (!Number.isInteger(pid) || pid <= 0 || !name || !title) continue;
    if (ownPids.includes(pid) || HIDDEN.has(name.toLowerCase()) || /^rzmonitor/i.test(title)) continue; // helper windows, not programs
    const hwnd = Number.isSafeInteger(r?.hwnd) && r.hwnd > 0 ? r.hwnd : 0;
    apps.push({ hwnd, pid, name, title, path: typeof r.path === "string" && r.path ? r.path : null });
  }
  return apps.sort((a, b) => a.name.localeCompare(b.name) || a.title.localeCompare(b.title));
}

export async function listOpenApps(ownPids: number[], run: Runner = powershell): Promise<OpenApp[]> {
  return parseWindowList(await run(LIST_SCRIPT), ownPids);
}

/** The PowerShell that brings a program's window to the front (restoring it if minimized). */
export function activateScript(pid: number): string {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error("Unknown program.");
  return (
    'Add-Type -Namespace LH -Name Win -MemberDefinition \'[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); ' +
    '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);\'; ' +
    `$h = (Get-Process -Id ${pid} -ErrorAction Stop).MainWindowHandle; if ($h -eq 0) { throw 'no window' }; ` +
    "if ([LH.Win]::IsIconic($h)) { [void][LH.Win]::ShowWindowAsync($h, 9) }; [void][LH.Win]::SetForegroundWindow($h)"
  );
}

export async function activateApp(pid: number, run: Runner = powershell): Promise<void> {
  try {
    await run(activateScript(pid));
  } catch {
    throw new Error("That program's window is no longer open.");
  }
}

// ---- every window, not one per program -------------------------------------------
// Windows' process list knows one "main window" per program, so two browser windows showed
// as one. This asks Windows for the windows themselves, using the same rules as its own
// taskbar. A small PowerShell helper stays running and answers requests line by line, so
// the list is cheap to refresh.

/** C# for the helper. Kept to old-compiler syntax (Windows PowerShell 5.1). */
const WINDOWS_CSHARP = String.raw`
using System;
using System.Text;
using System.Runtime.InteropServices;
namespace LifeHub {
  public static class Wins {
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h, int cmd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder s, ref uint size);

    static StringBuilder found;

    static string Clean(string s) { return s.Replace("\t", " ").Replace("\r", " ").Replace("\n", " "); }

    static string PathOf(uint pid) {
      IntPtr p = OpenProcess(0x1000, false, pid);
      if (p == IntPtr.Zero) return "";
      try {
        StringBuilder sb = new StringBuilder(1024);
        uint size = 1024;
        return QueryFullProcessImageName(p, 0, sb, ref size) ? sb.ToString() : "";
      } finally { CloseHandle(p); }
    }

    static bool Each(IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      int ex = GetWindowLong(h, -20);
      bool tool = (ex & 0x80) != 0, appWindow = (ex & 0x40000) != 0;
      if (tool) return true;
      if (GetWindow(h, 4) != IntPtr.Zero && !appWindow) return true;
      int cloaked = 0;
      if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      StringBuilder title = new StringBuilder(512);
      if (GetWindowText(h, title, 512) == 0) return true;
      StringBuilder cls = new StringBuilder(256);
      GetClassName(h, cls, 256);
      string c = cls.ToString();
      if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd") return true;
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      found.Append(h.ToInt64()).Append('\t').Append(pid).Append('\t').Append(IsIconic(h) ? 1 : 0).Append('\t').Append(Clean(PathOf(pid))).Append('\t').Append(Clean(title.ToString())).Append('\n');
      return true;
    }

    public static string List() {
      found = new StringBuilder();
      EnumWindows(new EnumProc(Each), IntPtr.Zero);
      return found.ToString();
    }

    // ---- backdrop mode: Windows' own taskbar hidden on the main screen, Life Hub kept behind other windows ----
    public static bool HidByUs = false;

    public static string Taskbar(bool show) {
      IntPtr t = FindWindow("Shell_TrayWnd", null);
      if (t == IntPtr.Zero) return "none";
      if (show) { ShowWindow(t, 8); HidByUs = false; }
      else { ShowWindow(t, 0); HidByUs = true; }
      return IsWindowVisible(t) ? "shown" : "hidden";
    }

    static bool IsDesktop(IntPtr h) {
      StringBuilder cls = new StringBuilder(64);
      GetClassName(h, cls, 64);
      string c = cls.ToString();
      return c == "Progman" || (c == "WorkerW" && IsWindowVisible(h));
    }

    // Sends a window to the back without taking the keyboard away from it. If that put it
    // under the desktop itself, lifts it to just above the desktop.
    public static string Bottom(long handle) {
      IntPtr h = new IntPtr(handle);
      if (!IsWindow(h)) return "gone";
      SetWindowPos(h, new IntPtr(1), 0, 0, 0, 0, 0x0013);
      IntPtr desk = IntPtr.Zero;
      IntPtr p = GetWindow(h, 3);
      for (int i = 0; i < 3000 && p != IntPtr.Zero; i++) {
        if (IsDesktop(p)) desk = p;
        p = GetWindow(p, 3);
      }
      if (desk != IntPtr.Zero) {
        IntPtr above = GetWindow(desk, 3);
        if (above != IntPtr.Zero && above != h) SetWindowPos(h, above, 0, 0, 0, 0, 0x0013);
        return "lifted";
      }
      return "ok";
    }

    // Windows puts its taskbar back now and then; hide it again if so.
    public static string Keep() {
      IntPtr t = FindWindow("Shell_TrayWnd", null);
      if (t == IntPtr.Zero) return "none";
      if (HidByUs && IsWindowVisible(t)) { ShowWindow(t, 0); return "rehidden"; }
      return IsWindowVisible(t) ? "shown" : "hidden";
    }

    // Right-click menu on the strip: close (asks the program politely, so it can offer to save), minimize, maximize, restore.
    public static string Window(string action, long handle) {
      IntPtr h = new IntPtr(handle);
      if (!IsWindow(h)) return "gone";
      if (action == "close") PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero);
      else if (action == "minimize") ShowWindowAsync(h, 6);
      else if (action == "maximize") ShowWindowAsync(h, 3);
      else if (action == "restore") ShowWindowAsync(h, 9);
      else return "unknown";
      return "ok";
    }

    public static string State(long handle) {
      IntPtr h = new IntPtr(handle);
      if (!IsWindow(h)) return "gone";
      return IsIconic(h) ? "minimized" : IsZoomed(h) ? "maximized" : "normal";
    }

    public static string Activate(long handle) {
      IntPtr h = new IntPtr(handle);
      if (!IsWindow(h)) return "gone";
      if (IsIconic(h)) ShowWindowAsync(h, 9);
      return SetForegroundWindow(h) ? "ok" : "denied";
    }
  }
}`;

/** The helper's program: compile once, then answer "list" and "activate <number>" until its input closes. */
export const HELPER_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
  `Add-Type -TypeDefinition @'${WINDOWS_CSHARP}
'@`,
  "[Console]::Out.WriteLine('ready')",
  "try {",
  "while ($true) {",
  "  $line = [Console]::In.ReadLine()",
  "  if ($null -eq $line) { break }",
  "  try {",
  "    if ($line -eq 'taskbar hide') { [Console]::Out.WriteLine([LifeHub.Wins]::Taskbar($false)) }",
  "    elseif ($line -eq 'taskbar show') { [Console]::Out.WriteLine([LifeHub.Wins]::Taskbar($true)) }",
  "    elseif ($line -match '^window (close|minimize|maximize|restore) (\\d+)$') { [Console]::Out.WriteLine([LifeHub.Wins]::Window($Matches[1], [long]$Matches[2])) }",
  "    elseif ($line -match '^state (\\d+)$') { [Console]::Out.WriteLine([LifeHub.Wins]::State([long]$Matches[1])) }",
  "    elseif ($line -eq 'keep') { [Console]::Out.WriteLine([LifeHub.Wins]::Keep()) }",
  "    elseif ($line -match '^bottom (\\d+)$') { [Console]::Out.WriteLine([LifeHub.Wins]::Bottom([long]$Matches[1])) }",
  "    elseif ($line -eq 'list') { [Console]::Out.Write([LifeHub.Wins]::List()) }",
  "    elseif ($line -match '^activate (\\d+)$') { [Console]::Out.WriteLine([LifeHub.Wins]::Activate([long]$Matches[1])) }",
  "    else { [Console]::Out.WriteLine('error unknown request') }",
  "  } catch { [Console]::Out.WriteLine('error ' + ($_.Exception.Message -replace '\\s+', ' ')) }",
  "  [Console]::Out.WriteLine('<<end>>')",
  "}",
  // If Life Hub goes away for any reason while the taskbar is hidden, put it back.
  "} finally { if ([LifeHub.Wins]::HidByUs) { [void][LifeHub.Wins]::Taskbar($true) } }",
].join("\n");

/** Turns the helper's lines into the list for the strip. */
export function parseHelperList(lines: string[], ownPids: number[] = []): OpenApp[] {
  const apps: OpenApp[] = [];
  for (const line of lines) {
    const [hwnd, pid, , path, ...rest] = line.split("\t");
    const title = rest.join(" ").trim();
    const h = Number(hwnd);
    const p = Number(pid);
    if (!Number.isSafeInteger(h) || h <= 0 || !Number.isInteger(p) || p <= 0 || !title) continue;
    const name = (path ? path.split(/[\\/]/).pop()! : "").replace(/\.exe$/i, "") || "program";
    // Store apps (Calculator, Settings...) all live inside one host program; call them by their title.
    const shown = name.toLowerCase() === "applicationframehost" ? title : name;
    if (ownPids.includes(p) || (HIDDEN.has(name.toLowerCase()) && name.toLowerCase() !== "applicationframehost") || /^rzmonitor/i.test(title)) continue;
    apps.push({ hwnd: h, pid: p, name: shown, title, path: path && name.toLowerCase() !== "applicationframehost" ? path : null });
  }
  return apps.sort((a, b) => a.name.localeCompare(b.name) || a.title.localeCompare(b.title));
}

export const WINDOW_ACTIONS = ["close", "minimize", "maximize", "restore"] as const;
export type WindowAction = (typeof WINDOW_ACTIONS)[number];

export interface HelperProcess {
  write(line: string): void;
  onLine(fn: (line: string) => void): void;
  onExit(fn: () => void): void;
  kill(): void;
}

/** Starts the real helper on Windows. */
export function startPowershellHelper(exe = "powershell.exe"): HelperProcess {
  // -EncodedCommand carries the script intact; the script then reads requests from its input.
  const child = spawn(exe, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(HELPER_SCRIPT, "utf16le").toString("base64")], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  let buffer = "";
  const listeners: ((line: string) => void)[] = [];
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk: string) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const line = buffer.slice(0, at).replace(/\r$/, "");
      buffer = buffer.slice(at + 1);
      for (const fn of listeners) fn(line);
    }
  });
  child.stdin!.on("error", () => {});
  return {
    write: (line) => void child.stdin!.write(line + "\n"),
    onLine: (fn) => void listeners.push(fn),
    onExit: (fn) => { child.on("exit", fn); child.on("error", fn); },
    kill: () => child.kill(),
  };
}

/** Talks to the helper: one request at a time, restarting it if it dies, giving up after repeated failures. */
export class WindowLister {
  private proc: HelperProcess | null = null;
  private ready: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private current: { lines: string[]; done: (lines: string[]) => void; fail: (e: Error) => void } | null = null;
  private failures = 0;

  constructor(private start: () => HelperProcess = startPowershellHelper, private timeoutMs = 20_000) {}

  /** False once the helper has failed too often; callers then use the older way. */
  get usable(): boolean {
    return this.failures < 3;
  }

  private boot(): Promise<void> {
    if (this.ready) return this.ready;
    return (this.ready = new Promise<void>((resolve, reject) => {
      let started = false;
      const proc = (this.proc = this.start());
      const timer = setTimeout(() => { if (!started) { reject(new Error("The window helper did not start.")); proc.kill(); } }, this.timeoutMs);
      proc.onLine((line) => {
        if (!started) {
          if (line.trim() === "ready") { started = true; clearTimeout(timer); resolve(); }
          return;
        }
        if (!this.current) return;
        if (line === "<<end>>") { const c = this.current; this.current = null; c.done(c.lines); }
        else this.current.lines.push(line);
      });
      proc.onExit(() => {
        clearTimeout(timer);
        if (this.proc === proc) { this.proc = null; this.ready = null; }
        if (!started) reject(new Error("The window helper could not start."));
        const c = this.current;
        this.current = null;
        c?.fail(new Error("The window helper stopped."));
      });
    }));
  }

  private ask(request: string): Promise<string[]> {
    const run = async () => {
      try {
        await this.boot();
        const lines = await new Promise<string[]>((done, fail) => {
          const timer = setTimeout(() => { this.current = null; this.proc?.kill(); fail(new Error("The window helper did not answer.")); }, this.timeoutMs);
          this.current = { lines: [], done: (l) => { clearTimeout(timer); done(l); }, fail: (e) => { clearTimeout(timer); fail(e); } };
          this.proc!.write(request);
        });
        if (lines[0]?.startsWith("error ")) throw new Error(lines[0].slice(6));
        this.failures = 0;
        return lines;
      } catch (e) {
        this.failures++;
        throw e;
      }
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  async list(ownPids: number[]): Promise<OpenApp[]> {
    return parseHelperList(await this.ask("list"), ownPids);
  }

  /** "ok", "gone" (the window closed) or "denied" (Windows refused to switch). */
  async activate(hwnd: number): Promise<string> {
    if (!Number.isSafeInteger(hwnd) || hwnd <= 0) throw new Error("Unknown window.");
    return (await this.ask(`activate ${hwnd}`))[0] ?? "gone";
  }

  /** Closes, minimizes, maximizes or restores a window. Answers "ok" or "gone". */
  async windowDo(action: WindowAction, hwnd: number): Promise<string> {
    if (!Number.isSafeInteger(hwnd) || hwnd <= 0 || !WINDOW_ACTIONS.includes(action)) throw new Error("Unknown window.");
    return (await this.ask(`window ${action} ${hwnd}`))[0] ?? "gone";
  }

  /** "minimized", "maximized", "normal" or "gone". */
  async windowState(hwnd: number): Promise<string> {
    if (!Number.isSafeInteger(hwnd) || hwnd <= 0) throw new Error("Unknown window.");
    return (await this.ask(`state ${hwnd}`))[0] ?? "gone";
  }

  /** Hides or shows Windows' own taskbar on the main screen. Answers "hidden", "shown" or "none". */
  async taskbar(show: boolean): Promise<string> {
    return (await this.ask(show ? "taskbar show" : "taskbar hide"))[0] ?? "none";
  }

  /** Hides the taskbar again if Windows brought it back. */
  async keepTaskbarHidden(): Promise<string> {
    return (await this.ask("keep"))[0] ?? "none";
  }

  /** Sends a window behind all others without taking the keyboard from it. */
  async sendToBack(hwnd: number): Promise<string> {
    if (!Number.isSafeInteger(hwnd) || hwnd <= 0) throw new Error("Unknown window.");
    return (await this.ask(`bottom ${hwnd}`))[0] ?? "gone";
  }

  stop(): void {
    this.proc?.kill();
    this.proc = null;
    this.ready = null;
  }
}

/** A one-off script that brings one window to the front; used when the helper is refused. */
export function activateWindowScript(hwnd: number): string {
  if (!Number.isSafeInteger(hwnd) || hwnd <= 0) throw new Error("Unknown window.");
  return (
    'Add-Type -Namespace LH -Name Win -MemberDefinition \'[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); ' +
    '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);\'; ' +
    `$h = [IntPtr]::new(${hwnd}); if (-not [LH.Win]::IsWindow($h)) { throw 'no window' }; ` +
    "if ([LH.Win]::IsIconic($h)) { [void][LH.Win]::ShowWindowAsync($h, 9) }; [void][LH.Win]::SetForegroundWindow($h)"
  );
}

/** A one-off script that puts Windows' taskbar back; the last resort if the helper cannot run. */
export const SHOW_TASKBAR_SCRIPT =
  'Add-Type -Namespace LH -Name Bar -MemberDefinition \'[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t); ' +
  '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);\'; ' +
  "$t = [LH.Bar]::FindWindow('Shell_TrayWnd', [NullString]::Value); if ($t -ne [IntPtr]::Zero) { [void][LH.Bar]::ShowWindow($t, 8) }";
