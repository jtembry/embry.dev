// The X and Bluesky post text for one release. Pure: no Node imports, so the admin Worker
// (admin-worker/src/posts.js) bundles it as well as the CLI (release-post.mjs).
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

export function draftFor(product, entry) {
  const parts = Object.entries(LIMITS).map(([site, limit]) => {
    const post = postFor(product, entry, limit);
    return `${site} (${post.length}/${limit})\n\n${post}`;
  });
  return parts.join('\n\n');
}
