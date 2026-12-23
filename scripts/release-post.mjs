// Draft the X and Bluesky post text for one release, from the release notes.
// Usage: node scripts/release-post.mjs [homeade|fieldade] [version] [--out <folder>]
// Text only: it posts nothing and adds no clip.
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PRODUCTS = { homeade: 'HomeADE', fieldade: 'FieldADE' };
export const LIMITS = { X: 280, Bluesky: 300 };

const clean = (s) => String(s ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
// A note that would tag someone or start a hashtag is left out.
const tags = (s) => /(^|[^\w])[@#]\w/.test(s);

// The post for one release: name and version, title, whole notes, link.
// Every character counts toward the limit, the link included.
export function postFor(product, entry, limit) {
  const name = PRODUCTS[product];
  if (!name) throw new Error(`Unknown product: ${product}`);
  const head = `${name} ${clean(entry.version)}`;
  const link = `https://embry.dev/${product}/releases`;
  const lines = [head];
  const size = (extra) => [...lines, extra, link].join('\n').length;

  let title = clean(entry.title);
  if (size(title) > limit) {
    const words = title.split(' ');
    while (words.length && size(words.join(' ')) > limit) words.pop();
    title = words.join(' ');
  }
  if (title) lines.push(title);

  for (const raw of entry.notes ?? []) {
    const note = clean(raw);
    if (!note || tags(note)) continue;
    if (size(note) <= limit) lines.push(note);
  }
  return [...lines, link].join('\n');
}

export function localDate(d = new Date()) {
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export function draftFor(product, entry) {
  const parts = Object.entries(LIMITS).map(([site, limit]) => {
    const post = postFor(product, entry, limit);
    return `${site} (${post.length}/${limit})\n\n${post}`;
  });
  return parts.join('\n\n');
}

function fail(line) {
  console.error(line);
  process.exit(1);
}

function main(argv) {
  const words = [];
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') {
      out = argv[++i];
      if (!out) fail('--out needs a folder');
    } else words.push(argv[i]);
  }
  if (words.length > 2) fail('Usage: node scripts/release-post.mjs [homeade|fieldade] [version] [--out <folder>]');
  const product = (words[0] ?? 'homeade').toLowerCase();
  if (!PRODUCTS[product]) fail(`Unknown product: ${words[0]} (use homeade or fieldade)`);

  const file = fileURLToPath(new URL(`../src/data/${product}-releases.json`, import.meta.url));
  const releases = JSON.parse(readFileSync(file, 'utf8'));
  const entry = words[1] ? releases.find((r) => r.version === words[1]) : releases[0];
  if (!entry) fail(`No ${PRODUCTS[product]} release ${words[1] ?? ''}`.trim());

  const draft = draftFor(product, entry);
  if (!out) {
    console.log(draft);
    return;
  }
  let isFolder = false;
  try {
    isFolder = statSync(out).isDirectory();
  } catch {}
  if (!isFolder) fail(`No such folder: ${out}`);
  const path = join(out, `${localDate()} ${PRODUCTS[product]} ${entry.version} post.md`);
  try {
    writeFileSync(path, `${draft}\n\nAdd a 10-20 second clip before posting.\n`, { flag: 'wx' });
  } catch (err) {
    fail(err.code === 'EEXIST' ? `Draft already exists: ${path}` : `Could not write ${path}: ${err.message}`);
  }
  console.log(path);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
