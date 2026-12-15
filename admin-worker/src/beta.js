// FieldADE beta sign-ups from embry.dev/fieldade/beta. contact-worker writes them (POST /beta) into D1 table
// beta_signups (contact-worker/schema.sql). The list is ours: the only audience we own (Marketing, 2026-12-07).
import { esc, num, cards, table, failed } from "./layout.js";

export async function beta(env) {
  const { results } = await env.DB.prepare("SELECT email, source, created FROM beta_signups ORDER BY created DESC").all();
  return results;
}

export async function betaPage(env) {
  let rows;
  try { rows = await beta(env); } catch (e) { return failed("Beta sign-ups", e.message); }
  const week = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const recent = rows.filter((r) => r.created >= week).length;
  const list = rows.map((r) => esc(r.email)).join(", ");
  return `${cards([[num(rows.length), "Signed up"], [num(recent), "Last 7 days"]])}
<h2>Addresses</h2>${table(rows.map((r) => [esc(r.created), esc(r.email), esc(r.source)]), ["Signed up (UTC)", "Email", "Form"])}
<h2>Copy all</h2><p class="note">${list || "None yet."}</p>
<p class="note">Each address appears once. Paste the list into TestFlight's tester invite when the public beta opens.</p>`;
}
