import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { Window } from 'happy-dom';

const fixture = {
  models: [
    { model_id: 'model-a', name: 'Model A', open_weight: true },
    { model_id: 'model-b', name: 'Model B', open_weight: false },
    { model_id: 'model-empty', name: 'Empty Model', open_weight: true },
  ],
  benchmarks: [
    { benchmark_id: 'mmlu', name: 'MMLU' },
    { benchmark_id: 'gpqa', name: 'GPQA' },
  ],
  scores: [
    { id: 'a-mmlu', model: 'model-a', benchmark: 'mmlu', score: 80, source: '', created_at: '2026-01-01T00:00:00.000Z' },
    { id: 'a-gpqa', model: 'model-a', benchmark: 'gpqa', score: 70, source: '', created_at: '2026-01-02T00:00:00.000Z' },
    { id: 'a-mmlu-second-source', model: 'model-a', benchmark: 'mmlu', score: 82, source: 'https://example.com/a', created_at: '2026-01-03T00:00:00.000Z' },
    { id: 'b-mmlu', model: 'model-b', benchmark: 'mmlu', score: 90, source: '', created_at: '2026-01-04T00:00:00.000Z' },
  ],
};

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

function scoreRows(document) {
  return [...document.querySelectorAll('#tab-content tbody tr')];
}

function click(document, selector) {
  const element = document.querySelector(selector);
  assert.ok(element, `Expected to find ${selector}`);
  element.click();
}

test('model and benchmark names open filtered score views', async (t) => {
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

  await import(`../public/app.js?ui-test=${Date.now()}`);
  await waitFor(() => assert.equal(scoreRows(globalThis.document).length, 4));
  const document = globalThis.document;

  click(document, '[data-tab="models"]');
  assert.equal(scoreRows(document).length, 3);
  assert.equal(document.querySelector('.score-count-button[data-record-id="model-a"]').textContent, '3 scores');
  click(document, '.entity-button[data-view-scores="model"][data-record-id="model-a"]');

  assert.equal(document.querySelector('[data-tab="scores"]').classList.contains('is-active'), true);
  assert.match(document.querySelector('#tab-content .section-heading h2').textContent, /Scores for Model A/);
  assert.equal(scoreRows(document).length, 3, 'all model results, including multiple sources, are shown');
  assert.deepEqual(
    [...document.querySelectorAll('#tab-content th')].map((cell) => cell.textContent),
    ['Benchmark', 'Score', 'Source', 'Recorded', 'Actions'],
  );
  assert.match(document.querySelector('#tab-content').textContent, /MMLU/);
  assert.match(document.querySelector('#tab-content').textContent, /GPQA/);

  click(document, '#tab-content .entity-button[data-view-scores="benchmark"][data-record-id="gpqa"]');
  assert.equal(scoreRows(document).length, 1);
  assert.match(document.querySelector('#tab-content .section-heading h2').textContent, /Scores for GPQA/);

  click(document, '[data-tab="benchmarks"]');
  assert.equal(document.querySelector('.score-count-button[data-record-id="mmlu"]').textContent, '3 scores');
  click(document, '.entity-button[data-view-scores="benchmark"][data-record-id="mmlu"]');
  assert.equal(scoreRows(document).length, 3, 'benchmark view includes results from every model');
  assert.match(document.querySelector('#tab-content').textContent, /Model A/);
  assert.match(document.querySelector('#tab-content').textContent, /Model B/);
  assert.deepEqual(
    [...document.querySelectorAll('#tab-content th')].map((cell) => cell.textContent),
    ['Model', 'Score', 'Source', 'Recorded', 'Actions'],
  );

  click(document, '[data-clear-score-filter]');
  assert.equal(scoreRows(document).length, 4);
  assert.equal(document.querySelector('[data-clear-score-filter]'), null);

  click(document, '#tab-content .entity-button[data-view-scores="model"][data-record-id="model-b"]');
  assert.equal(scoreRows(document).length, 1);
  assert.match(document.querySelector('#tab-content .section-heading h2').textContent, /Scores for Model B/);

  click(document, '[data-tab="models"]');
  click(document, '.entity-button[data-view-scores="model"][data-record-id="model-empty"]');
  assert.match(document.querySelector('#tab-content .empty-state').textContent, /No scores for Empty Model/);
  assert.ok(document.querySelector('[data-clear-score-filter]'));

  click(document, '[data-tab="models"]');
  click(document, '[data-tab="scores"]');
  assert.equal(scoreRows(document).length, 4, 'changing tabs clears the temporary filter');
});
