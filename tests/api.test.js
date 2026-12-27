import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAindexServer } from '../src/server.js';

async function withServer(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'aindex-api-'));
  const server = await createAindexServer({ dataDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  });
  const address = server.address();
  return { baseUrl: `http://127.0.0.1:${address.port}`, dataDir };
}

async function request(baseUrl, pathName, options = {}) {
  const response = await fetch(`${baseUrl}${pathName}`, options);
  const body = await response.json();
  return { response, body };
}

test('HTTP API supports the complete add-data workflow and static app assets', async (t) => {
  const { baseUrl } = await withServer(t);
  const health = await request(baseUrl, '/api/health');
  assert.equal(health.response.status, 200);
  assert.deepEqual(health.body, { ok: true });

  const home = await fetch(baseUrl);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /aindex/);
  const shared = await fetch(`${baseUrl}/shared/fuzzy.js`);
  assert.equal(shared.status, 200);
  assert.match(await shared.text(), /normalizeName/);

  const model = await request(baseUrl, '/api/models', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'GPT-4',
      open_weight: true,
      total_parameters: '4B',
      active_parameters: '1.5m',
    }),
  });
  assert.equal(model.response.status, 201);
  assert.equal(model.body.model_id, 'gpt-4');
  assert.equal(model.body.total_parameters, 4e9);
  assert.equal(model.body.active_parameters, 1.5e6);

  const benchmark = await request(baseUrl, '/api/benchmarks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'MMLU' }),
  });
  assert.equal(benchmark.response.status, 201);

  const score = await request(baseUrl, '/api/scores', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'gpt4', benchmark: 'mmlu', score: 86.4 }),
  });
  assert.equal(score.response.status, 201);
  assert.equal(score.body.model, 'gpt-4');

  const state = await request(baseUrl, '/api/state');
  assert.equal(state.body.models.length, 1);
  assert.equal(state.body.benchmarks.length, 1);
  assert.equal(state.body.scores.length, 1);

  const search = await request(baseUrl, '/api/models/search?q=gpt');
  assert.equal(search.response.status, 200);
  assert.equal(search.body.results[0].name, 'GPT-4');
  const noMatches = await request(baseUrl, '/api/models/search?q=zzzzzzzz');
  assert.deepEqual(noMatches.body.results, []);

  const duplicate = await request(baseUrl, '/api/models', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'gpt4' }),
  });
  assert.equal(duplicate.response.status, 409);
  assert.equal(duplicate.body.error.code, 'DUPLICATE_MODEL');
  assert.equal(duplicate.body.error.existing.name, 'GPT-4');
});

test('HTTP API returns useful validation and routing errors', async (t) => {
  const { baseUrl } = await withServer(t);
  const invalid = await request(baseUrl, '/api/models', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{not json',
  });
  assert.equal(invalid.response.status, 400);
  assert.equal(invalid.body.error.code, 'INVALID_JSON');

  const missing = await request(baseUrl, '/api/nope');
  assert.equal(missing.response.status, 404);
  assert.equal(missing.body.error.code, 'NOT_FOUND');

  const notFound = await request(baseUrl, '/api/scores', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'missing', benchmark: 'missing', score: 1 }),
  });
  assert.equal(notFound.response.status, 404);
  assert.equal(notFound.body.error.code, 'MODEL_NOT_FOUND');
});

test('HTTP API edits models, benchmarks, and scores by ID', async (t) => {
  const { baseUrl } = await withServer(t);
  const json = (body) => ({ headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const model = await request(baseUrl, '/api/models', {
    method: 'POST',
    ...json({ name: 'GPT-4', total_parameters: '4B', active_parameters: '2B' }),
  });
  const benchmark = await request(baseUrl, '/api/benchmarks', {
    method: 'POST',
    ...json({ name: 'MMLU' }),
  });
  const score = await request(baseUrl, '/api/scores', {
    method: 'POST',
    ...json({ model: model.body.model_id, benchmark: benchmark.body.benchmark_id, score: 80 }),
  });

  const updatedModel = await request(baseUrl, `/api/models/${model.body.model_id}`, {
    method: 'PUT',
    ...json({ name: 'GPT-4 Updated', total_parameters: '8B' }),
  });
  assert.equal(updatedModel.response.status, 200);
  assert.equal(updatedModel.body.model_id, model.body.model_id);
  assert.equal(updatedModel.body.name, 'GPT-4 Updated');
  assert.equal(updatedModel.body.total_parameters, 8e9);
  assert.equal(updatedModel.body.active_parameters, 2e9);

  const updatedBenchmark = await request(baseUrl, `/api/benchmarks/${benchmark.body.benchmark_id}`, {
    method: 'PATCH',
    ...json({ url: 'https://example.com/mmlu' }),
  });
  assert.equal(updatedBenchmark.response.status, 200);
  assert.equal(updatedBenchmark.body.name, 'MMLU');
  assert.equal(updatedBenchmark.body.url, 'https://example.com/mmlu');

  const updatedScore = await request(baseUrl, `/api/scores/${score.body.id}`, {
    method: 'PUT',
    ...json({ score: 90.5, source: null }),
  });
  assert.equal(updatedScore.response.status, 200);
  assert.equal(updatedScore.body.id, score.body.id);
  assert.equal(updatedScore.body.score, 90.5);
  assert.equal(updatedScore.body.source, '');
  assert.equal(updatedScore.body.created_at, score.body.created_at);

  const state = await request(baseUrl, '/api/state');
  assert.equal(state.body.models[0].name, 'GPT-4 Updated');
  assert.equal(state.body.benchmarks[0].url, 'https://example.com/mmlu');
  assert.equal(state.body.scores[0].score, 90.5);

  const missing = await request(baseUrl, '/api/models/not-a-model', {
    method: 'PUT',
    ...json({ name: 'Missing' }),
  });
  assert.equal(missing.response.status, 404);
  assert.equal(missing.body.error.code, 'MODEL_NOT_FOUND');
});
