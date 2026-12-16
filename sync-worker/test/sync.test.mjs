// The planner sync worker against a small in-memory stand-in for D1.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

// Fake env.DB: keeps rides and trips in maps, records every call, and applies the worker's own statements.
function fakeDB(seed = {}) {
  const rides = new Map();   // "trip|id" -> {trip,id,pri,pt,done,dt}
  const trips = new Map();
  for (const [trip, ids] of Object.entries(seed)) {
    for (const id of ids) rides.set(`${trip}|${id}`, { trip, id, pri: null, pt: 0, done: null, dt: 0 });
  }
  const calls = [];
  const rowsOf = (trip) => [...rides.values()].filter((r) => r.trip === trip);
  const apply = (sql, a) => {
    if (sql.startsWith("INSERT INTO rides")) {
      const [trip, id, value, t] = a, key = `${trip}|${id}`;
      const [field, stamp] = sql.includes("(trip,id,pri,pt)") ? ["pri", "pt"] : ["done", "dt"];
      const row = rides.get(key);
      if (!row) rides.set(key, { trip, id, pri: null, pt: 0, done: null, dt: 0, [field]: value, [stamp]: t });
      else if (t > row[stamp]) { row[field] = value; row[stamp] = t; }
    } else if (sql.startsWith("INSERT INTO trips")) {
      const [trip, meta, mt] = a, row = trips.get(trip);
      if (!row || mt > row.mt) trips.set(trip, { meta, mt });
    } else throw new Error("fake DB: unknown write: " + sql);
  };
  const db = {
    calls, rides, trips,
    prepare(sql) {
      const stmt = {
        sql, args: [],
        bind(...args) { stmt.args = args; calls.push({ op: "bind", sql, args }); return stmt; },
        async run() { calls.push({ op: "run", sql }); apply(sql, stmt.args); return { success: true }; },
        async all() {
          calls.push({ op: "all", sql });
          if (!/^SELECT .* FROM rides WHERE trip=\?1$/.test(sql)) throw new Error("fake DB: unknown read: " + sql);
          return { results: rowsOf(stmt.args[0]).map((r) => ({ ...r })) };
        },
        async first() {
          calls.push({ op: "first", sql });
          if (sql.startsWith("SELECT COUNT(*)")) return { n: rowsOf(stmt.args[0]).length };
          return trips.get(stmt.args[0]) || null;
        },
      };
      calls.push({ op: "prepare", sql });
      return stmt;
    },
    async batch(stmts) { calls.push({ op: "batch", n: stmts.length }); for (const s of stmts) apply(s.sql, s.args); return []; },
  };
  return db;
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
  assert.equal(db.rides.size, 1);
});

test("only bad ids: nothing is written", async () => {
  const db = fakeDB();
  await post(db, { changes: [{ id: 100001, field: "pri", value: "must", t: 5 }, { id: 7, field: "pri", value: "bogus", t: 5 }] });
  assert.equal(db.rides.size, 0);
  assert.equal(db.calls.filter((c) => c.op === "batch").length, 0);
});

test("a trip at 500 rows takes no new id but still updates one it has", async () => {
  const db = fakeDB({ [TRIP]: range(500) });
  const { json } = await post(db, {
    changes: [{ id: 501, field: "pri", value: "must", t: 5 }, { id: 502, field: "done", value: 1, t: 5 }, { id: 3, field: "pri", value: "das", t: 5 }, { id: 3, field: "done", value: 1, t: 6 }],
  });
  assert.equal(db.rides.size, 500);
  assert.equal(json.rides["501"], undefined);
  assert.equal(json.rides["502"], undefined);
  assert.deepEqual(json.rides["3"], { pri: "das", pt: 5, done: 1, dt: 6 });
});

test("one request cannot carry a trip past 500 rows", async () => {
  const db = fakeDB({ [TRIP]: range(498) });
  await post(db, { changes: range(10, 1000).map((id) => ({ id, field: "pri", value: "opt", t: 5 })) });
  assert.equal(db.rides.size, 500);
  assert.ok(db.rides.has(`${TRIP}|1000`) && db.rides.has(`${TRIP}|1001`) && !db.rides.has(`${TRIP}|1002`));
});

test("another trip's rows do not count against this one", async () => {
  const db = fakeDB({ "other-trip-9": range(500) });
  const { json } = await post(db, { changes: [{ id: 8, field: "pri", value: "wont", t: 5 }] });
  assert.equal(json.rides["8"].pri, "wont");
});
