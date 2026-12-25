// HomeADE installers from R2, with a download counter: .dmg for the Mac, .exe for Windows (2026-11-15).
// GET /<name>.dmg|.exe streams the file; HEAD works too; byte ranges are honored (resumed downloads).
// A download counts once: a full GET (200, or a 206 that starts at byte 0 and covers the file), not HEAD,
// not a bot, not a partial range. Stored per day, file and source; no IP address, no user agent.
// Source (2026-12-23): brew = Homebrew, update = HomeADE's own updater (Node's fetch, user agent "node"), web = the rest.
// site (2026-12-25) = a web download that came through HomeADE.dmg, the embry.dev download button: the redirect adds
// ?from=site. Any other from value is ignored, and the query never reaches the file lookup (the key is the pathname).
const NAME = /^[A-Za-z0-9._-]+\.(dmg|exe)$/;
// homeade-latest.json (2026-11-29): the version file HomeADE's startup update check reads. Not counted, not cached.
const MANIFEST = "homeade-latest.json";
// HomeADE.dmg (2026-12-12): the fixed link on embry.dev. It redirects to the Mac build the manifest names.
const LATEST_MAC = "HomeADE.dmg";
const BOT = /bot|crawl|spider|slurp|preview|monitor|scan|check|facebookexternalhit/i;

// The user agent picks the source and is then dropped. "node" counts only as the whole string or the leading product,
// never inside a longer browser string.
const UPDATER = /^(?:(?:node|undici)(?:\/|$)|homeade)/i;
function sourceOf(ua) {
  if (/homebrew/i.test(ua)) return "brew";
  return UPDATER.test(ua.trim()) ? "update" : "web";
}

async function latestMac(env) {
  const object = await env.BUCKET.get(MANIFEST);
  const url = object && (await object.json().catch(() => null))?.mac?.url;
  if (typeof url !== "string" || !url.startsWith("https://downloads.embry.dev/") || !url.endsWith(".dmg")) {
    return new Response("Not found", { status: 404 });
  }
  let location;
  try {
    location = new URL(url);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  location.searchParams.set("from", "site"); // counted as source 'site', not 'web'
  return new Response(null, { status: 302, headers: { location: location.href, "cache-control": "no-cache" } });
}

export default {
  async fetch(request, env, ctx) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    let key;
    let from;
    try {
      const url = new URL(request.url);
      key = decodeURIComponent(url.pathname.slice(1));
      from = url.searchParams.get("from");
    } catch {
      return new Response("Not found", { status: 404 }); // bad % escape
    }
    if (key === LATEST_MAC) return latestMac(env); // not counted; the versioned file it points to is

    const manifest = key === MANIFEST;
    if (!manifest && !NAME.test(key)) return new Response("Not found", { status: 404 });

    const object = await env.BUCKET.get(key, { range: request.headers, onlyIf: request.headers });
    if (!object) return new Response("Not found", { status: 404 });

    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set("etag", object.httpEtag);
    headers.set("accept-ranges", "bytes");
    if (manifest) {
      headers.set("cache-control", "no-cache");
      headers.set("content-type", "application/json");
    } else {
      headers.set("content-disposition", `attachment; filename="${key}"`);
      headers.set("cache-control", "public, max-age=300");
    }

    if (!("body" in object)) return new Response(null, { status: 304, headers }); // If-None-Match etc.

    if (manifest) {
      return new Response(request.method === "HEAD" ? null : object.body, { headers });
    }

    let status = 200;
    let offset = 0;
    let length = object.size;
    if (object.range && request.headers.has("range")) {   // R2 reports a range even for a plain GET
      status = 206;
      offset = object.range.offset ?? object.size - object.range.suffix;
      length = object.range.length ?? object.range.suffix ?? object.size - offset;
      headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
    }
    headers.set("content-length", String(length));

    const whole = offset === 0 && length === object.size;
    const ua = request.headers.get("user-agent") || "";
    if (request.method === "GET" && whole && !BOT.test(ua)) {
      let source = sourceOf(ua);
      if (source === "web" && from === "site") source = "site";
      const day = new Date().toISOString().slice(0, 10);
      ctx.waitUntil(
        env.DB.prepare(
          "INSERT INTO downloads (day, file, source, n) VALUES (?, ?, ?, 1) ON CONFLICT (day, file, source) DO UPDATE SET n = n + 1",
        ).bind(day, key, source).run().catch(() => {}),
      );
    }
    return new Response(request.method === "HEAD" ? null : object.body, { status, headers });
  },
};
