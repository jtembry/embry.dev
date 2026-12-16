// Small copies of the print photos for the gallery cards (src/components/PrintGallery.astro).
// For every image in public/prints/ it writes public/prints/thumbs/<name> (640 px wide). The main
// photo of a featured print (featured: true in src/content/prints/*.md) also gets
// public/prints/thumbs/1280/<name> (1280 px wide), since its card spans two columns.
// Never enlarges a photo.
// A thumb newer than its source is skipped, so a rerun is cheap. The thumbs are build output
// (.gitignore); `npm run build` runs this first and stops if sharp is missing or a photo fails. Run alone: node scripts/make-print-thumbs.mjs
import { mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = fileURLToPath(new URL('../public/prints/', import.meta.url));
const entries = fileURLToPath(new URL('../src/content/prints/', import.meta.url));

// File names of the featured prints' main photos, read from the entries' front matter.
const featured = new Set();
for (const n of readdirSync(entries).filter((n) => n.endsWith('.md'))) {
  const text = readFileSync(join(entries, n), 'utf8');
  const image = text.match(/^image:\s*["']?\/prints\/([^"'\s]+)/m);
  if (image && /^featured:\s*true\s*$/m.test(text)) featured.add(image[1]);
}

const sizes = [
  { width: 640, dir: join(src, 'thumbs'), wants: () => true },
  { width: 1280, dir: join(src, 'thumbs', '1280'), wants: (name) => featured.has(name) },
];

let sharp;
try {
  sharp = (await import('sharp')).default;
} catch (e) {
  // sharp is a declared dependency (package.json); without it the build stops here.
  console.error(`make-print-thumbs: cannot load sharp, run npm install: ${e.message}`);
  process.exit(1);
}

const mtime = (p) => { try { return statSync(p).mtimeMs; } catch { return 0; } };
const names = readdirSync(src).filter((n) => /\.jpe?g$/i.test(n));
for (const s of sizes) mkdirSync(s.dir, { recursive: true });

let made = 0;
let failed = 0;
for (const name of names) {
  const from = join(src, name);
  for (const s of sizes) {
    if (!s.wants(name)) continue;
    const to = join(s.dir, name);
    if (mtime(to) > mtime(from)) continue;
    try {
      await sharp(from).rotate().resize({ width: s.width, withoutEnlargement: true }).jpeg({ quality: 75, mozjpeg: true }).toFile(to);
      made++;
    } catch (e) {
      failed++;
      console.error(`make-print-thumbs: ${name} at ${s.width} px failed: ${e.message}`);
    }
  }
}
console.log(`make-print-thumbs: ${names.length} photos, ${made} thumbs written${failed ? `, ${failed} failed` : ''}`);
// A photo that cannot be resized fails the build, so a page never ships with a thumb missing.
if (failed) process.exit(1);
