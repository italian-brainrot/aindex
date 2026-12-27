import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IndexStore, StoreError } from '../src/store.js';

async function makeStore(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'aindex-store-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const store = new IndexStore(dataDir);
  await store.init();
  return { store, dataDir };
}

async function expectStoreError(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof StoreError);
    assert.equal(error.code, code);
    return true;
  });
}

test('models and benchmarks are validated, canonicalized, and persisted as JSONL', async (t) => {
  const { store, dataDir } = await makeStore(t);
  const model = await store.createModel({
    name: 'GPT-4',
    date: '2023-03-14',
    url: 'https://huggingface.co/example',
    open_weight: false,
    total_parameters: 1700000000000,
    modalities: 'text, image, text',
  });
  assert.equal(model.model_id, 'gpt-4');
  assert.equal(model.date, 1678752000);
  assert.deepEqual(model.modalities, ['text', 'image']);

  const benchmark = await store.createBenchmark({ name: 'MMLU', date: 1700000000000 });
  assert.equal(benchmark.benchmark_id, 'mmlu');
  assert.equal(benchmark.date, 1700000000);

  const lines = await readFile(path.join(dataDir, 'models.jsonl'), 'utf8');
  assert.equal(lines.trim().split('\n').length, 1);
  const reloaded = new IndexStore(dataDir);
  await reloaded.init();
  assert.deepEqual(await reloaded.getState(), await store.getState());
});

test('parameter counts accept compact suffixes and reject invalid counts', async (t) => {
  const { store } = await makeStore(t);
  const model = await store.createModel({
    name: 'Compact Model',
    total_parameters: '4B',
    active_parameters: '1.5m',
  });
  assert.equal(model.total_parameters, 4e9);
  assert.equal(model.active_parameters, 1.5e6);

  await expectStoreError(store.createModel({
    name: 'Another Model',
    total_parameters: '4Q',
  }), 'VALIDATION_ERROR');
  await expectStoreError(store.createModel({
    name: 'Another Model',
    total_parameters: '-4B',
  }), 'VALIDATION_ERROR');
  await expectStoreError(store.createModel({
    name: 'Another Model',
    total_parameters: '0.5',
  }), 'VALIDATION_ERROR');
});

test('duplicate names are rejected even when typed differently', async (t) => {
  const { store } = await makeStore(t);
  await store.createModel({ name: 'GPT-4' });
  await expectStoreError(store.createModel({ name: 'gpt4' }), 'DUPLICATE_MODEL');
  await expectStoreError(store.createModel({ name: 'Gtp-4' }), 'SIMILAR_MODEL');

  const confirmed = await store.createModel({ name: 'Gtp-4', confirm_similar: true });
  assert.equal(confirmed.name, 'Gtp-4');
  assert.equal((await store.getState()).models.length, 2);

  await store.createBenchmark({ name: 'MMLU' });
  await expectStoreError(store.createBenchmark({ name: 'm ml u' }), 'DUPLICATE_BENCHMARK');
});

test('scores resolve existing entries and reject duplicate model/benchmark/source tuples', async (t) => {
  const { store } = await makeStore(t);
  await store.createModel({ name: 'GPT-4' });
  await store.createBenchmark({ name: 'MMLU' });
  const score = await store.createScore({
    model: 'gpt4',
    benchmark: 'm ml u',
    score: 86.4,
    source: 'https://example.com/result',
  });
  assert.equal(score.model, 'gpt-4');
  assert.equal(score.benchmark, 'mmlu');
  assert.equal(score.score, 86.4);

  await expectStoreError(store.createScore({
    model: 'gpt-4',
    benchmark: 'mmlu',
    score: 90,
    source: 'https://example.com/result',
  }), 'DUPLICATE_SCORE');
  const otherSource = await store.createScore({
    model: 'gpt-4',
    benchmark: 'mmlu',
    score: 90,
    source: 'https://example.com/other-result',
  });
  assert.equal(otherSource.score, 90);
  await expectStoreError(store.createScore({
    model: 'not-a-model',
    benchmark: 'mmlu',
    score: 1,
  }), 'MODEL_NOT_FOUND');
});

test('concurrent duplicate requests cannot append two models', async (t) => {
  const { store } = await makeStore(t);
  const results = await Promise.allSettled([
    store.createModel({ name: 'GPT-4' }),
    store.createModel({ name: 'gpt4' }),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
  assert.equal((await store.getState()).models.length, 1);
});

test('invalid numeric and URL fields return validation errors', async (t) => {
  const { store } = await makeStore(t);
  await expectStoreError(store.createModel({ name: 'Bad', total_parameters: -1 }), 'VALIDATION_ERROR');
  await expectStoreError(store.createBenchmark({ name: 'Bad', url: 'javascript:alert(1)' }), 'VALIDATION_ERROR');
  await expectStoreError(store.createScore({ model: 'x', benchmark: 'y', score: 'nope' }), 'MODEL_NOT_FOUND');

  await store.createModel({ name: 'Valid Model' });
  await store.createBenchmark({ name: 'Valid Benchmark' });
  await expectStoreError(store.createScore({
    model: 'valid-model',
    benchmark: 'valid-benchmark',
    score: true,
  }), 'VALIDATION_ERROR');
});

test('canonical IDs also match punctuation variants', async (t) => {
  const { store } = await makeStore(t);
  await store.createModel({ name: 'Custom Model', model_id: 'custom_model' });
  await expectStoreError(store.createModel({ name: 'Another Model', model_id: 'custom-model' }), 'DUPLICATE_MODEL');
  await store.createBenchmark({ name: 'Custom Benchmark' });
  const score = await store.createScore({
    model: 'custom-model',
    benchmark: 'custom-benchmark',
    score: 42,
  });
  assert.equal(score.model, 'custom-model');
});
