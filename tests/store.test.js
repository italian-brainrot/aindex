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

test('existing records can be edited and persisted with stable IDs', async (t) => {
  const { store, dataDir } = await makeStore(t);
  const model = await store.createModel({
    name: 'Alpha',
    total_parameters: '4B',
    active_parameters: '2B',
    open_weight: true,
    modalities: ['text', 'image'],
  });
  await store.createModel({ name: 'Beta' });
  const benchmark = await store.createBenchmark({ name: 'MMLU', url: 'https://example.com/mmlu' });
  const otherBenchmark = await store.createBenchmark({ name: 'GPQA' });
  const score = await store.createScore({
    model: model.model_id,
    benchmark: benchmark.benchmark_id,
    score: 80,
    source: 'https://example.com/result',
  });

  const updatedModel = await store.updateModel(model.model_id, {
    name: 'Alpha Renamed',
    total_parameters: '8B',
    url: null,
  });
  assert.equal(updatedModel.model_id, model.model_id);
  assert.equal(updatedModel.name, 'Alpha Renamed');
  assert.equal(updatedModel.total_parameters, 8e9);
  assert.equal(updatedModel.active_parameters, 2e9);
  assert.equal(updatedModel.open_weight, true);
  assert.deepEqual(updatedModel.modalities, ['text', 'image']);
  assert.equal(updatedModel.url, null);

  const updatedBenchmark = await store.updateBenchmark(benchmark.benchmark_id, {
    name: 'MMLU Renamed',
    date: null,
  });
  assert.equal(updatedBenchmark.benchmark_id, benchmark.benchmark_id);
  assert.equal(updatedBenchmark.name, 'MMLU Renamed');
  assert.equal(updatedBenchmark.url, 'https://example.com/mmlu');

  const updatedScore = await store.updateScore(score.id, {
    benchmark: otherBenchmark.benchmark_id,
    score: 91.5,
    source: null,
  });
  assert.equal(updatedScore.id, score.id);
  assert.equal(updatedScore.model, model.model_id);
  assert.equal(updatedScore.benchmark, otherBenchmark.benchmark_id);
  assert.equal(updatedScore.score, 91.5);
  assert.equal(updatedScore.source, '');
  assert.equal(updatedScore.created_at, score.created_at);

  const partialScore = await store.updateScore(score.id, { value: 92 });
  assert.equal(partialScore.score, 92);
  assert.equal(partialScore.benchmark, otherBenchmark.benchmark_id);

  const reloaded = new IndexStore(dataDir);
  await reloaded.init();
  assert.deepEqual(await reloaded.getState(), await store.getState());
  const modelLines = await readFile(path.join(dataDir, 'models.jsonl'), 'utf8');
  assert.equal(modelLines.trim().split('\n').length, 2);
});

test('edit validation excludes the current record and rejects collisions', async (t) => {
  const { store } = await makeStore(t);
  const firstModel = await store.createModel({ name: 'Alpha' });
  const secondModel = await store.createModel({ name: 'Beta' });
  const firstBenchmark = await store.createBenchmark({ name: 'MMLU' });
  const secondBenchmark = await store.createBenchmark({ name: 'GPQA' });

  const unchanged = await store.updateModel(firstModel.model_id, { name: 'Alpha' });
  assert.equal(unchanged.name, 'Alpha');
  await expectStoreError(store.updateModel(secondModel.model_id, { name: 'alpha' }), 'DUPLICATE_MODEL');
  await expectStoreError(store.updateModel(firstModel.model_id, { model_id: 'different-id' }), 'VALIDATION_ERROR');
  await expectStoreError(store.updateModel(firstModel.model_id, { name: null }), 'VALIDATION_ERROR');
  await expectStoreError(store.updateBenchmark(secondBenchmark.benchmark_id, { name: 'mmlu' }), 'DUPLICATE_BENCHMARK');

  const firstScore = await store.createScore({
    model: firstModel.model_id,
    benchmark: firstBenchmark.benchmark_id,
    score: 10,
    source: 'https://example.com/a',
  });
  const secondScore = await store.createScore({
    model: secondModel.model_id,
    benchmark: firstBenchmark.benchmark_id,
    score: 20,
    source: 'https://example.com/b',
  });
  const resaved = await store.updateScore(firstScore.id, { score: 11 });
  assert.equal(resaved.score, 11);
  await expectStoreError(store.updateScore(secondScore.id, {
    model: firstModel.model_id,
    benchmark: firstBenchmark.benchmark_id,
    source: 'https://example.com/a',
    score: 21,
  }), 'DUPLICATE_SCORE');
  await expectStoreError(store.updateScore('missing-score', { score: 1 }), 'SCORE_NOT_FOUND');
});

test('Artificial Analysis pricing, speed, latency, and license metadata are preserved', async (t) => {
  const { store, dataDir } = await makeStore(t);
  const model = await store.createModel({
    name: 'AA Model',
    license: 'Open',
    cost_per_task_usd: 0.0932,
    input_price_usd_per_million_tokens: '0.30',
    output_price_usd_per_million_tokens: 1.2,
    cache_hit_price_usd_per_million_tokens: 0.03,
    cache_write_price_usd_per_million_tokens: 0.6,
    time_per_task_minutes: 12.5,
    average_tokens_per_second: 100,
    first_answer_latency_seconds: 1.48,
    first_token_latency_seconds: 0.25,
  });
  assert.equal(model.input_price_usd_per_million_tokens, 0.3);
  assert.equal(model.cost_per_task_usd, 0.0932);
  assert.equal(model.average_tokens_per_second, 100);
  assert.equal(model.license, 'Open');

  const updated = await store.updateModel(model.model_id, { name: 'AA Model' });
  assert.equal(updated.output_price_usd_per_million_tokens, 1.2);
  assert.equal(updated.first_token_latency_seconds, 0.25);
  assert.equal(updated.license, 'Open');
  await expectStoreError(store.updateModel(model.model_id, {
    average_tokens_per_second: -1,
  }), 'VALIDATION_ERROR');

  const reloaded = new IndexStore(dataDir);
  await reloaded.init();
  assert.deepEqual(await reloaded.getState(), await store.getState());
});

test('explicit model IDs disambiguate punctuation-colliding names without weakening duplicates', async (t) => {
  const { store } = await makeStore(t);
  const plus = await store.createModel({ name: 'Command A+', model_id: 'command-a' });
  const base = await store.createModel({ name: 'Command A', model_id: 'command-a-2' });
  assert.equal(plus.model_id, 'command-a');
  assert.equal(base.model_id, 'command-a-2');
  await expectStoreError(store.createModel({ name: 'Command A' }), 'DUPLICATE_MODEL');

  const benchmark = await store.createBenchmark({ name: 'MMLU' });
  const plusScore = await store.createScore({
    model: 'Command A+', benchmark: benchmark.benchmark_id, score: 60, source: 'https://example.com/plus',
  });
  const baseScore = await store.createScore({
    model: 'Command A', benchmark: benchmark.benchmark_id, score: 40, source: 'https://example.com/base',
  });
  assert.equal(plusScore.model, 'command-a');
  assert.equal(baseScore.model, 'command-a-2');

  const updatedPlus = await store.updateModel(plus.model_id, { license: 'Open' });
  const updatedBase = await store.updateModel(base.model_id, { average_tokens_per_second: 100 });
  assert.equal(updatedPlus.license, 'Open');
  assert.equal(updatedBase.average_tokens_per_second, 100);
});
