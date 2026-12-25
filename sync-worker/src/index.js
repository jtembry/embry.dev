// Shared state for the Magic Kingdom Planner: per-ride priority and done flags, keyed by trip code.
// GET  /state?trip=CODE           -> { rides: { [id]: {pri, pt, done, dt} } }
// POST /state?trip=CODE  {changes:[{id, field:"pri"|"done", value, t}], meta?:{…}, mt?} -> same as GET, after applying
// meta = the trip's settings (date, gate, close, fireworks); newest mt wins. GET also returns {meta, mt}.
// POST only: one address gets 60 a minute (429, Retry-After: 60) and a body over 64 KB is refused (413).
// t and mt are the sender's Date.now() in ms. One more than 5 minutes ahead of the server's clock is stored as the
// server's time, so a wrong clock or a forged time cannot lock a row; a row already stored that far ahead takes any change.
const ORIGINS = [/^https:\/\/(www\.)?embry\.dev$/, /^http:\/\/(localhost|127\.0\.0\.1):\d+$/];
const PRI = new Set(["das", "must", "opt", "wont"]);
const MAX_ID = 100000;   // Queue-Times ride ids are far below this
const MAX_AHEAD = 5 * 60 * 1000;   // how far ahead of the server a sender's clock may run, in ms
const MAX_ROWS = 500;    // rows one trip may hold; past this, only ids it already has are updated
const MAX_BODY = 64 * 1024;   // bytes in one POST; 200 of the longest changes plus 2,000 characters of settings is under 20 KB
// The cap is checked by the database inside each insert, so requests that arrive together cannot pass it:
// a row goes in only when the trip already has that id or still has room.
const ROOM = `(EXISTS (SELECT 1 FROM rides WHERE trip=?1 AND id=?2) OR (SELECT COUNT(*) FROM rides WHERE trip=?1) < ${MAX_ROWS})`;

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const headers = {
      "Access-Control-Allow-Origin": ORIGINS.some((re) => re.test(origin)) ? origin : "https://embry.dev",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Vary": "Origin",
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    const url = new URL(request.url);
    const trip = url.searchParams.get("trip") || "";
    if (url.pathname !== "/state" || !/^[a-z0-9-]{6,40}$/.test(trip)) {
      return new Response(JSON.stringify({ error: "bad request" }), { status: 400, headers });
    }

    if (request.method === "POST") {
      // Anyone can post to any trip code, so cap each address. No binding (tests, local dev) means no cap,
      // and a limiter that fails lets the request through: sync matters more than the cap.
      if (env.LIMIT) {
        let ok = true;
        try { ok = (await env.LIMIT.limit({ key: request.headers.get("CF-Connecting-IP") || "unknown" })).success; } catch {}
        if (!ok) {
          return new Response(JSON.stringify({ error: "too many changes, try again in a minute" }), { status: 429, headers: { ...headers, "Retry-After": "60" } });
        }
      }
      // Content-Length can be missing or wrong, so the bytes are counted as they arrive
      // and the read stops as soon as the total passes the cap.
      const tooBig = () => new Response(JSON.stringify({ error: "too large" }), { status: 413, headers });
      if (Number(request.headers.get("Content-Length")) > MAX_BODY) return tooBig();
      let body;
      try {
        const reader = request.body.getReader();   // no body: this throws and the answer is "bad json"
        const chunks = [];
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > MAX_BODY) {
            await reader.cancel().catch(() => {});
            return tooBig();
          }
          chunks.push(value);
        }
        // Joined before decoding, so a character split across two chunks survives.
        const bytes = new Uint8Array(total);
        let at = 0;
        for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
        body = JSON.parse(new TextDecoder().decode(bytes));
      } catch { return new Response(JSON.stringify({ error: "bad json" }), { status: 400, headers }); }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return new Response(JSON.stringify({ error: "bad json" }), { status: 400, headers });
      }
      const changes = Array.isArray(body.changes) ? body.changes.slice(0, 200) : [];
      const stmts = [];
      const now = Date.now(), limit = now + MAX_AHEAD;
      const stamp = (v) => (v > limit ? now : v);
      for (const c of changes) {
        if (!c || typeof c !== "object" || Array.isArray(c)) continue;
        const id = Number(c.id), t = stamp(Number(c.t));
        if (!Number.isInteger(id) || id <= 0 || id > MAX_ID || !Number.isFinite(t) || t < 0) continue;
        if (c.field === "pri" && (PRI.has(c.value) || /^t\d{1,4}$/.test(c.value || ""))) {   // "t<minutes>": a meal time
          stmts.push(env.DB.prepare(
            `INSERT INTO rides (trip,id,pri,pt) SELECT ?1,?2,?3,?4 WHERE ${ROOM} ON CONFLICT(trip,id) DO UPDATE SET pri=excluded.pri, pt=excluded.pt WHERE excluded.pt > rides.pt OR rides.pt > ?5`
          ).bind(trip, id, c.value, t, limit));
        } else if (c.field === "done") {
          stmts.push(env.DB.prepare(
            `INSERT INTO rides (trip,id,done,dt) SELECT ?1,?2,?3,?4 WHERE ${ROOM} ON CONFLICT(trip,id) DO UPDATE SET done=excluded.done, dt=excluded.dt WHERE excluded.dt > rides.dt OR rides.dt > ?5`
          ).bind(trip, id, c.value ? 1 : 0, t, limit));
        }
      }
      const mt = stamp(Number(body.mt)), meta = body.meta && typeof body.meta === "object" ? JSON.stringify(body.meta) : null;
      if (meta && meta.length <= 2000 && Number.isFinite(mt) && mt >= 0) {
        stmts.push(env.DB.prepare(
          "INSERT INTO trips (trip,meta,mt) VALUES (?1,?2,?3) ON CONFLICT(trip) DO UPDATE SET meta=excluded.meta, mt=excluded.mt WHERE excluded.mt > trips.mt OR trips.mt > ?4"
        ).bind(trip, meta, mt, limit));
      }
      if (stmts.length) await env.DB.batch(stmts);
    } else if (request.method !== "GET") {
      return new Response(JSON.stringify({ error: "method" }), { status: 405, headers });
    }

    const { results } = await env.DB.prepare("SELECT id,pri,pt,done,dt FROM rides WHERE trip=?1").bind(trip).all();
    const rides = {};
    for (const r of results) rides[r.id] = { pri: r.pri, pt: r.pt, done: r.done, dt: r.dt };
    const t = await env.DB.prepare("SELECT meta,mt FROM trips WHERE trip=?1").bind(trip).first();
    let meta = null;
    try { if (t) meta = JSON.parse(t.meta); } catch {}
    return new Response(JSON.stringify({ rides, meta, mt: t ? t.mt : 0 }), { headers });
  },
};
