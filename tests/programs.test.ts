import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { openDb } from "../src/core/db.ts";
import { findPrograms, parseStartApps, ProgramShelf, scanStartMenu, tidyPrograms } from "../src/core/programs.ts";

test("finds Start menu shortcuts, drops the noise, and merges Store apps", () => {
  const root = mkdtempSync(join(tmpdir(), "startmenu-"));
  mkdirSync(join(root, "Steam"), { recursive: true });
  for (const f of ["Scrivener 3.lnk", "Steam/Steam.lnk", "Steam/Uninstall Steam.lnk", "Steam/Steam Support Center.url", "Notes.txt", "Opera Browser.lnk"]) writeFileSync(join(root, f), "");
  const store = parseStartApps(JSON.stringify([{ Name: "Calculator", AppID: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App" }, { Name: "Steam", AppID: "Valve.Steam_abc123!Steam" }, { Name: "Scrivener 3", AppID: "C:\\Program Files\\Scrivener3\\Scrivener.exe" }]));
  expect(store.map((p) => p.name)).toEqual(["Calculator", "Steam"]);
  const all = tidyPrograms([...scanStartMenu([root, join(root, "missing")]), ...store]);
  expect(all.map((p) => p.name)).toEqual(["Calculator", "Opera Browser", "Scrivener 3", "Steam"]);
  expect(all.find((p) => p.name === "Steam")!.path).toMatch(/Steam\.lnk$/); // the shortcut wins over the Store entry
  expect(all.find((p) => p.name === "Calculator")!.appId).toMatch(/!App$/);
  expect(findPrograms(all, "st").map((p) => p.name)).toEqual(["Steam"]);
  expect(findPrograms(all, "brow").map((p) => p.name)).toEqual(["Opera Browser"]);
  expect(findPrograms(all, "zzz")).toEqual([]);
  expect(parseStartApps("not json")).toEqual([]);
  expect(parseStartApps(JSON.stringify({ Name: "Solo", AppID: "Solo.App_x1!Main" })).length).toBe(1); // one app comes back as an object, not a list
});

test("remembers pins and recently opened programs", () => {
  const shelf = new ProgramShelf(openDb(":memory:"));
  shelf.setPinned("a", true);
  shelf.setPinned("b", true);
  shelf.setPinned("a", false);
  expect(shelf.pinned()).toEqual(["b"]);
  for (const id of ["x", "y", "x"]) shelf.opened(id);
  expect(shelf.recent()).toEqual(["x", "y"]);
});

// On Windows (the build machine, and your PC) the real Start menu is read.
test.runIf(process.platform === "win32")("reads the real Start menu", async () => {
  const { powershell } = await import("../src/core/apps.ts");
  const { START_APPS_SCRIPT } = await import("../src/core/programs.ts");
  const menu = join(process.env.ProgramData ?? "C:\\ProgramData", "Microsoft", "Windows", "Start Menu", "Programs");
  const shortcuts = scanStartMenu([menu]);
  const store = parseStartApps(await powershell(START_APPS_SCRIPT));
  console.log("start menu shortcuts:", shortcuts.length, "store apps:", store.length, tidyPrograms([...shortcuts, ...store]).slice(0, 8).map((p) => p.name).join(", "));
  expect(shortcuts.length).toBeGreaterThan(0);
}, 60_000);
