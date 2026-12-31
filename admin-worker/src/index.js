// admin.embry.dev: private pages for embry.dev. Every request must carry a valid Cloudflare Access login (see access.js).
// GET /            overview: one headline number per section
// GET /traffic     site visits (Cloudflare Web Analytics)      traffic.js
// GET /prints      print stats from the brainpi database       prints.js
// GET /downloads   HomeADE installer links + download counts (D1, downloads-worker). The public site took its download
//                  links down on 2026-11-24; Products and HomeADE Setup link the Mac app again (HomeADE.dmg, 2026-12-12).
//                  Those button downloads are source 'site' since 2026-12-25.
// GET /beta        FieldADE beta sign-ups (D1, contact-worker)           beta.js
// POST /beta/remove  takes one address off the beta list (form on /beta; same-origin only)
// GET /posts       X and Bluesky post drafts from the release notes   posts.js
// GET /live        the printer camera (live.embry.dev)                live.js
// GET /api/stats   download numbers as JSON
// GET /map/        the private LikeC4 system map (static files from map-dist/map, built by build-assets.sh)
// GET /wiki/       the private engineering wiki (static files from map-dist/wiki, built from ~/Projects/embry-wiki-internal
//                  by build-assets.sh; 2026-11-21, JT: "build the private site, make it accessible from the admin site")
import { verifyAccess } from "./access.js";
import { esc, num, cards, table, bars, lastDays, failed, shell } from "./layout.js";
import { traffic, trafficPage } from "./traffic.js";
import { prints, printsPage } from "./prints.js";
import { beta, betaPage, removeSignup } from "./beta.js";
import { postsPage } from "./posts.js";
import { livePage, LIVE_JS, LIVE_CSP } from "./live.js";

// Real downloads leave out source 'update' (HomeADE updating itself on a machine that already has it); bySource lists
// every source and `updates` carries the self-update count (2026-12-23).
async function downloads(env) {
  const one = async (sql) => (await env.DB.prepare(sql).all()).results;
  const [tot, w7, w30, bySource, byFile, byDay, byProduct, upd] = await Promise.all([
    one("SELECT COALESCE(SUM(n),0) AS n FROM downloads WHERE source <> 'update'"),
    one("SELECT COALESCE(SUM(n),0) AS n FROM downloads WHERE source <> 'update' AND day >= date('now','-6 day')"),
    one("SELECT COALESCE(SUM(n),0) AS n FROM downloads WHERE source <> 'update' AND day >= date('now','-29 day')"),
    one("SELECT source, SUM(n) AS n FROM downloads GROUP BY source ORDER BY n DESC"),
    one("SELECT file, SUM(n) AS n FROM downloads WHERE source <> 'update' GROUP BY file ORDER BY n DESC"),
    one("SELECT day, SUM(n) AS n FROM downloads WHERE source <> 'update' AND day >= date('now','-29 day') GROUP BY day"),
    one(`SELECT CASE WHEN file LIKE '%.dmg' OR (file LIKE 'HomeADE%' AND file LIKE '%mac%') THEN 'HomeADE for Mac' WHEN file LIKE '%.exe' THEN 'HomeADE for Windows (beta)' ELSE 'Other' END AS product, SUM(n) AS n, SUM(CASE WHEN day >= date('now','-29 day') THEN n ELSE 0 END) AS last30 FROM downloads WHERE source <> 'update' GROUP BY product ORDER BY n DESC`),
    one("SELECT COALESCE(SUM(n),0) AS total, COALESCE(SUM(CASE WHEN day >= date('now','-29 day') THEN n ELSE 0 END),0) AS last30 FROM downloads WHERE source = 'update'"),
  ]);
  const days = lastDays(Object.fromEntries(byDay.map((r) => [r.day, r.n])));
  return { total: tot[0].n, last7: w7[0].n, last30: w30[0].n, bySource, byFile, byProduct, days, updates: { total: upd[0].total, last30: upd[0].last30 } };
}

async function downloadsPage(env) {
  let d;
  try { d = await downloads(env); } catch (e) { return failed("Downloads", e.message); }
  const rows = (list, key) => table(list.map((r) => [esc(r[key]), num(r.n)]), null, [1]);
  return `<h2>Installers</h2>
<p><a href="https://downloads.embry.dev/HomeADE-latest.dmg">HomeADE for Mac (.dmg)</a> &middot; <a href="https://downloads.embry.dev/HomeADE-latest-windows-x64-setup.exe">HomeADE for Windows beta (.exe)</a></p>
<p class="note">On the public site, Products and HomeADE Setup link the Mac app. The Windows file is not linked there. Both files also download from downloads.embry.dev for anyone with the link, Homebrew, and app updates.</p>
${cards([[num(d.total), "All time"], [num(d.last7), "Last 7 days"], [num(d.last30), "Last 30 days"]])}
<p class="note">App updates, not counted above: ${num(d.updates.total)} all time, ${num(d.updates.last30)} in the last 30 days.</p>
<h2>Per day, last 30 days</h2>${bars(d.days)}
<h2>Where from</h2>${rows(d.bySource, "source")}
<h2>By product</h2>${table(d.byProduct.map((r) => [esc(r.product), num(r.n), num(r.last30)]), ["Product", "All time", "Last 30 days"], [1, 2])}
<h2>Which file</h2>${rows(d.byFile, "file")}
<p class="note">Counts are completed downloads, not people or installs. "site" is the download button on embry.dev; "web" is other direct links, and button downloads made before 2026-12-25; "brew" is Homebrew; "update" is HomeADE updating itself, listed under Where from and left out of every other number. Partial or resumed downloads and bots are not counted. No IP addresses are stored.</p>`;
}

// Each source loads on its own; one that fails or is not connected shows a dash, not an error page.
async function overviewPage(env) {
  const safe = (p) => p.catch(() => undefined);
  const [t, p, d, b] = await Promise.all([safe(traffic(env)), safe(prints(env)), safe(downloads(env)), safe(beta(env))]);
  const v = (x, f) => (x ? f(x) : "–");
  const prod = (x, name) => x.byProduct.find((r) => r.product === name)?.n ?? 0;
  return `${cards([
    [v(t, (x) => num(x.views7)), "Page views, last 7 days", "/traffic"],
    [v(p, (x) => num(x.totals.finished)), "Prints finished", "/prints"],
    [v(d, (x) => num(prod(x, "HomeADE for Mac"))), "HomeADE for Mac downloads", "/downloads"],
    [v(d, (x) => num(prod(x, "HomeADE for Windows (beta)"))), "HomeADE for Windows downloads", "/downloads"],
    [v(b, (x) => num(x.length)), "FieldADE beta sign-ups", "/beta"],
    ["Live", "Printer camera", "/live"],
    ["Map", "Private system map", "/map/"],
    ["Wiki", "Private engineering wiki", "/wiki/"],
  ])}
<p class="note">A dash means that source did not answer. Open the card for details.</p>`;
}

// Reads a small form body, counting bytes as they arrive (Content-Length can be missing or wrong). null = over the cap.
const MAX_FORM = 4096;
async function smallForm(request) {
  if (Number(request.headers.get("Content-Length")) > MAX_FORM) return null;
  const chunks = [];
  let total = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_FORM) { await reader.cancel().catch(() => {}); return null; }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
  return new URLSearchParams(new TextDecoder().decode(bytes));
}

// POST /beta/remove, already past verifyAccess. The Origin check stops another site from posting through JT's login.
async function removeBeta(request, env, url, hdr) {
  const text = (msg, status, more = {}) => new Response(msg, { status, headers: { ...hdr, "Content-Type": "text/plain; charset=utf-8", ...more } });
  if (request.method !== "POST") return text("Method not allowed", 405, { Allow: "POST" });
  if (request.headers.get("Origin") !== url.origin) return text("This form can only be sent from the admin site.", 403);
  const form = await smallForm(request);
  if (!form) return text("That request is too large.", 413);
  let gone;
  try { gone = await removeSignup(env, form.get("email")); } catch { return text("The address could not be removed: the database did not answer. Nothing was changed. Try again.", 502); }
  if (gone === null) return text("That is not a valid email address.", 400);
  return new Response(null, { status: 303, headers: { ...hdr, Location: `${url.origin}/beta` } });
}

const PAGES = { "/": ["Overview", overviewPage], "/traffic": ["Traffic", trafficPage], "/prints": ["Prints", printsPage], "/downloads": ["Downloads", downloadsPage], "/beta": ["Beta", betaPage], "/posts": ["Posts", postsPage], "/live": ["Live", livePage] };

export default {
  async fetch(request, env) {
    const auth = await verifyAccess(request, env);
    if (!auth.ok) return new Response(auth.why, { status: auth.status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
    const url = new URL(request.url);
    const hdr = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
    // Static sites under the Access check: the system map and the engineering wiki (run_worker_first, so no file is served
    // without a login). A bare /map or /wiki gets its slash so relative links inside resolve.
    if (url.pathname === "/map" || url.pathname === "/wiki") return Response.redirect(`${url.origin}${url.pathname}/`, 302);
    if (url.pathname.startsWith("/map/") || url.pathname.startsWith("/wiki/")) {
      const res = await env.ASSETS.fetch(request);
      const out = new Response(res.body, res);
      for (const [k, v] of Object.entries(hdr)) out.headers.set(k, v);
      // Only this site may frame the map and wiki. The rule goes out as a second Content-Security-Policy header beside
      // any the file already has: the browser enforces both, where a "; frame-ancestors" tacked onto a policy that
      // already names frame-ancestors would be ignored. No script or style rule, since these sites run their own.
      out.headers.append("Content-Security-Policy", "frame-ancestors 'self'");
      out.headers.set("X-Frame-Options", "SAMEORIGIN");
      return out;
    }
    if (url.pathname === "/api/stats") {
      let body, status = 200;
      try { body = { downloads: await downloads(env) }; } catch (e) { body = { error: e.message }; status = 502; }
      return new Response(JSON.stringify(body), { status, headers: { ...hdr, "Content-Type": "application/json; charset=utf-8" } });
    }
    if (url.pathname === "/live.js") return new Response(LIVE_JS, { headers: { ...hdr, "Content-Type": "text/javascript; charset=utf-8" } });
    if (url.pathname === "/beta/remove") return removeBeta(request, env, url, hdr);
    const page = PAGES[url.pathname];
    if (!page) return new Response("Not found", { status: 404, headers: hdr });
    const [title, render] = page;
    // No other site may frame these pages (a framed /beta could have its Remove button clicked through an overlay).
    // frame-ancestors does not fall back to default-src, so it is named; X-Frame-Options is for older browsers.
    return new Response(shell(url.pathname, title, auth.email, await render(env)), { headers: { ...hdr, "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY", "Content-Security-Policy": url.pathname === "/live" ? LIVE_CSP : `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action ${url.pathname === "/beta" ? "'self'" : "'none'"}; frame-ancestors 'none'` } });
  },
};
