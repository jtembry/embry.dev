// Width and height of a JPEG under public/, read at build time so the browser can hold its place
// before the photo loads. Returns {} for a missing or non-JPEG file, so the page still builds.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function imageSize(src) {
  let b;
  try { b = readFileSync(join(process.cwd(), 'public', src)); } catch { return {}; }
  if (b[0] !== 0xff || b[1] !== 0xd8) return {};
  // Walk the segments to the start-of-frame marker (C0–CF, except C4, C8 and CC).
  for (let i = 2; i + 9 < b.length && b[i] === 0xff; i += 2 + b.readUInt16BE(i + 2)) {
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
    }
  }
  return {};
}
