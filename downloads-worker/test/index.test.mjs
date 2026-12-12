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
  assert.deepEqual((await get("/HomeADE.dmg")).keys, ["HomeADE.dmg"]);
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
