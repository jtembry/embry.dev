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
    assert.equal(response.headers.get("location"), dmg);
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
