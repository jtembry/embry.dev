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
