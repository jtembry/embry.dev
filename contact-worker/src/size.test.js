import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// cloudflare:email only exists inside Workers; stub it so index.js loads in Node.
registerHooks({
  resolve: (spec, ctx, next) =>
    spec === 'cloudflare:email' ? { url: 'data:text/javascript,export class EmailMessage {}', shortCircuit: true } : next(spec, ctx),
});
const { default: worker } = await import('./index.js');

const CAP = 256 * 1024;
const TOO_LONG = { ok: false, error: 'That message is too long.' };
const URLENC = 'application/x-www-form-urlencoded';

// Counts mail and fails the test if the database is touched.
const makeEnv = () => {
  const env = { sent: 0, db: 0 };
  env.MAIL = { send: async () => { env.sent++; } };
  env.DB = { prepare: () => { env.db++; throw new Error('database touched'); } };
  return env;
};

// A body of 64 KB chunks with no Content-Length. `pulled` counts the chunks the worker asked for.
function streamed(url, chunks) {
  const state = { pulled: 0, cancelled: false };
  const chunk = new Uint8Array(64 * 1024).fill(97);
  const body = new ReadableStream({
    pull(c) {
      if (state.pulled >= chunks) return c.close();
      state.pulled++;
      c.enqueue(chunk);
    },
    cancel() { state.cancelled = true; },
  }, { highWaterMark: 0 });
  const req = new Request(url, {
    method: 'POST',
    headers: { Origin: 'https://embry.dev', 'Content-Type': URLENC },
    body,
    duplex: 'half',
  });
  return { req, state };
}

test('a Content-Length over the cap is a 413 and sends nothing', async () => {
  for (const path of ['/', '/beta']) {
    const env = makeEnv();
    const req = new Request(`https://contact.embry.dev${path}`, {
      method: 'POST',
      headers: { Origin: 'https://embry.dev', 'Content-Type': URLENC, 'Content-Length': String(CAP + 1) },
      body: 'name=Jane&email=jane%40example.com&message=Hi',
    });
    const res = await worker.fetch(req, env);
    assert.equal(res.status, 413);
    assert.deepEqual(await res.json(), TOO_LONG);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://embry.dev');
    assert.equal(env.sent, 0);
    assert.equal(env.db, 0);
  }
});

test('a streamed body over the cap is a 413, sends nothing and stops reading early', async () => {
  for (const path of ['/', '/beta']) {
    const env = makeEnv();
    const { req, state } = streamed(`https://contact.embry.dev${path}`, 100);
    assert.equal(req.headers.get('Content-Length'), null);
    const res = await worker.fetch(req, env);
    assert.equal(res.status, 413);
    assert.deepEqual(await res.json(), TOO_LONG);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://embry.dev');
    assert.equal(env.sent, 0);
    assert.equal(env.db, 0);
    assert.ok(state.cancelled, 'the rest of the body is cancelled');
    assert.ok(state.pulled <= 6, `read ${state.pulled} of 100 chunks`);
  }
});

test('the rate limit is still checked before the size', async () => {
  const env = makeEnv();
  env.LIMIT = { limit: async () => ({ success: false }) };
  const { req, state } = streamed('https://contact.embry.dev', 100);
  const res = await worker.fetch(req, env);
  assert.equal(res.status, 429);
  assert.equal(state.pulled, 0);
});

test('a 10,000-character message under the cap still sends, URL-encoded or multipart', async () => {
  const message = '\u00e9'.repeat(10000); // 6 bytes a character once URL-encoded
  const fields = { name: 'Jane', email: 'jane@example.com', message };
  const multipart = new FormData();
  for (const [k, v] of Object.entries(fields)) multipart.set(k, v);
  for (const body of [new URLSearchParams(fields), multipart]) {
    const env = makeEnv();
    const res = await worker.fetch(new Request('https://contact.embry.dev', {
      method: 'POST', headers: { Origin: 'https://embry.dev' }, body,
    }), env);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(env.sent, 1);
  }
});

test('a streamed body under the cap still sends', async () => {
  const env = makeEnv();
  const text = new TextEncoder().encode('name=Jane&email=jane%40example.com&message=Hi');
  const body = new ReadableStream({ start(c) { c.enqueue(text.slice(0, 10)); c.enqueue(text.slice(10)); c.close(); } });
  const res = await worker.fetch(new Request('https://contact.embry.dev', {
    method: 'POST', headers: { Origin: 'https://embry.dev', 'Content-Type': URLENC }, body, duplex: 'half',
  }), env);
  assert.equal(res.status, 200);
  assert.equal(env.sent, 1);
});

test('a missing or unparseable body is still a 400 Bad form', async () => {
  const requests = [
    new Request('https://contact.embry.dev', { method: 'POST', headers: { Origin: 'https://embry.dev' } }),
    new Request('https://contact.embry.dev', {
      method: 'POST', headers: { Origin: 'https://embry.dev', 'Content-Type': 'application/json' }, body: '{"name":"Jane"}',
    }),
  ];
  for (const req of requests) {
    const env = makeEnv();
    const res = await worker.fetch(req, env);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { ok: false, error: 'Bad form' });
    assert.equal(env.sent, 0);
  }
});
