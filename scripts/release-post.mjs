// Draft the X and Bluesky post text for one release, from the release notes.
// Usage: node scripts/release-post.mjs [homeade|fieldade] [version] [--out <folder>]
// Text only: it posts nothing and adds no clip.
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { PRODUCTS, LIMITS, postFor, draftFor } from './release-post-text.mjs';

// The text builders live in release-post-text.mjs (no Node imports) so the admin Worker can use them too.
export { PRODUCTS, LIMITS, postFor, draftFor };

export function localDate(d = new Date()) {
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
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
