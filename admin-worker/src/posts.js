// Post drafts for X and Bluesky, one pair per release (card MAR-13). The text comes from the same builder as
// scripts/release-post.mjs. The release notes are bundled at deploy, so the list is as new as the last admin deploy.
// Text only: nothing here posts, and there is no script on the page (select the text and copy).
import { esc } from "./layout.js";
import { PRODUCTS, LIMITS, postFor } from "../../scripts/release-post-text.mjs";
import homeade from "../../src/data/homeade-releases.json" with { type: "json" };
import fieldade from "../../src/data/fieldade-releases.json" with { type: "json" };

const RELEASES = { fieldade, homeade };
export const NEWEST = 5;

// [{ product, name, releases: [{ version, date, posts: [{ site, limit, text }] }] }], newest first.
export function posts(data = RELEASES) {
  return Object.keys(data).map((product) => ({
    product,
    name: PRODUCTS[product],
    releases: (data[product] ?? []).slice(0, NEWEST).map((entry) => ({
      version: entry.version,
      date: entry.date,
      posts: Object.entries(LIMITS).map(([site, limit]) => ({ site, limit, text: postFor(product, entry, limit) })),
    })),
  }));
}

const BOX = "width:100%;box-sizing:border-box;font:inherit;color:inherit;background:transparent;border:1px solid var(--line);padding:.6rem";

export function postsPage(env, data = RELEASES) {
  const sections = posts(data).map((p) => {
    const body = p.releases.map((r) => {
      const label = `${p.name} ${r.version}`;
      const boxes = r.posts.map((x) => `<p class="dim" style="margin:.5rem 0 .25rem">${esc(x.site)} &middot; ${x.text.length}/${x.limit}</p>
<textarea readonly rows="${x.text.split("\n").length + 4}" aria-label="${esc(`${label} post for ${x.site}`)}" style="${BOX}">${esc(x.text)}</textarea>`).join("\n");
      return `<h3 style="margin:1.5rem 0 0;font-size:1rem">${esc(label)} <span class="dim" style="font-weight:400">${esc(r.date)}</span></h3>\n${boxes}`;
    }).join("\n");
    return `<h2>${esc(p.name)}</h2>\n${body || '<p class="dim">None yet</p>'}`;
  }).join("\n");
  return `<p class="note" style="margin-top:1.25rem">Drafts: nothing is posted from this page. Copy the text and add a 10-20 second clip before you post. The list is as new as the last admin deploy.</p>
${sections}
<p class="note">The newest ${NEWEST} releases of each product. A note that does not fit, or that would tag someone or start a hashtag, is left out.</p>`;
}
