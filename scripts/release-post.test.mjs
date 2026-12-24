import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { postFor, localDate, LIMITS } from './release-post.mjs';

const script = fileURLToPath(new URL('./release-post.mjs', import.meta.url));
const data = (p) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../src/data/${p}-releases.json`, import.meta.url)), 'utf8'));
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

const entry = {
  version: '1.2.3',
  date: '2026-12-01',
  title: 'A short title',
  notes: ['First note.', 'x'.repeat(250) + '.', 'Third note.'],
};

test('layout: name and version, title, notes, link', () => {
  const post = postFor('homeade', { ...entry, notes: ['First note.', 'Second note.'] }, 280);
  assert.equal(
    post,
    'HomeADE 1.2.3\nA short title\nFirst note.\nSecond note.\nhttps://embry.dev/homeade/releases',
  );
  assert.ok(postFor('fieldade', entry, 280).endsWith('\nhttps://embry.dev/fieldade/releases'));
  assert.ok(postFor('fieldade', entry, 280).startsWith('FieldADE 1.2.3\n'));
});

test('a note that does not fit is skipped whole, later ones still go in', () => {
  const post = postFor('homeade', entry, 280);
  assert.ok(post.length <= 280);
  assert.deepEqual(post.split('\n').slice(2, -1), ['First note.', 'Third note.']);
});

test('both limits hold, and the larger one can take a longer note', () => {
  const head = 'HomeADE 1.2.3\nA short title\n\nhttps://embry.dev/homeade/releases'.length;
  const fitsX = 'a'.repeat(280 - head);
  const fitsBluesky = 'b'.repeat(300 - head);
  const e = { ...entry, notes: [fitsBluesky, fitsX] };
  const x = postFor('homeade', e, LIMITS.X);
  const b = postFor('homeade', e, LIMITS.Bluesky);
  assert.equal(x.length, 280);
  assert.ok(x.includes(fitsX) && !x.includes(fitsBluesky));
  assert.equal(b.length, 300);
  assert.ok(b.includes(fitsBluesky) && !b.includes(fitsX));
});

test('a long title is cut at a word boundary', () => {
  const title = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ');
  const post = postFor('homeade', { ...entry, title }, 280);
  assert.ok(post.length <= 280);
  const line = post.split('\n')[1];
  assert.ok(title.startsWith(line + ' '));
  assert.match(line, /word\d+$/);
  assert.equal(post.split('\n').length, 3);
});

test('nothing is added: no hashtags, @names or words from outside the data', () => {
  const e = { ...entry, notes: ['Thanks @someone for this.', 'Now with #tags.', 'Plain note.'] };
  const post = postFor('homeade', e, 300);
  assert.ok(!/[@#]/.test(post));
  assert.deepEqual(post.split('\n').slice(2, -1), ['Plain note.']);
});

test('real release data fits both limits', () => {
  for (const p of ['homeade', 'fieldade']) {
    for (const e of data(p)) {
      for (const limit of Object.values(LIMITS)) {
        const post = postFor(p, e, limit);
        assert.ok(post.length <= limit, `${p} ${e.version}`);
        for (const line of post.split('\n').slice(2, -1)) assert.ok(e.notes.includes(line));
      }
    }
  }
});

test('default prints the newest HomeADE release under both headings', () => {
  const r = run();
  assert.equal(r.status, 0);
  const newest = data('homeade')[0];
  assert.match(r.stdout, /^X \(\d+\/280\)$/m);
  assert.match(r.stdout, /^Bluesky \(\d+\/300\)$/m);
  assert.ok(r.stdout.includes(`HomeADE ${newest.version}\n`));
});

test('a named version is found', () => {
  const old = data('fieldade').at(-1);
  const r = run('fieldade', old.version);
  assert.equal(r.status, 0);
  assert.ok(r.stdout.includes(`FieldADE ${old.version}\n`));
});

test('unknown product, unknown version and missing folder: one line, exit 1', () => {
  for (const args of [['nope'], ['homeade', '9.9.9'], ['--out', join(tmpdir(), 'no-such-folder-release-post')]]) {
    const r = run(...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.equal(r.stdout, '');
    assert.equal(r.stderr.trim().split('\n').length, 1);
  }
});

test('--out writes one dated file and never overwrites it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-post-'));
  try {
    const v = data('homeade')[0].version;
    const first = run('homeade', '--out', dir);
    assert.equal(first.status, 0);
    const name = `${localDate()} HomeADE ${v} post.md`;
    assert.deepEqual(readdirSync(dir), [name]);
    const body = readFileSync(join(dir, name), 'utf8');
    assert.match(body, /^X \(/);
    assert.match(body, /Bluesky \(/);
    assert.match(body, /10-20 second clip/);
    const second = run('homeade', '--out', dir);
    assert.equal(second.status, 1);
    assert.equal(readFileSync(join(dir, name), 'utf8'), body);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
