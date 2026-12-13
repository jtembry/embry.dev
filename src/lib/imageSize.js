// Width and height of a JPEG under public/, read at build time so the browser can hold its place
// before the photo loads. Returns {} for a missing, non-JPEG or malformed file, so the page still builds.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function imageSize(src) {
  let b;
  try { b = readFileSync(join(process.cwd(), 'public', src)); } catch { return {}; }
  if (b[0] !== 0xff || b[1] !== 0xd8) return {};
  // Walk the segments to the start-of-frame marker (C0–CF, except C4, C8 and CC).
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const m = b[i + 1];
    const length = b.readUInt16BE(i + 2); // counts itself, not the two marker bytes
    if (length < 2 || i + 2 + length > b.length) return {};
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      // Length, precision, height and width take the first 7 bytes.
      return length < 7 ? {} : { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
    }
    i += 2 + length;
  }
  return {};
}
