// The deploy workflow runs a third-party action and npm install with a repository token. This holds the
// rules that keep a hijacked tag or an install script from changing the live site: every action is
// pinned to a commit, and only the deploy job may publish.
// Run: node --test scripts/deploy-workflow.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const text = readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8');
const lines = text.split('\n').filter((l) => !/^\s*#/.test(l));

// Split into the part before `jobs:` and one block per job (two-space keys under jobs).
const jobsAt = lines.findIndex((l) => /^jobs:\s*$/.test(l));
const head = lines.slice(0, jobsAt).join('\n');
const jobs = {};
let current = null;
for (const l of lines.slice(jobsAt + 1)) {
  const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(l);
  if (m) { current = m[1]; jobs[current] = []; } else if (current) jobs[current].push(l);
}
for (const k of Object.keys(jobs)) jobs[k] = jobs[k].join('\n');

test('every action is pinned to a full commit SHA with its version in a comment', () => {
  const uses = lines.filter((l) => /^\s*(- )?uses:/.test(l));
  assert.equal(uses.length, 3, `expected the workflow's three actions, found ${uses.length}`);
  for (const l of uses) {
    assert.match(l, /uses: [\w.-]+\/[\w.-]+(\/[\w.-]+)*@[0-9a-f]{40} # v\d\S*\s*$/, `not pinned: ${l.trim()}`);
  }
  assert.match(jobs.build, /uses: withastro\/action@[0-9a-f]{40} # v3\n\s+with:\n\s+node-version: 22/);
});

test('the workflow token is read-only; only the deploy job may publish', () => {
  // The whole top-level block is the one line: anything after it would be another permission.
  assert.match(head, /^permissions:\n {2}contents: read\n(?! )/m);
  assert.doesNotMatch(head, /: write\b|write-all/);
  assert.deepEqual(Object.keys(jobs), ['build', 'deploy']);
  assert.doesNotMatch(jobs.build, /permissions:|: write\b|write-all/);
  assert.match(jobs.deploy, /^ {4}permissions:\n {6}pages: write\n {6}id-token: write\n(?! {6})/m);
  assert.equal(lines.join("\n").match(/: write\b/g).length, 2);
});

test('checkout does not leave the token in the checkout', () => {
  assert.match(jobs.build, /uses: actions\/checkout@[0-9a-f]{40} # v4\n\s+with:\n\s+persist-credentials: false/);
});

test('the deploy job runs after the build and runs no repo code', () => {
  assert.match(jobs.deploy, /^ {4}needs: build$/m);
  assert.doesNotMatch(jobs.deploy, /actions\/checkout|^\s+run:/m);
  assert.match(jobs.deploy, /^ {4}environment:\n {6}name: github-pages\n {6}url: \$\{\{ steps\.deployment\.outputs\.page_url \}\}$/m);
  assert.match(jobs.deploy, /- id: deployment\n\s+uses: actions\/deploy-pages@[0-9a-f]{40} # v4/);
  assert.doesNotMatch(jobs.build, /deploy-pages/);
});
