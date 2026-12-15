import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

registerHooks({
  resolve: (spec, ctx, next) =>
    spec === 'cloudflare:email' ? { url: 'data:text/javascript,export class EmailMessage {}', shortCircuit: true } : next(spec, ctx),
});
const { default: worker } = await import('./index.js');

// A D1 stand-in over in-memory SQLite, with the real schema.
function d1() {
  const sq = new DatabaseSync(':memory:');
  sq.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  return {
    sq,
    prepare: (sql) => ({ bind: (...a) => ({ run: async () => ({ meta: { changes: Number(sq.prepare(sql).run(...a).changes) } }) }) }),
  };
}
const post = (fields, origin = 'https://embry.dev') => new Request('https://contact.embry.dev/beta', {
  method: 'POST', headers: { Origin: origin }, body: new URLSearchParams(fields),
});

test('a sign-up is saved once and mailed once', async () => {
  const DB = d1();
  let sent = 0;
  const env = { DB, MAIL: { send: async () => { sent++; } } };
  for (const email of ['Jane@Example.com', 'jane@example.com']) {
    const res = await worker.fetch(post({ email, source: 'fieldade-beta' }), env);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  }
  assert.deepEqual(DB.sq.prepare('SELECT email, source FROM beta_signups').all().map((r) => ({ ...r })), [{ email: 'jane@example.com', source: 'fieldade-beta' }]);
  assert.equal(sent, 1);
});

test('a bad address, the honeypot, and a foreign origin save nothing', async () => {
  const DB = d1();
  const env = { DB, MAIL: { send: async () => {} } };
  assert.equal((await worker.fetch(post({ email: 'not-an-email' }), env)).status, 400);
  assert.equal((await worker.fetch(post({ email: 'bot@example.com', website: 'x' }), env)).status, 200);
  assert.equal((await worker.fetch(post({ email: 'x@example.com' }, 'https://evil.example'), env)).status, 403);
  assert.equal(DB.sq.prepare('SELECT COUNT(*) AS n FROM beta_signups').get().n, 0);
});

test('a database failure is a 502, not a false yes', async () => {
  const DB = { prepare: () => ({ bind: () => ({ run: async () => { throw new Error('down'); } }) }) };
  const res = await worker.fetch(post({ email: 'a@example.com' }), { DB });
  assert.equal(res.status, 502);
});
