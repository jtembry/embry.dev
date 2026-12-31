// FieldADE beta sign-ups from embry.dev/fieldade/beta. contact-worker writes them (POST /beta) into D1 table
// beta_signups (contact-worker/schema.sql). The list is ours: the only audience we own (Marketing, 2026-12-07).
import { esc, num, cards, table, failed } from "./layout.js";

export async function beta(env) {
  const { results } = await env.DB.prepare("SELECT email, source, created FROM beta_signups ORDER BY created DESC").all();
  return results;
}

// The TestFlight public link, or "" unless it is https on testflight.apple.com (no port, no login part).
export function testflightLink(v) {
  let u;
  try { u = new URL(String(v ?? "").trim()); } catch { return ""; }
  return u.protocol === "https:" && u.host === "testflight.apple.com" && !u.username && !u.password ? u.href : "";
}

// The one "you're in" email (card MAR-5). Draft text only: JT pastes it into his mail app, nothing here sends.
// It claims only what src/pages/fieldade/setup.astro says. /fieldade/beta promises one invite email, so there is no second.
// The footer under the sign-off is the opt-out (card MAR-17): JT sends by hand, so a reply is how a person leaves the list.
export const LINK_PLACEHOLDER = "[TestFlight link]";
export function inviteDraft(link) {
  return {
    subject: "You're in the FieldADE beta",
    body: `Hello,

You're in the FieldADE beta.

Open this link on your iPhone to install the beta:
${testflightLink(link) || LINK_PLACEHOLDER}

The setup steps are at https://embry.dev/fieldade/setup. Step 1 there points to the App Store. Use the link above for that step.

You need an iPhone with iOS 17 or later. FieldADE pairs with HomeADE, which has to be running on your computer. The setup page covers both, and pairing takes a few minutes once your computer shows a code. HomeADE for Windows is a beta. To pair with it, right-click the HomeADE tray icon and choose Show pairing code…; the steps are at https://embry.dev/fieldade/setup#windows. With no computer, FieldADE can run on its own: see "Without a computer" on the setup page.

One question, after a week of use: what got in your way? Reply to this email with your answer.

Regards,
Joel

--
You got this email because you signed up for the FieldADE beta at https://embry.dev/fieldade/beta. To be taken off the list, reply with the word "remove". You will get no more mail.
`,
  };
}

// Takes one address off the list (card MAR-17): the invite email and the privacy pages promise it. Addresses are stored
// lower-case (contact-worker), so the value is trimmed and lower-cased the same way. Returns true when a row was deleted,
// false when the address was not on the list, and null when the value is not an address at all.
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
export async function removeSignup(env, email) {
  const v = String(email ?? "").trim().toLowerCase();
  if (!v || v.length > 200 || !EMAIL_RE.test(v)) return null;
  const r = await env.DB.prepare("DELETE FROM beta_signups WHERE email = ?").bind(v).run();
  return (r?.meta?.changes ?? 0) > 0;
}

// No script runs on this page (CSP), so Remove is a <details> holding a POST form: open it, then press the button.
const removeCell = (email) => `<details><summary>Remove</summary><form method="post" action="/beta/remove"><input type="hidden" name="email" value="${esc(email)}"><button type="submit">Remove ${esc(email)}</button></form></details>`;

export async function betaPage(env) {
  let rows;
  try { rows = await beta(env); } catch (e) { return failed("Beta sign-ups", e.message); }
  const week = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const recent = rows.filter((r) => r.created >= week).length;
  const list = rows.map((r) => esc(r.email)).join(", ");
  const draft = inviteDraft(env.TESTFLIGHT_URL);
  const linkNote = testflightLink(env.TESTFLIGHT_URL) ? "" : `\n<p class="note" style="margin-top:.5rem"><b>The TestFlight link is not set.</b> The body shows ${esc(LINK_PLACEHOLDER)} in its place. Set TESTFLIGHT_URL in wrangler.toml to the public https://testflight.apple.com link and deploy, or paste the link in by hand.</p>`;
  return `${cards([[num(rows.length), "Signed up"], [num(recent), "Last 7 days"]])}
<h2>Addresses</h2>${table(rows.map((r) => [esc(r.created), esc(r.email), esc(r.source), removeCell(r.email)]), ["Signed up (UTC)", "Email", "Form", ""])}
<p class="note" style="margin-top:.5rem">Remove deletes the address from the list for good. Use it when someone replies &quot;remove&quot; or asks to be deleted.</p>
<h2>Copy all</h2><p class="note">${list || "None yet."}</p>
<p class="note">Each address appears once. Paste the list into TestFlight's tester invite when the public beta opens.</p>
<h2>Invite email</h2><p><span class="dim">Subject:</span> ${esc(draft.subject)}</p>
<textarea readonly rows="26" aria-label="Invite email body" style="width:100%;box-sizing:border-box;font:inherit;color:inherit;background:transparent;border:1px solid var(--line);padding:.6rem">${esc(draft.body)}</textarea>${linkNote}
<p class="note" style="margin-top:.5rem">A draft: nothing is sent from this page. Put the addresses in Bcc, not To, so testers do not see each other. This is the only email before the launch note. Leave anyone who replied &quot;remove&quot; out of the launch note.</p>`;
}
