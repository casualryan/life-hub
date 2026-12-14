import { deflateSync } from "node:zlib";
import { nativeImage } from "electron";

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** The Life Hub mark (a mint ring with a dot), drawn in code so no image file has to ship. */
export function trayIcon(size = 32) {
  const rows: number[] = [];
  const mid = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    rows.push(0);
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - mid, y - mid) / (size / 2);
      const cover = (lo: number, hi: number) => Math.max(0, Math.min(1, (d - lo) * size * 0.5, (hi - d) * size * 0.5));
      const a = Math.max(cover(0.62, 0.92), cover(-1, 0.3));
      rows.push(0x86, 0xe3, 0xd3, Math.round(a * 255));
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.from(rows))), chunk("IEND", Buffer.alloc(0))]);
  return nativeImage.createFromBuffer(png);
}
