import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCompactNumber } from '../shared/numbers.js';

test('compact numbers support K, M, B, and T suffixes in either case', () => {
  const cases = new Map([
    ['4B', 4e9],
    ['4m', 4e6],
    ['700K', 700000],
    ['1.5T', 1.5e12],
    [' 2.5 b ', 2.5e9],
    ['.5M', 5e5],
    ['4200000000', 4200000000],
    ['1e3', 1000],
    [4, 4],
  ]);

  for (const [input, expected] of cases) {
    assert.equal(parseCompactNumber(input), expected, String(input));
  }
});

test('compact numbers reject malformed or non-finite values', () => {
  for (const input of ['', 'B', '4Q', '4BB', 'four', 'Infinity', NaN, null, undefined, true]) {
    assert.throws(() => parseCompactNumber(input), /optional K, M, B, or T suffix/);
  }
});
