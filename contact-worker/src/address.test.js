import { test } from 'node:test';
import assert from 'node:assert/strict';
import { displayName, replyTo } from './address.js';

test('comma and angle address stay inside one quoted name', () => {
  const line = replyTo('x <evil@example.com>, y', 'v@example.com');
  assert.equal(line, '"x evil@example.com, y" <v@example.com>');
  assert.equal(line.match(/<[^>]*>/g).length, 1);
});
test('plain name with comma is quoted', () => assert.equal(displayName('Jane, Doe'), '"Jane, Doe"'));
test('non-ASCII name is an encoded word', () => assert.match(displayName('José <a@b.c>, x'), /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/));
test('empty name leaves only the address', () => assert.equal(replyTo('<>', 'v@example.com'), '<v@example.com>'));
