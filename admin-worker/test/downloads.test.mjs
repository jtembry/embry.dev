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

// Real SQL on in-memory SQLite: the file-to-product CASE runs on real file names.
import { DatabaseSync } from "node:sqlite";
const sq = new DatabaseSync(":memory:");
sq.exec("CREATE TABLE downloads (day TEXT, file TEXT, source TEXT, n INTEGER)");
const ins = sq.prepare("INSERT INTO downloads VALUES (?, ?, ?, ?)");
const today = new Date().toISOString().slice(0, 10);
ins.run(today, "HomeADE-latest.dmg", "web", 4);
ins.run("2020-01-01", "HomeBase-1.2.dmg", "brew", 3);
ins.run(today, "HomeADE-latest-windows-x64-setup.exe", "web", 2);
ins.run("2020-01-01", "HomeADE-mac-arm64.zip", "web", 5);
ins.run(today, "homeade-latest.json", "web", 1);
// The embry.dev download button: its own source, counted as a real download.
ins.run(today, "HomeADE-1.2.dmg", "site", 6);
// HomeADE updating itself: listed by source, left out of every download number.
ins.run(today, "HomeADE-latest.dmg", "update", 7);
ins.run("2020-01-01", "HomeADE-latest-windows-x64-setup.exe", "update", 2);
const env2 = { ...env, CF_API_TOKEN: "t", DB: { prepare: (sql) => ({ all: async () => ({ results: sq.prepare(sql).all().map((r) => ({ ...r })) }) }) } };
const get2 = (path) => worker.fetch(new Request(`https://x${path}`, { headers: { "Cf-Access-Jwt-Assertion": `${h}.${p}.${sig}` } }), env2);
const stats = await (await get2("/api/stats")).json();
const bp = Object.fromEntries(stats.downloads.byProduct.map((r) => [r.product, r.n]));
assert.deepEqual(bp, { "HomeADE for Mac": 18, "HomeADE for Windows (beta)": 2, Other: 1 });
assert.equal(stats.downloads.byProduct.reduce((a, r) => a + r.n, 0), 21, "product sums equal total");
assert.equal(stats.downloads.byProduct.find((r) => r.product === "HomeADE for Mac").last30, 10, "last 30 days leaves out old rows");
assert.equal(stats.downloads.total, 21, "total leaves out self-updates");
assert.equal(stats.downloads.last7, 13);
assert.equal(stats.downloads.last30, 13);
assert.deepEqual(stats.downloads.updates, { total: 9, last30: 7 });
assert.deepEqual(Object.fromEntries(stats.downloads.bySource.map((r) => [r.source, r.n])), { web: 12, update: 9, site: 6, brew: 3 }, "every source listed");
assert.equal(stats.downloads.byFile.find((r) => r.file === "HomeADE-latest.dmg").n, 4, "files leave out self-updates");
assert.equal(stats.downloads.days.reduce((a, r) => a + r.n, 0), 13, "days leave out self-updates");
const html = await (await get2("/downloads")).text();
assert.match(html, /App updates, not counted above: 9 all time, 7 in the last 30 days\./);
assert.match(html, /Products and HomeADE Setup link the Mac app\./);
assert.doesNotMatch(html, /no longer links/);
assert.match(html, /Where from[\s\S]*<td[^>]*>site<\/td>[\s\S]*By product/);
assert.match(html, /"site" is the download button on embry\.dev; "web" is other direct links/);
assert.match(html, /By product[\s\S]*HomeADE for Windows \(beta\)[\s\S]*Which file/);
const ov = await (await get2("/")).text();
assert.match(ov, /HomeADE for Mac downloads/);
assert.match(ov, /HomeADE for Windows downloads/);
console.log("downloads: all checks passed");
