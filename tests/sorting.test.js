import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { Window } from 'happy-dom';

const fixture = {
  models: [
    { model_id: 'model-a', name: 'Model A', date: '2024-01-01', total_parameters: 4e9, open_weight: true, context: 128000, modalities: ['text', 'image'], url: 'https://z.example/model-a' },
    { model_id: 'model-b', name: 'Model B', date: '2025-01-01', total_parameters: 700e6, open_weight: false, context: 8192, modalities: 'text', url: 'https://a.example/model-b' },
    { model_id: 'model-empty', name: 'Empty Model', date: null, total_parameters: null, open_weight: true, context: null, modalities: [], url: '' },
  ],
  benchmarks: [
    { benchmark_id: 'mmlu', name: 'MMLU', date: '2023-01-01', url: 'https://z.example/mmlu' },
    { benchmark_id: 'gpqa', name: 'GPQA', date: '2026-01-01', url: 'https://a.example/gpqa' },
    { benchmark_id: 'empty-bench', name: 'A Bench', date: null, url: '' },
  ],
  scores: [
    { id: 'a-mmlu', model: 'model-a', benchmark: 'mmlu', score: 80, source: '', created_at: '2026-01-01T00:00:00.000Z' },
    { id: 'a-gpqa', model: 'model-a', benchmark: 'gpqa', score: 70, source: 'https://z.example/result', created_at: '2026-01-02T00:00:00.000Z' },
    { id: 'a-mmlu-second', model: 'model-a', benchmark: 'mmlu', score: 82, source: 'https://a.example/result', created_at: '2026-01-03T00:00:00.000Z' },
    { id: 'b-mmlu', model: 'model-b', benchmark: 'mmlu', score: 90, source: 'https://m.example/result', created_at: '2026-01-04T00:00:00.000Z' },
    { id: 'b-gpqa', model: 'model-b', benchmark: 'gpqa', score: 60, source: '', created_at: '2026-01-05T00:00:00.000Z' },
  ],
};

let appSequence = 0;

async function waitFor(assertion) {
  let lastError;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      assertion();
      return;
    } catch (error) {
      lastError = error;
      await delay(10);
    }
  }
  throw lastError;
}

async function setupApp(t) {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const window = new Window({ url: 'http://localhost/' });
  window.document.write(html);
  const previousGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    fetch: globalThis.fetch,
  };
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.fetch = async (path) => {
    assert.equal(path, '/api/state');
    return {
      ok: true,
      status: 200,
      json: async () => structuredClone(fixture),
    };
  };
  t.after(async () => {
    await window.happyDOM.close();
    for (const [key, value] of Object.entries(previousGlobals)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });

  await import(`../public/app.js?sorting-test=${appSequence += 1}`);
  await waitFor(() => assert.equal(window.document.querySelectorAll('#tab-content tbody tr').length, 5));
  return window.document;
}

function click(document, selector) {
  const element = document.querySelector(selector);
  assert.ok(element, `Expected to find ${selector}`);
  element.click();
}

function clickSort(document, table, key) {
  click(document, `[data-sort-table="${table}"][data-sort-key="${key}"]`);
}

function rowIds(document, type) {
  return [...document.querySelectorAll('#tab-content tbody tr')].map((row) => (
    row.querySelector(`[data-edit="${type}"]`)?.dataset.recordId
  ));
}

function sortKeys(document) {
  return [...document.querySelectorAll('#tab-content th.sortable')].map((header) => (
    header.querySelector('.sort-button').dataset.sortKey
  ));
}

test('every score data column sorts and toggles direction', async (t) => {
  const document = await setupApp(t);
  assert.deepEqual(rowIds(document, 'score'), ['b-gpqa', 'b-mmlu', 'a-mmlu-second', 'a-gpqa', 'a-mmlu']);
  assert.deepEqual(sortKeys(document), ['model', 'benchmark', 'score', 'source', 'created_at']);
  assert.equal(document.querySelector('#tab-content th:last-child .sort-button'), null);

  clickSort(document, 'scores', 'score');
  assert.deepEqual(rowIds(document, 'score'), ['b-gpqa', 'a-gpqa', 'a-mmlu', 'a-mmlu-second', 'b-mmlu']);
  clickSort(document, 'scores', 'score');
  assert.deepEqual(rowIds(document, 'score'), ['b-mmlu', 'a-mmlu-second', 'a-mmlu', 'a-gpqa', 'b-gpqa']);

  clickSort(document, 'scores', 'model');
  assert.deepEqual(rowIds(document, 'score'), ['a-mmlu', 'a-gpqa', 'a-mmlu-second', 'b-mmlu', 'b-gpqa']);
  clickSort(document, 'scores', 'model');
  assert.deepEqual(rowIds(document, 'score'), ['b-mmlu', 'b-gpqa', 'a-mmlu', 'a-gpqa', 'a-mmlu-second']);

  clickSort(document, 'scores', 'benchmark');
  assert.deepEqual(rowIds(document, 'score'), ['a-gpqa', 'b-gpqa', 'a-mmlu', 'a-mmlu-second', 'b-mmlu']);
  clickSort(document, 'scores', 'benchmark');
  assert.deepEqual(rowIds(document, 'score'), ['a-mmlu', 'a-mmlu-second', 'b-mmlu', 'a-gpqa', 'b-gpqa']);

  clickSort(document, 'scores', 'source');
  assert.deepEqual(rowIds(document, 'score'), ['a-mmlu-second', 'b-mmlu', 'a-gpqa', 'a-mmlu', 'b-gpqa']);
  clickSort(document, 'scores', 'source');
  assert.deepEqual(rowIds(document, 'score'), ['a-gpqa', 'b-mmlu', 'a-mmlu-second', 'a-mmlu', 'b-gpqa']);

  clickSort(document, 'scores', 'created_at');
  assert.deepEqual(rowIds(document, 'score'), ['a-mmlu', 'a-gpqa', 'a-mmlu-second', 'b-mmlu', 'b-gpqa']);
  clickSort(document, 'scores', 'created_at');
  assert.deepEqual(rowIds(document, 'score'), ['b-gpqa', 'b-mmlu', 'a-mmlu-second', 'a-gpqa', 'a-mmlu']);

  clickSort(document, 'scores', 'model');
  click(document, '.entity-button[data-view-scores="model"][data-record-id="model-a"]');
  assert.deepEqual(rowIds(document, 'score'), ['a-mmlu-second', 'a-gpqa', 'a-mmlu']);
  assert.equal(document.querySelector('[data-sort-table="scores"][data-sort-key="model"]'), null);
  assert.equal(document.querySelector('[data-sort-table="scores"][data-sort-key="created_at"]').closest('th').getAttribute('aria-sort'), 'descending');
});

test('every model data column sorts numerically, by date, and by display value', async (t) => {
  const document = await setupApp(t);
  click(document, '[data-tab="models"]');
  assert.deepEqual(rowIds(document, 'model'), ['model-empty', 'model-a', 'model-b']);
  assert.deepEqual(sortKeys(document), ['name', 'date', 'total_parameters', 'open_weight', 'context', 'modalities', 'scores']);

  clickSort(document, 'models', 'name');
  assert.deepEqual(rowIds(document, 'model'), ['model-b', 'model-a', 'model-empty']);
  clickSort(document, 'models', 'name');
  assert.deepEqual(rowIds(document, 'model'), ['model-empty', 'model-a', 'model-b']);

  const cases = [
    ['date', ['model-a', 'model-b', 'model-empty'], ['model-b', 'model-a', 'model-empty']],
    ['total_parameters', ['model-b', 'model-a', 'model-empty'], ['model-a', 'model-b', 'model-empty']],
    ['open_weight', ['model-b', 'model-a', 'model-empty'], ['model-a', 'model-empty', 'model-b']],
    ['context', ['model-b', 'model-a', 'model-empty'], ['model-a', 'model-b', 'model-empty']],
    ['modalities', ['model-b', 'model-a', 'model-empty'], ['model-a', 'model-b', 'model-empty']],
    ['scores', ['model-empty', 'model-b', 'model-a'], ['model-a', 'model-b', 'model-empty']],
  ];
  for (const [key, ascending, descending] of cases) {
    clickSort(document, 'models', key);
    assert.deepEqual(rowIds(document, 'model'), ascending, `${key} ascending`);
    clickSort(document, 'models', key);
    assert.deepEqual(rowIds(document, 'model'), descending, `${key} descending`);
  }
});

test('every benchmark data column sorts and keeps missing values last', async (t) => {
  const document = await setupApp(t);
  click(document, '[data-tab="benchmarks"]');
  assert.deepEqual(rowIds(document, 'benchmark'), ['empty-bench', 'gpqa', 'mmlu']);
  assert.deepEqual(sortKeys(document), ['name', 'date', 'url', 'scores']);

  clickSort(document, 'benchmarks', 'name');
  assert.deepEqual(rowIds(document, 'benchmark'), ['mmlu', 'gpqa', 'empty-bench']);
  clickSort(document, 'benchmarks', 'name');
  assert.deepEqual(rowIds(document, 'benchmark'), ['empty-bench', 'gpqa', 'mmlu']);

  const cases = [
    ['date', ['mmlu', 'gpqa', 'empty-bench'], ['gpqa', 'mmlu', 'empty-bench']],
    ['url', ['gpqa', 'mmlu', 'empty-bench'], ['mmlu', 'gpqa', 'empty-bench']],
    ['scores', ['empty-bench', 'gpqa', 'mmlu'], ['mmlu', 'gpqa', 'empty-bench']],
  ];
  for (const [key, ascending, descending] of cases) {
    clickSort(document, 'benchmarks', key);
    assert.deepEqual(rowIds(document, 'benchmark'), ascending, `${key} ascending`);
    clickSort(document, 'benchmarks', key);
    assert.deepEqual(rowIds(document, 'benchmark'), descending, `${key} descending`);
  }
});
