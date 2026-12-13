// node test/traffic.test.mjs : traffic() is cached for 5 minutes, errors are not (no network).
import { traffic } from "../src/traffic.js";
import assert from "node:assert/strict";

const store = new Map();
globalThis.caches = { default: {
  match: async (k) => store.get(k)?.clone(),
  put: async (k, res) => { store.set(k, res); },
} };
let calls = 0, reply;
globalThis.fetch = async () => { calls++; return Response.json(reply); };
const env = { CF_API_TOKEN: "t", CF_ACCOUNT_ID: "a", CF_SITE_TAG: "s" };

reply = { errors: [{ message: "quota" }] };
await assert.rejects(traffic(env), /quota/);
assert.equal(store.size, 0, "an error is not cached");
await assert.rejects(traffic(env), /quota/);
assert.equal(calls, 2, "the next call fetches again");

calls = 0;
const none = { days: [], week: [{ count: 20, sum: { visits: 10 } }], paths: [], refs: [], countries: [], devices: [] };
reply = { data: { viewer: { accounts: [none] } } };
const first = await traffic(env);
assert.deepEqual(await traffic(env), first, "same numbers from the cache");
assert.equal(calls, 1, "fetch ran once");
assert.equal(first.views7, 20);
assert.equal([...store.values()][0].headers.get("Cache-Control"), "max-age=300");
