import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// cloudflare:email only exists inside Workers; stub it so index.js loads in Node.
registerHooks({
  resolve: (spec, ctx, next) =>
    spec === 'cloudflare:email' ? { url: 'data:text/javascript,export class EmailMessage {}', shortCircuit: true } : next(spec, ctx),
});
const { default: worker } = await import('./index.js');

const post = () => new Request('https://contact.embry.dev', {
  method: 'POST',
  headers: { Origin: 'https://embry.dev', 'CF-Connecting-IP': '203.0.113.7' },
  body: new URLSearchParams({ name: 'Jane', email: 'jane@example.com', message: 'Hi' }),
});

test('over the limit is a 429 and sends nothing', async () => {
  let key;
  let sent = 0;
  const res = await worker.fetch(post(), {
    LIMIT: { limit: async (o) => { key = o.key; return { success: false }; } },
    MAIL: { send: async () => { sent++; } },
  });
  assert.equal(res.status, 429);
  assert.deepEqual(await res.json(), { ok: false, error: 'Too many messages. Please wait a minute and try again.' });
  assert.equal(key, '203.0.113.7');
  assert.equal(sent, 0);
});

test('under the limit or with no binding still sends', async () => {
  for (const LIMIT of [{ limit: async () => ({ success: true }) }, undefined]) {
    let sent = 0;
    const res = await worker.fetch(post(), { LIMIT, MAIL: { send: async () => { sent++; } } });
    assert.equal(res.status, 200);
    assert.equal(sent, 1);
  }
});
