// One-off: renders public/brand/og-default.png, the default link-preview image (1200x630).
// Run: node scripts/make-og-default.mjs
import sharp from 'sharp';
import { readFileSync } from 'node:fs';

const site = JSON.parse(readFileSync(new URL('../src/data/site.json', import.meta.url)));
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630">
  <rect width="1200" height="630" fill="#f7f5f0"/>
  <rect x="0" y="0" width="24" height="630" fill="#1a7f37"/>
  <text x="100" y="290" font-family="Helvetica Neue, Arial, sans-serif" font-size="76" font-weight="700" fill="#16181d">${esc(site.legalName)}</text>
  <text x="100" y="380" font-family="Helvetica Neue, Arial, sans-serif" font-size="44" fill="#1a7f37">${esc(site.tagline)}</text>
  <text x="100" y="540" font-family="Menlo, monospace" font-size="32" fill="#5c616b">embry.dev</text>
</svg>`;

await sharp(Buffer.from(svg)).png().toFile(new URL('../public/brand/og-default.png', import.meta.url).pathname);
console.log('wrote public/brand/og-default.png');
