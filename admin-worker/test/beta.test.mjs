// node test/beta.test.mjs : /beta lists sign-ups from real SQL, escapes them, drafts the invite email, and survives a failed read.
import worker from "../src/index.js";
import { inviteDraft, testflightLink } from "../src/beta.js";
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
const get = (path, DB, vars = {}) => worker.fetch(new Request(`https://x${path}`, { headers: { "Cf-Access-Jwt-Assertion": `${h}.${p}.${sig}` } }), { ...base, ...vars, DB });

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

// The invite email: one draft, the link only when it is a real TestFlight link.
const LINK = "https://testflight.apple.com/join/AbC123";
const d = inviteDraft(LINK);
assert.equal(d.subject, "You're in the FieldADE beta");
assert.ok(d.body.includes("You're in the FieldADE beta."));
assert.ok(d.body.includes(`\n${LINK}\n`), "the link on its own line");
assert.ok(d.body.includes("https://embry.dev/fieldade/setup"));
assert.ok(d.body.includes("what got in your way?"));
assert.ok(!/cannot pair/i.test(d.body), "Windows HomeADE can pair a phone");
assert.ok(d.body.includes("https://embry.dev/fieldade/setup#windows") && d.body.includes("Show pairing code…"), "the Windows pairing steps");
const WHY = "because you signed up for the FieldADE beta at https://embry.dev/fieldade/beta";
const REMOVE = 'reply with the word "remove"';
assert.ok(d.body.includes("\nRegards,\nJoel\n\n--\n"), "the sign-off, then the footer");
assert.ok(d.body.includes(WHY) && d.body.includes(REMOVE) && d.body.includes("no more mail"), "with a link: why they got it and how to leave");
assert.ok(d.body.indexOf(WHY) > d.body.indexOf("Regards,\nJoel"), "the footer is under the sign-off");
assert.ok(!/unsubscribe/i.test(d.body), "no automatic unsubscribe is claimed");
assert.ok(d.body.includes("your computer") && !/\bMac\b/.test(d.body), "your computer, never your Mac");
assert.ok(!d.body.includes("[TestFlight link]"));
for (const bad of [undefined, "", "not a url", "http://testflight.apple.com/join/x", "https://testflight.apple.com.evil.example/join/x", "https://evil.example/testflight.apple.com", "https://u:p@testflight.apple.com/join/x", "https://testflight.apple.com:8443/join/x", "javascript:alert(1)"]) {
  assert.equal(testflightLink(bad), "", `rejected: ${bad}`);
  const b = inviteDraft(bad).body;
  assert.ok(b.includes("\n[TestFlight link]\n"), `placeholder for: ${bad}`);
  assert.ok(b.includes(WHY) && b.includes(REMOVE), `no link: why they got it and how to leave, for: ${bad}`);
  if (bad) assert.ok(!b.includes(bad), `bad link never in the body: ${bad}`);
}

assert.match(html, /<h2>Copy all<\/h2>[\s\S]*<h2>Invite email<\/h2>/, "invite section under Copy all");
assert.match(html, /Subject:<\/span> You&#39;re in the FieldADE beta/);
assert.match(html, /<textarea readonly[^>]*>Hello,/);
assert.ok(html.includes("[TestFlight link]") && html.includes("The TestFlight link is not set."), "no var: placeholder and a note");
assert.match(html, /addresses in Bcc/);
assert.ok(html.includes("reply with the word &quot;remove&quot;") && !html.includes('reply with the word "remove"'), "the body is escaped in the page");
assert.match(html, /Leave anyone who replied &quot;remove&quot; out of the launch note\./);
assert.ok(!/<script/i.test(html), "no client script");
const set = await (await get("/beta", DB, { TESTFLIGHT_URL: LINK })).text();
assert.ok(set.includes(LINK) && !set.includes("[TestFlight link]") && !set.includes("link is not set"), "var set: the link, no note");
const evil = await (await get("/beta", DB, { TESTFLIGHT_URL: 'https://evil.example/"><script>x</script>' })).text();
assert.ok(!evil.includes("evil.example") && evil.includes("The TestFlight link is not set."), "a wrong host is dropped");

const down = { prepare: () => ({ all: async () => { throw new Error("D1 down"); } }) };
const bad = await get("/beta", down);
assert.equal(bad.status, 200);
assert.match(await bad.text(), /Beta sign-ups could not load/);
console.log("beta ok");
