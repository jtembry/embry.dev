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
    calls, count, has,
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
