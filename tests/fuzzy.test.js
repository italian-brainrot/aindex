import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findSimilar,
  normalizeName,
  rankMatches,
  similarity,
  slugifyName,
} from '../shared/fuzzy.js';

test('normalization ignores punctuation, case, diacritics, and letter-number spacing', () => {
  assert.equal(normalizeName('  GPT-4 '), 'gpt 4');
  assert.equal(normalizeName('gpt4'), 'gpt 4');
  assert.equal(normalizeName('GPT_4'), 'gpt 4');
  assert.equal(normalizeName('Café Model'), 'cafe model');
  assert.equal(slugifyName('GPT-4'), 'gpt-4');
});

test('similarity handles typos and adjacent transpositions', () => {
  assert.equal(similarity('GPT-4', 'gpt4'), 1);
  assert.ok(similarity('Gtp-4', 'GPT-4') >= 0.8);
  assert.ok(similarity('gpt', 'GPT-4') > 0.5);
});

test('fuzzy ranking returns useful existing records', () => {
  const records = [{ name: 'GPT-4' }, { name: 'Llama 3' }, { name: 'GPT-4o' }];
  const matches = rankMatches('gpt 4', records);
  assert.equal(matches[0].record.name, 'GPT-4');
  assert.ok(matches.some(({ record }) => record.name === 'GPT-4o'));
  assert.equal(findSimilar('gpt4', records).some(({ record }) => record.name === 'GPT-4'), false);
});
