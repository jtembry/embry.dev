import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Checks the HomeADE release notes from the newest entry down to 0.5.163
// (older entries skip some versions, so the no-gap rule starts there).
const list = JSON.parse(readFileSync(new URL('../src/data/homeade-releases.json', import.meta.url), 'utf8'));
const patch = (v) => {
  const m = /^0\.5\.(\d+)$/.exec(v);
  assert.ok(m, `version ${v} is not 0.5.N`);
  return Number(m[1]);
};

test('every entry has a version, a date, a title and at least one note', () => {
  for (const e of list) {
    assert.match(e.version, /^\d+\.\d+\.\d+$/);
    assert.match(e.date, /^\d{4}-\d{2}-\d{2}$/, `${e.version} date`);
    assert.ok(typeof e.title === 'string' && e.title.trim(), `${e.version} title`);
    assert.ok(Array.isArray(e.notes) && e.notes.length >= 1, `${e.version} notes`);
    for (const n of e.notes) assert.ok(typeof n === 'string' && n.trim(), `${e.version} empty note`);
  }
});

test('no version is listed twice', () => {
  const seen = new Set(list.map((e) => e.version));
  assert.equal(seen.size, list.length);
});

test('newest first, one step at a time, down to 0.5.163', () => {
  const end = list.findIndex((e) => e.version === '0.5.163');
  assert.ok(end > 0, '0.5.163 is in the list and is not the newest');
  const head = list.slice(0, end + 1);
  for (let i = 1; i < head.length; i++) {
    assert.equal(patch(head[i].version), patch(head[i - 1].version) - 1, `gap or wrong order after ${head[i - 1].version}`);
    assert.ok(head[i].date <= head[i - 1].date, `${head[i].version} is dated after ${head[i - 1].version}`);
  }
});
