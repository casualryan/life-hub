// Keeping a window at the back of the window order on Windows (backdrop mode).
//
// Before Windows moves or reorders a window it sends that window WM_WINDOWPOSCHANGING with the
// planned change, and the window may edit the plan. Adding the "do not change the order" flag there
// means the window never comes forward at all, so there is nothing to flash. (An earlier attempt let
// Windows raise the window and pushed it back afterwards from another process; that raced and flashed.)
//
// Editing the plan means writing to memory Windows hands us, which plain JavaScript cannot do; the
// koffi library does that part. It is loaded only when backdrop mode is switched on.
import { createRequire } from "node:module";

export const WM_WINDOWPOSCHANGING = 0x0046;
const SWP_NOZORDER = 0x0004;
const SWP_NOSIZE_NOMOVE_NOACTIVATE = 0x0013;
const HWND_TOP = 0n;
const HWND_BOTTOM = 1n;
/** Where `flags` sits inside WINDOWPOS: after two pointers and four ints. */
export const flagsOffset = (pointerBytes: number) => pointerBytes * 2 + 16;

export function loadKoffi(): any {
  const req = typeof require === "function" ? require : createRequire(process.cwd() + "/");
  return req("koffi");
}

/** A pointer-sized value as Windows passed it (little-endian bytes) → an address. */
export function addressFrom(raw: Buffer): bigint {
  return raw.length >= 8 ? raw.readBigUInt64LE(0) : BigInt(raw.readUInt32LE(0));
}

/** Adds "leave the window order alone" to the planned change at this address. Returns whether it changed anything. */
export function forbidReorder(koffi: any, windowPos: bigint, pointerBytes = 8): boolean {
  if (!windowPos) return false;
  const at = flagsOffset(pointerBytes);
  const flags = koffi.decode(windowPos, at, "uint32") as number;
  if (flags & SWP_NOZORDER) return false;
  koffi.encode(windowPos, at, "uint32", flags | SWP_NOZORDER);
  return true;
}

/** The parts of an Electron window this needs (so tests can stand in for it). */
export interface PinnableWindow {
  getNativeWindowHandle(): Buffer;
  hookWindowMessage(message: number, callback: (wParam: Buffer, lParam: Buffer) => void): void;
  unhookWindowMessage(message: number): void;
}

export interface BackPin {
  /** Bring the window in front of everything and let it behave normally until `sink`. */
  lift(): void;
  /** Keep it wherever it is in the window order from now on (until `lift` or `release`). */
  hold(): void;
  /** Send it to the back and hold it there. */
  sink(): void;
  /** Stop holding it; the window goes back to normal. */
  release(): void;
  /** How many times Windows tried to reorder the window and was told no. */
  refusals(): number;
}

/** Gives control over whether Windows may reorder the window. Windows only; throws if the pieces are missing. */
export function pinToBack(win: PinnableWindow, koffi: any = loadKoffi()): BackPin {
  const user32 = koffi.load("user32.dll");
  const SetWindowPos = user32.func("bool __stdcall SetWindowPos(void *hWnd, void *hWndInsertAfter, int X, int Y, int cx, int cy, uint32_t uFlags)");
  const hwnd = addressFrom(win.getNativeWindowHandle());
  const pointerBytes = process.arch === "ia32" ? 4 : 8;
  let holding = false;
  let refused = 0;
  win.hookWindowMessage(WM_WINDOWPOSCHANGING, (_wParam, lParam) => {
    if (!holding) return;
    try {
      if (forbidReorder(koffi, addressFrom(lParam), pointerBytes)) refused++;
    } catch {}
  });
  const place = (after: bigint) => {
    const was = holding;
    holding = false; // our own move must get through
    try {
      SetWindowPos(hwnd, after, 0, 0, 0, 0, SWP_NOSIZE_NOMOVE_NOACTIVATE);
    } finally {
      holding = was;
    }
  };
  const pin: BackPin = {
    lift() {
      holding = false;
      place(HWND_TOP);
    },
    hold() {
      holding = true;
    },
    sink() {
      place(HWND_BOTTOM);
      holding = true;
    },
    release() {
      holding = false;
      win.unhookWindowMessage(WM_WINDOWPOSCHANGING);
    },
    refusals: () => refused,
  };
  return pin;
}

/** For the self-test: is window `a` behind window `b` right now? */
export function isBehind(koffi: any, a: Buffer, b: Buffer): boolean {
  const user32 = koffi.load("user32.dll");
  const GetWindow = user32.func("void * __stdcall GetWindow(void *hWnd, uint32_t uCmd)");
  const target = addressFrom(b);
  let h: bigint = addressFrom(a);
  for (let i = 0; i < 5000; i++) {
    h = BigInt(GetWindow(h, 3) ?? 0); // 3 = the window above this one
    if (!h) return false;
    if (h === target) return true;
  }
  return false;
}
