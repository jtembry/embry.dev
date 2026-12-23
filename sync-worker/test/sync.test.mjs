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
