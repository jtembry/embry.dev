// POST name, email, message (+ optional subject) from the embry.dev contact form.
// Sends one email to the verified destination with Reply-To set to the visitor.
// A consultation request (slotStart and slotEnd) also attaches a calendar file.
// POST /beta with email: the FieldADE TestFlight sign-up on /fieldade/beta. Saves the address in D1
// (table beta_signups, schema.sql) and emails one line to JT. admin.embry.dev/beta lists them.
import { EmailMessage } from 'cloudflare:email';
import { encodeHeader, replyTo } from './address.js';

const ALLOWED = ['https://embry.dev', 'https://www.embry.dev', 'http://localhost:4321', 'http://localhost:4329'];
const FROM = 'form@embry.dev';
const TO = 'jtembryjr@icloud.com';
// Bytes in one POST. A 10,000-character message can reach about 120 KB once URL-encoded.
const MAX_BODY = 256 * 1024;

const oneLine = (s, max) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
const b64Body = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/.{76}/g, '$&\r\n');
const icsDate = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
const icsEscape = (s) => String(s).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, (ch) => `\\${ch}`);

// A consultation request carries slotStart/slotEnd. Anything else stays a plain email.
function consultSlot(form) {
  const start = Date.parse(oneLine(form.get('slotStart'), 40));
  const end = Date.parse(oneLine(form.get('slotEnd'), 40));
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const minutes = (end - start) / 60000;
  if (minutes < 5 || minutes > 120) return null;
  return { start, end };
}

function consultationIcs({ start, end, name, email, phone, topic }) {
  const desc = icsEscape(`Phone: ${phone}\nTopic: ${topic}\nEmail: ${email}`);
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Embry Development//consultation//EN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${crypto.randomUUID()}@embry.dev`,
    `DTSTAMP:${icsDate(Date.now())}`,
    `DTSTART:${icsDate(start)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${icsEscape(`Consultation with ${name}`)}`,
    `DESCRIPTION:${desc}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

function rawMessage({ name, email, subject, text, ics }) {
  const headers = [
    `From: ${encodeHeader('embry.dev contact form')} <${FROM}>`,
    `To: <${TO}>`,
    `Reply-To: ${replyTo(name, email)}`,
    `Subject: ${encodeHeader(`${subject} — ${name}`)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@embry.dev>`,
    'MIME-Version: 1.0',
  ];
  if (!ics) {
    return [...headers, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64Body(text)].join('\r\n');
  }
  const boundary = `emb-${crypto.randomUUID()}`;
  return [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64Body(text),
    `--${boundary}`,
    'Content-Type: text/calendar; charset=utf-8; method=PUBLISH',
    'Content-Transfer-Encoding: base64',
    'Content-Disposition: attachment; filename="consultation.ics"',
    '',
    b64Body(ics),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

// One row per address. A second sign-up with the same address changes nothing and still says yes,
// so the page never tells a visitor whether someone else's address is already on the list.
async function betaSignup(form, env, reply) {
  const email = oneLine(form.get('email'), 200).toLowerCase();
  if (!EMAIL_RE.test(email)) return reply({ ok: false, error: 'Please enter a valid email.' }, 400);
  const source = oneLine(form.get('source'), 60) || 'fieldade-beta';
  let added = 0;
  try {
    const r = await env.DB.prepare('INSERT OR IGNORE INTO beta_signups (email, source, created) VALUES (?, ?, ?)')
      .bind(email, source, new Date().toISOString().slice(0, 16).replace('T', ' ')).run();
    added = r?.meta?.changes ?? 0;
  } catch (e) {
    console.error('beta insert failed', e?.message);
    return reply({ ok: false, error: 'Could not save that right now. Please try again later.' }, 502);
  }
  if (added && env.MAIL) {
    const text = `${email} joined the FieldADE beta list (${source}).\nAll sign-ups: https://admin.embry.dev/beta\n`;
    const raw = rawMessage({ name: email, email, subject: 'FieldADE beta sign-up', text });
    try { await env.MAIL.send(new EmailMessage(FROM, TO, raw)); } catch (e) { console.error('beta mail failed', e?.message); }
  }
  return reply({ ok: true });
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') ?? '';
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED.includes(origin) ? origin : ALLOWED[0],
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      Vary: 'Origin',
    };
    const reply = (body, status = 200) => Response.json(body, { status, headers: cors });

    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'POST') return reply({ ok: false, error: 'POST only' }, 405);
    if (!ALLOWED.includes(origin)) return reply({ ok: false, error: 'Forbidden' }, 403);

    // Origin can be faked, so also cap each IP. No binding (local dev, tests) means no cap.
    if (env.LIMIT) {
      const { success } = await env.LIMIT.limit({ key: req.headers.get('CF-Connecting-IP') || 'unknown' });
      if (!success) return reply({ ok: false, error: 'Too many messages. Please wait a minute and try again.' }, 429);
    }

    const tooLong = () => reply({ ok: false, error: 'That message is too long.' }, 413);
    if (Number(req.headers.get('Content-Length')) > MAX_BODY) return tooLong();

    // Content-Length can be missing or wrong, so the bytes are counted as they arrive
    // and the read stops as soon as the total passes the cap.
    let form;
    try {
      const reader = req.body.getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BODY) {
          await reader.cancel().catch(() => {});
          return tooLong();
        }
        chunks.push(value);
      }
      const bytes = new Uint8Array(total);
      let at = 0;
      for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
      form = await new Response(bytes, { headers: { 'Content-Type': req.headers.get('Content-Type') || '' } }).formData();
    } catch { return reply({ ok: false, error: 'Bad form' }, 400); }

    // Honeypot: real visitors never see this field. Pretend success so bots move on.
    if (form.get('website')) return reply({ ok: true });

    if (new URL(req.url).pathname === '/beta') return betaSignup(form, env, reply);

    const name = oneLine(form.get('name'), 120);
    const email = oneLine(form.get('email'), 200);
    const subject = oneLine(form.get('subject'), 150) || 'Project inquiry';
    const message = String(form.get('message') ?? '').trim().slice(0, 10000);
    if (!name || !message || !EMAIL_RE.test(email)) {
      return reply({ ok: false, error: 'Please fill in your name, a valid email, and a message.' }, 400);
    }

    const page = oneLine(form.get('page'), 300);
    const slot = consultSlot(form);
    const phone = oneLine(form.get('phone'), 40);
    const topic = oneLine(form.get('topic'), 200);
    const ics = slot ? consultationIcs({ ...slot, name, email, phone, topic }) : null;
    const note = ics ? 'A calendar file is attached. Add it only if you accept the call.\n' : '';
    const text = `${message}\n\n--\nFrom: ${name} <${email}>\nPage: ${page || 'unknown'}\n${note}Sent via the embry.dev contact form. Reply to answer them directly.\n`;
    const raw = rawMessage({ name, email, subject, text, ics });

    try {
      await env.MAIL.send(new EmailMessage(FROM, TO, raw));
    } catch (e) {
      console.error('send failed', e?.message);
      return reply({ ok: false, error: 'Could not send right now.' }, 502);
    }
    return reply({ ok: true });
  },
};
