// node test/beta.test.mjs : /beta lists sign-ups from real SQL, escapes them, and survives a failed read.
import worker from "../src/index.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", publicKey)), kid: "k1" };
globalThis.fetch = async () => Response.json({ keys: [jwk] });
const h = enc({ alg: "RS256", kid: "k1" });
const p = enc({ aud: ["aud123"], iss: "https://team.cloudflareaccess.com", exp: Math.floor(Date.now() / 1000) + 600, email: "joel@example.com" });
const sig = Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(`${h}.${p}`))).toString("base64url");
const base = { TEAM_DOMAIN: "team.cloudflareaccess.com", POLICY_AUD: "aud123", ADMIN_EMAILS: "joel@example.com" };
const get = (path, DB) => worker.fetch(new Request(`https://x${path}`, { headers: { "Cf-Access-Jwt-Assertion": `${h}.${p}.${sig}` } }), { ...base, DB });

const sq = new DatabaseSync(":memory:");
sq.exec(readFileSync(new URL("../../contact-worker/schema.sql", import.meta.url), "utf8"));
const now = new Date().toISOString().slice(0, 16).replace("T", " ");
sq.prepare("INSERT INTO beta_signups VALUES (?, ?, ?)").run("a<b>@example.com", "fieldade-beta", now);
sq.prepare("INSERT INTO beta_signups VALUES (?, ?, ?)").run("old@example.com", "fieldade-beta", "2020-01-01 00:00");
const DB = { prepare: (sql) => ({ all: async () => ({ results: sq.prepare(sql).all().map((r) => ({ ...r })) }) }) };

const html = await (await get("/beta", DB)).text();
assert.match(html, /<b>2<\/b><span>Signed up<\/span>/);
assert.match(html, /<b>1<\/b><span>Last 7 days<\/span>/);
assert.match(html, /a&lt;b&gt;@example\.com, old@example\.com/, "newest first, escaped");
assert.ok(!html.includes("a<b>@"), "raw address never in the page");

const down = { prepare: () => ({ all: async () => { throw new Error("D1 down"); } }) };
const bad = await get("/beta", down);
assert.equal(bad.status, 200);
assert.match(await bad.text(), /Beta sign-ups could not load/);
console.log("beta ok");
