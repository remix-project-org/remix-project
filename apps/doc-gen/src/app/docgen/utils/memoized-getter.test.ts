import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defineGetterMemoized } from './memoized-getter.ts';

test('retries a getter after an exception and memoizes its success', () => {
  const obj: { value?: number } = {};
  const failure = new Error('not ready');
  let calls = 0;
  defineGetterMemoized(obj, 'value', () => {
    if (++calls === 1) throw failure;
    return 42;
  });
  assert.throws(() => obj.value, error => error === failure);
  assert.equal(obj.value, 42);
  assert.equal(obj.value, 42);
  assert.equal(calls, 2);
});

test('still detects a recursive getter', () => {
  const obj: { value?: number } = {};
  defineGetterMemoized(obj, 'value', () => obj.value);
  assert.throws(() => obj.value, /Detected recursion/);
});
