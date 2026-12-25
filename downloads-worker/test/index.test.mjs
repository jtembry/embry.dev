import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

async function get(path) {
  const keys = [];
  const env = { BUCKET: { get: async (key) => (keys.push(key), null) } };
  const response = await worker.fetch(new Request(`https://example.com${path}`), env, {});
  return { status: response.status, keys };
}

test("a bad % escape is a 404", async () => {
  assert.deepEqual(await get("/%E0.dmg"), { status: 404, keys: [] });
});

test("a dot-dot path is a 404", async () => {
  // The URL parser turns /../x.dmg into /x.dmg, which the stub bucket does not have.
  assert.equal((await get("/../x.dmg")).status, 404);
  // An encoded slash survives parsing and is refused before the bucket.
  assert.deepEqual(await get("/..%2Fx.dmg"), { status: 404, keys: [] });
});

test("a valid name reaches the bucket", async () => {
  assert.deepEqual((await get("/HomeADE-1.2.dmg")).keys, ["HomeADE-1.2.dmg"]);
});

// R2 leaves "body" off the object when a condition such as If-None-Match matches.
async function getManifest(extra) {
  const object = { httpEtag: '"abc"', size: 2, writeHttpMetadata() {}, ...extra };
  const env = { BUCKET: { get: async () => object } };
  return worker.fetch(new Request("https://example.com/homeade-latest.json"), env, {});
}

test("the update file with no body is a 304", async () => {
  const response = await getManifest({});
  assert.equal(response.status, 304);
  assert.equal(await response.text(), "");
  assert.equal(response.headers.get("cache-control"), "no-cache");
  assert.equal(response.headers.get("content-type"), "application/json");
});

test("the update file with a body is a 200", async () => {
  const response = await getManifest({ body: "{}" });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "{}");
});

// HomeADE.dmg reads the update file only; env has no DB, so counting it would throw.
async function getLatest(manifest, method = "GET") {
  const keys = [];
  const object = manifest === null ? null : { json: async () => JSON.parse(manifest) };
  const env = { BUCKET: { get: async (key) => (keys.push(key), object) } };
  const response = await worker.fetch(new Request("https://example.com/HomeADE.dmg", { method }), env, {});
  assert.deepEqual(keys, ["homeade-latest.json"]);
  return response;
}

const dmg = "https://downloads.embry.dev/HomeADE-1.2.dmg";
const mac = (url) => JSON.stringify({ mac: { url } });

test("HomeADE.dmg redirects to the latest Mac build (GET and HEAD)", async () => {
  for (const method of ["GET", "HEAD"]) {
    const response = await getLatest(mac(dmg), method);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), `${dmg}?from=site`);
    assert.equal(response.headers.get("cache-control"), "no-cache");
  }
});

test("HomeADE.dmg with no update file or no Mac entry is a 404", async () => {
  for (const manifest of [null, "{}", "not json"]) {
    assert.equal((await getLatest(manifest)).status, 404);
  }
});

test("HomeADE.dmg with a bad url is a 404", async () => {
  for (const url of [7, "https://example.com/x.dmg", "http://downloads.embry.dev/x.dmg", "https://downloads.embry.dev/x.exe"]) {
    assert.equal((await getLatest(mac(url))).status, 404);
  }
});

// A counted download: the source comes from the user agent, and only the source is stored.
async function sourceFor(ua, { method = "GET", range, query = "" } = {}) {
  const binds = [];
  const keys = [];
  const waits = [];
  const object = { httpEtag: '"abc"', size: 4, body: "data", writeHttpMetadata() {}, ...(range ? { range } : {}) };
  const env = {
    BUCKET: { get: async (key) => (keys.push(key), object) },
    DB: { prepare: () => ({ bind: (...args) => (binds.push(args), { run: async () => {} }) }) },
  };
  const headers = {};
  if (ua !== null) headers["user-agent"] = ua;
  if (range) headers.range = "bytes=2-3";
  await worker.fetch(new Request(`https://example.com/HomeADE-1.2.dmg${query}`, { method, headers }), env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.deepEqual(keys, ["HomeADE-1.2.dmg"], "the query never reaches the file lookup");
  assert.ok(binds.length <= 1);
  if (binds.length) assert.equal(binds[0].length, 3, "day, file, source: no user agent");
  return binds.length ? binds[0][2] : null;
}

test("Homebrew is brew, even on top of Node", async () => {
  assert.equal(await sourceFor("Homebrew/4.4.0 (Macintosh; arm64 Mac OS X 15.1) curl/8.7.1"), "brew");
  assert.equal(await sourceFor("node homebrew"), "brew");
});

test("HomeADE's updater is update", async () => {
  for (const ua of ["node", "Node", "undici", "node/22.11.0", "undici/6.19", "HomeADE/0.5.40", "homeade-updater", " node "]) {
    assert.equal(await sourceFor(ua), "update", ua);
  }
});

test("everything else is web", async () => {
  for (const ua of [
    null,
    "",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
    "Mozilla/5.0 (X11; Linux x86_64) node/22 Chrome/130.0 Safari/537.36",
    "node-fetch/1.0 (+https://github.com/bitinn/node-fetch)",
    "nodejs",
    "curl/8.7.1",
    "MyHomeADE/1.0",
  ]) {
    assert.equal(await sourceFor(ua), "web", String(ua));
  }
});

const safari = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

test("a web download with ?from=site is site", async () => {
  assert.equal(await sourceFor(safari, { query: "?from=site" }), "site");
  assert.equal(await sourceFor(null, { query: "?x=1&from=site" }), "site");
});

test("any other from value stays web", async () => {
  for (const query of ["?from=Site", "?from=site%20", "?from=evil", "?from=", "?from=evil&from=site", "?site"]) {
    assert.equal(await sourceFor(safari, { query }), "web", query);
  }
});

test("from=site does not rename brew or update, or count a bot", async () => {
  assert.equal(await sourceFor("Homebrew/4.4.0 curl/8.7.1", { query: "?from=site" }), "brew");
  assert.equal(await sourceFor("node", { query: "?from=site" }), "update");
  assert.equal(await sourceFor("Googlebot/2.1", { query: "?from=site" }), null);
});

test("bots, HEAD and partial ranges are still not counted", async () => {
  assert.equal(await sourceFor("Googlebot/2.1"), null);
  assert.equal(await sourceFor("node", { method: "HEAD" }), null);
  assert.equal(await sourceFor("node", { range: { offset: 2, length: 2 } }), null);
});
