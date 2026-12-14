// The list of programs with an open window, for the apps strip. Windows only.
import { execFile } from "node:child_process";

export interface OpenApp {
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
    apps.push({ pid, name, title, path: typeof r.path === "string" && r.path ? r.path : null });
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
