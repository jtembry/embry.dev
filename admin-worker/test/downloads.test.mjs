// node test/downloads.test.mjs : a failed D1 read shows the error box on /downloads and a 502 on /api/stats (no network).
import worker from "../src/index.js";
import assert from "node:assert/strict";
const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", publicKey)), kid: "k1" };
globalThis.fetch = async () => Response.json({ keys: [jwk] }); // the Access key list
const DB = { prepare: () => ({ all: async () => { throw new Error("D1 <down>"); } }) };
const env = { TEAM_DOMAIN: "team.cloudflareaccess.com", POLICY_AUD: "aud123", ADMIN_EMAILS: "joel@example.com", DB };
const h = enc({ alg: "RS256", kid: "k1" });
const p = enc({ aud: ["aud123"], iss: "https://team.cloudflareaccess.com", exp: Math.floor(Date.now() / 1000) + 600, email: "joel@example.com" });
const sig = Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(`${h}.${p}`))).toString("base64url");
const get = (path) => worker.fetch(new Request(`https://x${path}`, { headers: { "Cf-Access-Jwt-Assertion": `${h}.${p}.${sig}` } }), env);

const page = await get("/downloads");
assert.equal(page.status, 200, "downloads page still renders");
assert.match(page.headers.get("Content-Type"), /text\/html/);
assert.match(await page.text(), /<b>Downloads could not load\.<\/b> <span class="dim">D1 &lt;down&gt;<\/span>/, "failed box, error escaped");

const api = await get("/api/stats");
assert.equal(api.status, 502, "stats answers 502");
assert.match(api.headers.get("Content-Type"), /application\/json/);
assert.equal(api.headers.get("Cache-Control"), "no-store");
assert.deepEqual(await api.json(), { error: "D1 <down>" });

// Sample rows: the product query returns Mac, Windows and Other sums; every other query returns a count row.
const rowsFor = (sql) => sql.includes("AS product") ? [{ product: "HomeADE for Mac", n: 7, last30: 3 }, { product: "HomeADE for Windows (beta)", n: 2, last30: 2 }, { product: "Other", n: 1, last30: 0 }]
  : sql.includes("GROUP BY") ? [] : [{ n: 10 }];
const env2 = { ...env, CF_API_TOKEN: "t", DB: { prepare: (sql) => ({ all: async () => ({ results: rowsFor(sql) }) }) } };
const get2 = (path) => worker.fetch(new Request(`https://x${path}`, { headers: { "Cf-Access-Jwt-Assertion": `${h}.${p}.${sig}` } }), env2);
const stats = await (await get2("/api/stats")).json();
const bp = Object.fromEntries(stats.downloads.byProduct.map((r) => [r.product, r.n]));
assert.deepEqual(bp, { "HomeADE for Mac": 7, "HomeADE for Windows (beta)": 2, Other: 1 });
assert.equal(stats.downloads.byProduct.reduce((a, r) => a + r.n, 0), 10, "product sums equal total");
const html = await (await get2("/downloads")).text();
assert.match(html, /By product[\s\S]*HomeADE for Windows \(beta\)[\s\S]*Which file/);
const ov = await (await get2("/")).text();
assert.match(ov, /HomeADE for Mac downloads/);
assert.match(ov, /HomeADE for Windows downloads/);
console.log("downloads: all checks passed");
