import { expect, test } from "vitest";
import { addressFrom, flagsOffset, forbidReorder, loadKoffi } from "../src/core/zorder.ts";

test("edits Windows' planned window change in place", () => {
  const koffi = loadKoffi();
  expect(flagsOffset(8)).toBe(32);
  expect(flagsOffset(4)).toBe(24);
  // A stand-in for the WINDOWPOS Windows would hand over: 40 bytes with flags at byte 32.
  const mem = koffi.alloc("uint8_t", 40);
  const at = BigInt(koffi.address(mem));
  koffi.encode(at, 32, "uint32", 0x0013);
  const asWindowsSendsIt = Buffer.alloc(8);
  asWindowsSendsIt.writeBigUInt64LE(at);
  expect(addressFrom(asWindowsSendsIt)).toBe(at);
  expect(forbidReorder(koffi, addressFrom(asWindowsSendsIt))).toBe(true);
  expect(koffi.decode(at, 32, "uint32")).toBe(0x0017); // "do not reorder" added, the rest untouched
  expect(forbidReorder(koffi, at)).toBe(false); // already set: nothing to do
  expect(forbidReorder(koffi, 0n)).toBe(false);
  const small = Buffer.alloc(4);
  small.writeUInt32LE(1234);
  expect(addressFrom(small)).toBe(1234n);
});

test.runIf(process.platform === "win32")("can call Windows' window functions", () => {
  const koffi = loadKoffi();
  const user32 = koffi.load("user32.dll");
  const SetWindowPos = user32.func("bool __stdcall SetWindowPos(void *hWnd, void *hWndInsertAfter, int X, int Y, int cx, int cy, uint32_t uFlags)");
  expect(SetWindowPos(999_999_999n, 1n, 0, 0, 0, 0, 0x13)).toBe(false); // no such window: refused, not crashed
});
