// node test/posts.test.mjs : /posts shows X and Bluesky drafts for the newest releases, each within its limit, escaped, behind the login.
import worker from "../src/index.js";
import { posts, postsPage, NEWEST } from "../src/posts.js";
import { LIMITS } from "../../scripts/release-post-text.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", publicKey)), kid: "k1" };
let calls = 0;
globalThis.fetch = async () => { calls++; return Response.json({ keys: [jwk] }); };
const h = enc({ alg: "RS256", kid: "k1" });
const p = enc({ aud: ["aud123"], iss: "https://team.cloudflareaccess.com", exp: Math.floor(Date.now() / 1000) + 600, email: "joel@example.com" });
const sig = Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(`${h}.${p}`))).toString("base64url");
const env = { TEAM_DOMAIN: "team.cloudflareaccess.com", POLICY_AUD: "aud123", ADMIN_EMAILS: "joel@example.com" };
const data = (name) => JSON.parse(readFileSync(new URL(`../../src/data/${name}-releases.json`, import.meta.url), "utf8"));

// No login: refused, and no page.
const anon = await worker.fetch(new Request("https://x/posts"), env);
assert.ok(anon.status >= 400, "no login is refused");
assert.ok(!(await anon.text()).includes("<textarea"));

const res = await worker.fetch(new Request("https://x/posts", { headers: { "Cf-Access-Jwt-Assertion": `${h}.${p}.${sig}` } }), env);
assert.equal(res.status, 200);
assert.match(res.headers.get("Content-Security-Policy"), /^default-src 'none'/, "the strict policy, unchanged");
const html = await res.text();
assert.equal(calls, 1, "one outside call: the Access keys, nothing from the page");
assert.match(html, /<a href="\/posts" aria-current="page">Posts<\/a>/);
for (const [product, name] of [["homeade", "HomeADE"], ["fieldade", "FieldADE"]]) {
  const list = data(product);
  assert.ok(html.includes(`${name} ${list[0].version}`), `newest ${name} version`);
  assert.ok(html.includes(list[0].date), `newest ${name} date`);
  if (list[NEWEST]) assert.ok(!html.includes(`>${name} ${list[NEWEST].version} <`), `only the newest ${NEWEST} of ${name}`);
  assert.ok(html.includes(`https://embry.dev/${product}/releases`));
}
assert.ok(!/<script/i.test(html), "no client script");
assert.match(html, /nothing is posted from this page/);
assert.match(html, /10-20 second clip/);
assert.match(html, /as new as the last admin deploy/);

// Every draft on the page is within its limit, and the count shown is its length.
let drafts = 0;
for (const prod of posts()) {
  assert.ok(prod.releases.length >= 1 && prod.releases.length <= NEWEST);
  for (const r of prod.releases) {
    assert.deepEqual(r.posts.map((x) => x.site), Object.keys(LIMITS));
    for (const x of r.posts) {
      drafts++;
      assert.equal(x.limit, LIMITS[x.site]);
      assert.ok(x.text.length <= x.limit, `${prod.name} ${r.version} ${x.site}: ${x.text.length}/${x.limit}`);
      assert.ok(html.includes(`${x.site} &middot; ${x.text.length}/${x.limit}`));
    }
  }
}
assert.equal((html.match(/<textarea readonly /g) ?? []).length, drafts, "one readonly box per draft");

// Markup in the notes never reaches the page raw, and cannot close the box.
const evil = postsPage(env, { homeade: [{ version: '9.9"><i>', date: "<u>2026</u>", title: "A <b>bold</b> title", notes: ["</textarea><script>alert(1)</script>", "Tom & Jerry's."] }], fieldade: [] });
assert.ok(!/<script|<b>|<i>|<u>/.test(evil), "no raw markup");
assert.equal((evil.match(/<\/textarea>/g) ?? []).length, 2, "only the two real closing tags");
assert.ok(evil.includes("&lt;/textarea&gt;&lt;script&gt;alert(1)&lt;/script&gt;"));
assert.ok(evil.includes("A &lt;b&gt;bold&lt;/b&gt; title") && evil.includes("Tom &amp; Jerry&#39;s."));
assert.ok(evil.includes("&lt;u&gt;2026&lt;/u&gt;") && evil.includes("9.9&quot;&gt;&lt;i&gt;"));
assert.match(evil, /<h2>FieldADE<\/h2>\n<p class="dim">None yet<\/p>/, "a product with no releases says so");
console.log("posts ok");
