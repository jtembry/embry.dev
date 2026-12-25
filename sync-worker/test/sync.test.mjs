// The planner sync worker against a small in-memory stand-in for D1 (node:sqlite, built into Node).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.js";

// Fake env.DB: D1's prepare/bind/run/all/first/batch over an in-memory SQLite with the real schema, so the
// worker's own SQL runs (the row cap lives in that SQL). Every call is recorded in db.calls.
function fakeDB(seed = {}) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const put = sql.prepare("INSERT INTO rides (trip,id) VALUES (?,?)");
  for (const [trip, ids] of Object.entries(seed)) for (const id of ids) put.run(trip, id);
  const calls = [];
  const count = () => sql.prepare("SELECT COUNT(*) AS n FROM rides").get().n;
  const has = (trip, id) => !!sql.prepare("SELECT 1 FROM rides WHERE trip=? AND id=?").get(trip, id);
  return {
    calls, count, has, sql,
    prepare(text) {
      calls.push({ op: "prepare", sql: text });
      const stmt = {
        sql: text, args: [],
        bind(...args) { stmt.args = args; calls.push({ op: "bind", sql: text, args }); return stmt; },
        async run() { calls.push({ op: "run", sql: text }); sql.prepare(text).run(...stmt.args); return { success: true }; },
        async all() { calls.push({ op: "all", sql: text }); return { results: sql.prepare(text).all(...stmt.args).map((r) => ({ ...r })) }; },
        async first() { calls.push({ op: "first", sql: text }); const r = sql.prepare(text).get(...stmt.args); return r ? { ...r } : null; },
      };
      return stmt;
    },
    // Like D1: the whole batch is one transaction.
    async batch(stmts) {
      calls.push({ op: "batch", n: stmts.length });
      sql.exec("BEGIN");
      try { for (const s of stmts) sql.prepare(s.sql).run(...s.args); sql.exec("COMMIT"); } catch (e) { sql.exec("ROLLBACK"); throw e; }
      return [];
    },
  };
}

const TRIP = "test-trip-1";
async function post(db, body) {
  const res = await worker.fetch(new Request(`https://sync.example/state?trip=${TRIP}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), { DB: db });
  return { status: res.status, json: await res.json() };
}
const range = (n, from = 1) => Array.from({ length: n }, (_, i) => from + i);

test("a normal change still applies", async () => {
  const db = fakeDB();
  const { status, json } = await post(db, {
    changes: [{ id: 12, field: "pri", value: "must", t: 5 }, { id: 12, field: "done", value: true, t: 6 }, { id: 40, field: "pri", value: "t720", t: 7 }],
    meta: { date: "2027-01-02" }, mt: 9,
  });
  assert.equal(status, 200);
  assert.deepEqual(json.rides["12"], { pri: "must", pt: 5, done: 1, dt: 6 });
  assert.equal(json.rides["40"].pri, "t720");
  assert.deepEqual(json.meta, { date: "2027-01-02" });
  assert.equal(db.calls.filter((c) => c.op === "batch").length, 1);
});

test("an id over the limit is ignored", async () => {
  const db = fakeDB();
  const { status, json } = await post(db, {
    changes: [{ id: 100001, field: "pri", value: "must", t: 5 }, { id: 9999999999, field: "done", value: 1, t: 5 }, { id: 100000, field: "pri", value: "opt", t: 5 }],
  });
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(json.rides), ["100000"]);
  assert.equal(db.count(), 1);
});

test("only bad ids: nothing is written", async () => {
  const db = fakeDB();
  await post(db, { changes: [{ id: 100001, field: "pri", value: "must", t: 5 }, { id: 7, field: "pri", value: "bogus", t: 5 }] });
  assert.equal(db.count(), 0);
  assert.equal(db.calls.filter((c) => c.op === "batch").length, 0);
});

test("a trip at 500 rows takes no new id but still updates one it has", async () => {
  const db = fakeDB({ [TRIP]: range(500) });
  const { json } = await post(db, {
    changes: [{ id: 501, field: "pri", value: "must", t: 5 }, { id: 502, field: "done", value: 1, t: 5 }, { id: 3, field: "pri", value: "das", t: 5 }, { id: 3, field: "done", value: 1, t: 6 }],
  });
  assert.equal(db.count(), 500);
  assert.equal(json.rides["501"], undefined);
  assert.equal(json.rides["502"], undefined);
  assert.deepEqual(json.rides["3"], { pri: "das", pt: 5, done: 1, dt: 6 });
});

test("one request cannot carry a trip past 500 rows", async () => {
  const db = fakeDB({ [TRIP]: range(498) });
  await post(db, { changes: range(10, 1000).map((id) => ({ id, field: "pri", value: "opt", t: 5 })) });
  assert.equal(db.count(), 500);
  assert.ok(db.has(TRIP, 1000) && db.has(TRIP, 1001) && !db.has(TRIP, 1002));
});

test("requests that arrive together cannot pass 500 rows between them", async () => {
  const db = fakeDB({ [TRIP]: range(498) });
  const send = (from) => post(db, { changes: range(5, from).map((id) => ({ id, field: "done", value: 1, t: 5 })) });
  await Promise.all([send(2000), send(3000), send(4000)]);
  assert.equal(db.count(), 500);
  assert.ok(!db.calls.some((c) => c.op === "all" && c.sql.startsWith("SELECT id FROM")), "no read-then-write check");
});

test("another trip's rows do not count against this one", async () => {
  const db = fakeDB({ "other-trip-9": range(500) });
  const { json } = await post(db, { changes: [{ id: 8, field: "pri", value: "wont", t: 5 }] });
  assert.equal(json.rides["8"].pri, "wont");
});

// Times: t and mt are the sender's Date.now() in ms; the worker stores one more than 5 minutes ahead as its own time.
const FAR = 9e15, MIN = 60 * 1000;
const near = (v, from, to) => assert.ok(v >= from && v <= to, `${v} is not between ${from} and ${to}`);

test("a normal time is stored unchanged", async () => {
  const db = fakeDB(), t = Date.now();
  const { json } = await post(db, {
    changes: [{ id: 12, field: "pri", value: "must", t: t - 1000 }, { id: 12, field: "done", value: 1, t: t + 2 * MIN }],
    meta: { gate: "9:00" }, mt: t - 5,
  });
  assert.deepEqual(json.rides["12"], { pri: "must", pt: t - 1000, done: 1, dt: t + 2 * MIN });   // a clock 2 minutes fast is left alone
  assert.equal(json.mt, t - 5);
});

test("a far-future t and mt are stored as the server's time", async () => {
  const db = fakeDB(), before = Date.now();
  const { json } = await post(db, {
    changes: [{ id: 12, field: "pri", value: "must", t: FAR }, { id: 12, field: "done", value: 1, t: before + 6 * MIN }],
    meta: { gate: "9:00" }, mt: FAR,
  });
  const after = Date.now();
  near(json.rides["12"].pt, before, after);
  near(json.rides["12"].dt, before, after);
  near(json.mt, before, after);
  assert.equal(json.rides["12"].pri, "must");
  assert.deepEqual(json.meta, { gate: "9:00" });
});

test("a later normal change wins over one sent with a far-future time", async () => {
  const db = fakeDB();
  await post(db, { changes: [{ id: 12, field: "pri", value: "must", t: FAR }, { id: 12, field: "done", value: 1, t: FAR }], meta: { gate: "9:00" }, mt: FAR });
  const t = Date.now() + 1000;
  const { json } = await post(db, { changes: [{ id: 12, field: "pri", value: "wont", t }, { id: 12, field: "done", value: 0, t }], meta: { gate: "8:00" }, mt: t });
  assert.deepEqual(json.rides["12"], { pri: "wont", pt: t, done: 0, dt: t });
  assert.deepEqual(json.meta, { gate: "8:00" });
  assert.equal(json.mt, t);
});

test("a row already locked by a far-future time recovers", async () => {
  const db = fakeDB();
  db.sql.prepare("INSERT INTO rides (trip,id,pri,pt,done,dt) VALUES (?,?,?,?,?,?)").run(TRIP, 12, "must", FAR, 1, FAR);
  db.sql.prepare("INSERT INTO trips (trip,meta,mt) VALUES (?,?,?)").run(TRIP, JSON.stringify({ gate: "9:00" }), FAR);
  const t = Date.now();
  const { json } = await post(db, { changes: [{ id: 12, field: "pri", value: "opt", t }, { id: 12, field: "done", value: 0, t }], meta: { gate: "8:00" }, mt: t });
  assert.deepEqual(json.rides["12"], { pri: "opt", pt: t, done: 0, dt: t });
  assert.deepEqual(json.meta, { gate: "8:00" });
  assert.equal(json.mt, t);
});

test("an older change still loses", async () => {
  const db = fakeDB(), t = Date.now();
  await post(db, { changes: [{ id: 12, field: "pri", value: "must", t }, { id: 12, field: "done", value: 1, t }], meta: { gate: "9:00" }, mt: t });
  const { json } = await post(db, { changes: [{ id: 12, field: "pri", value: "wont", t: t - 1 }, { id: 12, field: "done", value: 0, t: t - 1 }], meta: { gate: "8:00" }, mt: t - 1 });
  assert.deepEqual(json.rides["12"], { pri: "must", pt: t, done: 1, dt: t });
  assert.deepEqual(json.meta, { gate: "9:00" });
  assert.equal(json.mt, t);
});

test("a negative time is skipped", async () => {
  const db = fakeDB();
  const { status, json } = await post(db, { changes: [{ id: 12, field: "pri", value: "must", t: -1 }], meta: { gate: "9:00" }, mt: -1 });
  assert.equal(status, 200);
  assert.deepEqual(json, { rides: {}, meta: null, mt: 0 });
  assert.equal(db.calls.filter((c) => c.op === "batch").length, 0);
});

// ---- rate limit and body size ----
const URL_ = `https://sync.example/state?trip=${TRIP}`;
const send = (env, init = {}) => worker.fetch(new Request(URL_, {
  method: "POST", body: JSON.stringify({ changes: [{ id: 12, field: "pri", value: "must", t: 5 }] }), ...init,
  headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.7", Origin: "https://embry.dev", ...(init.headers || {}) },
}), env);

test("over the limit: 429 with Retry-After, keyed by address, nothing written", async () => {
  const db = fakeDB();
  let key;
  const res = await send({ DB: db, LIMIT: { limit: async (o) => { key = o.key; return { success: false }; } } });
  assert.equal(res.status, 429);
  assert.deepEqual(await res.json(), { error: "too many changes, try again in a minute" });
  assert.equal(res.headers.get("Retry-After"), "60");
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://embry.dev");
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(key, "203.0.113.7");
  assert.equal(db.calls.length, 0);
});

test("under the limit, no binding, or a limiter that throws: the change applies", async () => {
  for (const LIMIT of [{ limit: async () => ({ success: true }) }, undefined, { limit: async () => { throw new Error("down"); } }]) {
    const db = fakeDB();
    const res = await send({ DB: db, LIMIT });
    assert.equal(res.status, 200);
    assert.equal(db.has(TRIP, 12), true);
  }
});

test("GET and OPTIONS are never limited", async () => {
  let asked = 0;
  const env = { DB: fakeDB(), LIMIT: { limit: async () => { asked++; return { success: false }; } } };
  assert.equal((await worker.fetch(new Request(URL_), env)).status, 200);
  assert.equal((await worker.fetch(new Request(URL_, { method: "OPTIONS" }), env)).status, 204);
  assert.equal(asked, 0);
});

test("a bad trip code is refused before the limiter is asked", async () => {
  let asked = 0;
  const res = await worker.fetch(new Request("https://sync.example/state?trip=x", { method: "POST", body: "{}" }),
    { DB: fakeDB(), LIMIT: { limit: async () => { asked++; return { success: true }; } } });
  assert.equal(res.status, 400);
  assert.equal(asked, 0);
});

test("a full 200-change body with 2,000 characters of settings fits", async () => {
  const db = fakeDB();
  // the longest change the worker accepts: a 6-digit id, a meal time, a 13-digit time
  const changes = range(200, 99801).map((id) => ({ id, field: "pri", value: "t1234", t: 1766600000000 }));
  const meta = { note: "x".repeat(2000 - '{"note":""}'.length) };
  const text = JSON.stringify({ changes, meta, mt: 1766600000000 });
  assert.equal(JSON.stringify(meta).length, 2000);
  assert.ok(text.length < 64 * 1024 / 3, `body is ${text.length} bytes`);
  const res = await send({ DB: db }, { body: text });
  assert.equal(res.status, 200);
  assert.equal(db.count(), 200);
  assert.deepEqual((await res.json()).meta, meta);
});

test("a body over 64 KB is refused with 413, by header or by measured size", async () => {
  const big = JSON.stringify({ changes: [{ id: 12, field: "pri", value: "must", t: 5 }], pad: "x".repeat(64 * 1024) });
  // the header alone is enough: the body is never read
  let db = fakeDB();
  let res = await send({ DB: db }, { headers: { "Content-Length": String(64 * 1024 + 1) } });
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: "too large" });
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://embry.dev");
  // no header (a stream has none): the bytes read are counted
  db = fakeDB();
  const req = new Request(URL_, { method: "POST", body: new Blob([big]).stream(), duplex: "half" });
  assert.equal(req.headers.get("Content-Length"), null);
  res = await worker.fetch(req, { DB: db });
  assert.equal(res.status, 413);
  assert.equal(db.calls.length, 0);
  // bytes, not characters: 30,000 three-byte characters are 90 KB
  res = await send({ DB: fakeDB() }, { body: JSON.stringify({ pad: "€".repeat(30000) }) });
  assert.equal(res.status, 413);
});

test("a body exactly at 64 KB is read", async () => {
  const shell = JSON.stringify({ changes: [{ id: 12, field: "pri", value: "must", t: 5 }], pad: "" });
  const text = shell.replace('"pad":""', `"pad":"${"x".repeat(64 * 1024 - shell.length)}"`);
  assert.equal(text.length, 64 * 1024);
  const db = fakeDB();
  assert.equal((await send({ DB: db }, { body: text })).status, 200);
  assert.equal(db.has(TRIP, 12), true);
});

// A body with no Content-Length, handed over one chunk at a time. `pulled` counts the chunks the worker asked for.
function streamed(parts) {
  const state = { pulled: 0, cancelled: false };
  const body = new ReadableStream({
    pull(c) {
      if (state.pulled >= parts.length) return c.close();
      c.enqueue(parts[state.pulled++]);
    },
    cancel() { state.cancelled = true; },
  }, { highWaterMark: 0 });
  const req = new Request(URL_, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: "https://embry.dev" }, body, duplex: "half",
  });
  return { req, state };
}

test("a streamed body over 64 KB is refused with 413, writes nothing and stops reading early", async () => {
  const db = fakeDB();
  const chunk = new Uint8Array(16 * 1024).fill(97);
  const { req, state } = streamed(Array.from({ length: 100 }, () => chunk));
  assert.equal(req.headers.get("Content-Length"), null);
  const res = await worker.fetch(req, { DB: db });
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: "too large" });
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://embry.dev");
  assert.equal(db.calls.length, 0);
  assert.ok(state.cancelled, "the rest of the body is cancelled");
  assert.ok(state.pulled <= 10, `read ${state.pulled} of 100 chunks`);
});

test("the rate limit is still checked before the body is read", async () => {
  const { req, state } = streamed([new Uint8Array(16 * 1024).fill(97)]);
  const res = await worker.fetch(req, { DB: fakeDB(), LIMIT: { limit: async () => ({ success: false }) } });
  assert.equal(res.status, 429);
  assert.equal(state.pulled, 0);
});

test("a small body in several chunks is saved, with a character split between two of them", async () => {
  const db = fakeDB();
  const meta = { note: "café €5" };
  const bytes = new TextEncoder().encode(JSON.stringify({ changes: [{ id: 12, field: "pri", value: "must", t: 5 }], meta, mt: 9 }));
  const euro = bytes.indexOf(0xe2);   // first of the three bytes of "€"
  assert.ok(euro > 20);
  const parts = [bytes.subarray(0, 10), bytes.subarray(10, euro + 1), bytes.subarray(euro + 1, euro + 2), bytes.subarray(euro + 2)];
  const { req, state } = streamed(parts);
  const res = await worker.fetch(req, { DB: db });
  assert.equal(res.status, 200);
  assert.equal(state.pulled, 4);
  const json = await res.json();
  assert.deepEqual(json.meta, meta);
  assert.deepEqual(json.rides["12"], { pri: "must", pt: 5, done: null, dt: 0 });
  assert.equal(db.sql.prepare("SELECT meta FROM trips WHERE trip=?").get(TRIP).meta, JSON.stringify(meta));
});

test("no body, an empty body or bad JSON is still 400 bad json", async () => {
  for (const init of [{ body: undefined }, { body: "" }, { body: "{not json" }, { body: "[1]" }]) {
    const db = fakeDB();
    const res = await send({ DB: db }, init);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "bad json" });
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://embry.dev");
    assert.equal(db.calls.length, 0);
  }
});
