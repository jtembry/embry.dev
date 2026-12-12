// Relays Queue-Times.com's Magic Kingdom feed (park 6) with a CORS header.
const SOURCE = "https://queue-times.com/parks/6/queue_times.json";
const ORIGINS = [/^https:\/\/(www\.)?embry\.dev$/, /^http:\/\/localhost:\d+$/];

// The feed's lists, minus anything that isn't an object.
const objects = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object" && !Array.isArray(x)) : []);

export default {
  async fetch(request) {
    const origin = request.headers.get("Origin") || "";
    const allow = ORIGINS.some((re) => re.test(origin)) ? origin : "https://embry.dev";
    const headers = {
      "Access-Control-Allow-Origin": allow,
      "Vary": "Origin",
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=60",
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers });

    // Failures are never cached, so the next request tries the feed again.
    const fail = (error) => new Response(JSON.stringify({ error }), { status: 502, headers: { ...headers, "Cache-Control": "no-store" } });
    let upstream;
    try {
      upstream = await fetch(SOURCE, { cf: { cacheTtl: 60, cacheEverything: true } });
    } catch {
      return fail("upstream unreachable");
    }
    if (!upstream.ok) return fail("upstream " + upstream.status);
    let data;
    try { data = await upstream.json(); } catch {}
    if (!data || typeof data !== "object") return fail("upstream not json");
    // Flatten to {rides: [{id, wait, open, updated}]} so the page stays small.
    const rides = [];
    for (const land of objects(data.lands)) for (const r of objects(land.rides)) rides.push(r);
    for (const r of objects(data.rides)) rides.push(r);
    const body = rides.map((r) => ({ id: r.id, wait: r.wait_time, open: r.is_open, updated: r.last_updated }));
    return new Response(JSON.stringify({ rides: body }), { headers });
  },
};
