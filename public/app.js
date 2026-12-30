import {
  compactName,
  findSimilar,
  isExplicitModelDisambiguation,
  rankMatches,
  recordName,
  slugifyName,
  SIMILAR_NAME_THRESHOLD,
} from '../shared/fuzzy.js';
import { parseCompactNumber } from '../shared/numbers.js';
import { sortRecords } from '../shared/sorting.js';

const defaultSorts = {
  scores: { key: 'created_at', direction: 'desc' },
  models: { key: 'name', direction: 'asc' },
  benchmarks: { key: 'name', direction: 'asc' },
};

const state = {
  models: [],
  benchmarks: [],
  scores: [],
  activeTab: 'scores',
  scoreFilter: null,
  loading: true,
  loadError: null,
  modal: null,
  sorts: {
    scores: { ...defaultSorts.scores },
    models: { ...defaultSorts.models },
    benchmarks: { ...defaultSorts.benchmarks },
  },
};

const tabContent = document.querySelector('#tab-content');
const modalRoot = document.querySelector('#modal-root');
const toastRoot = document.querySelector('#toast-root');
const storageStatus = document.querySelector('#storage-status');
let loadSequence = 0;
let lastFocusedElement = null;

const externalLinkIcon = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M14 5h5v5m0-5-9 9M19 13v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const searchIcon = '<svg class="fuzzy-search-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.3" stroke="currentColor" stroke-width="1.7"/><path d="m16 16 4 4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
const plotIcon = '<svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M5 26V6m0 20h22" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M10 21v-5m6 5V10m6 11V14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

function safeUrl(value) {
  try {
    const url = new URL(String(value));
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function recordId(record) {
  return String(record?.model_id ?? record?.benchmark_id ?? '');
}

function modelModalities(model) {
  const modalities = Array.isArray(model.modalities)
    ? model.modalities
    : String(model.modalities ?? '').split(',');
  return modalities.map((modality) => String(modality).trim()).filter(Boolean);
}

function entityScoreCount(type, id) {
  const field = type === 'model' ? 'model' : 'benchmark';
  return state.scores.filter((score) => score[field] === id).length;
}

function scoreFilterRecord() {
  if (!state.scoreFilter) return null;
  const collection = state.scoreFilter.type === 'model' ? 'models' : 'benchmarks';
  const idField = state.scoreFilter.type === 'model' ? 'model_id' : 'benchmark_id';
  return state[collection].find((record) => record[idField] === state.scoreFilter.id) ?? null;
}

function entityButton(type, record) {
  const id = recordId(record);
  const label = recordName(record);
  return `<button class="entity-button" type="button" data-view-scores="${type}" data-record-id="${escapeHtml(id)}" aria-label="View all scores for ${escapeHtml(label)}" title="View all scores for ${escapeHtml(label)}"><span class="cell-primary">${escapeHtml(label)}</span><span class="cell-secondary">${escapeHtml(id)}</span></button>`;
}

function scoreCountButton(type, record) {
  const id = recordId(record);
  const count = entityScoreCount(type, id);
  return `<button class="score-count-button" type="button" data-view-scores="${type}" data-record-id="${escapeHtml(id)}" aria-label="View ${count} score${count === 1 ? '' : 's'} for ${escapeHtml(recordName(record))}">${count} score${count === 1 ? '' : 's'}</button>`;
}

function editButton(type, id, label) {
  return `<button class="button button-quiet edit-button" type="button" data-edit="${type}" data-record-id="${escapeHtml(id)}" aria-label="Edit ${escapeHtml(label)}">Edit</button>`;
}

function formatNumber(value, compact = false) {
  if (value === null || value === undefined || value === '') return '—';
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return new Intl.NumberFormat('en', compact
    ? { notation: 'compact', maximumFractionDigits: 1 }
    : { maximumFractionDigits: 4 }).format(number);
}

function timestampValue(value) {
  if (value === null || value === undefined || value === '') return null;
  let date;
  if (typeof value === 'number' || /^\d+(\.\d+)?$/.test(String(value))) {
    const numeric = Number(value);
    date = new Date(numeric > 1e12 ? numeric : numeric * 1000);
  } else {
    date = new Date(value);
  }
  const timestamp = date.getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

function formatDate(value) {
  const timestamp = timestampValue(value);
  if (timestamp === null) return '—';
  return new Intl.DateTimeFormat('en', { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(timestamp));
}

function dateInputValue(value) {
  const timestamp = timestampValue(value);
  return timestamp === null ? '' : new Date(timestamp).toISOString().slice(0, 10);
}

function sectionHeading(title, description, action = '') {
  return `<div class="section-heading"><div><h2>${escapeHtml(title)}</h2><p>${escapeHtml(description)}</p></div>${action}</div>`;
}

function sortHeader(table, key, label) {
  const sort = state.sorts[table];
  const active = sort.key === key;
  const direction = active ? sort.direction : 'asc';
  const iconPath = active
    ? (direction === 'asc' ? 'm8 10 4-4 4 4' : 'm8 14 4 4 4-4')
    : 'm8 9 4-4 4 4M8 15l4 4 4-4';
  const icon = `<svg class="sort-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="${iconPath}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const ariaSort = active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none';
  return `<th class="sortable" aria-sort="${ariaSort}"><button class="sort-button${active ? ' is-sorted' : ''}" type="button" data-sort-table="${table}" data-sort-key="${key}" title="Sort by ${escapeHtml(label)}">${escapeHtml(label)}${icon}</button></th>`;
}

function emptyState(icon, title, description, modalType, buttonLabel) {
  return `<div class="empty-state"><div class="empty-icon" aria-hidden="true">${icon}</div><h2>${escapeHtml(title)}</h2><p>${escapeHtml(description)}</p>${modalType ? `<button class="button button-primary" type="button" data-open-modal="${modalType}"><span class="button-plus">+</span> ${escapeHtml(buttonLabel)}</button>` : ''}</div>`;
}

async function apiRequest(path, { method = 'GET', body } = {}) {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const apiError = typeof payload.error === 'string' ? { message: payload.error } : payload.error;
    const error = new Error(apiError?.message ?? `Request failed (${response.status}).`);
    error.code = apiError?.code ?? 'REQUEST_FAILED';
    error.details = apiError ?? {};
    error.status = response.status;
    throw error;
  }
  return payload;
}

function setStorageStatus(mode, label) {
  storageStatus.classList.toggle('is-loading', mode === 'loading');
  storageStatus.classList.toggle('is-error', mode === 'error');
  storageStatus.innerHTML = `<span class="status-dot"></span>${escapeHtml(label)}`;
}

async function loadState() {
  const sequence = ++loadSequence;
  state.loading = true;
  state.loadError = null;
  setStorageStatus('loading', 'Saving locally');
  render();
  try {
    const data = await apiRequest('/api/state');
    if (sequence !== loadSequence) return;
    state.models = Array.isArray(data.models) ? data.models : [];
    state.benchmarks = Array.isArray(data.benchmarks) ? data.benchmarks : [];
    state.scores = Array.isArray(data.scores) ? data.scores : [];
    state.loading = false;
    setStorageStatus('ready', 'Local JSONL');
    render();
  } catch (error) {
    if (sequence !== loadSequence) return;
    state.loading = false;
    state.loadError = error.message;
    setStorageStatus('error', 'Connection error');
    render();
  }
}

function render() {
  const counts = {
    models: state.models.length,
    benchmarks: state.benchmarks.length,
    scores: state.scores.length,
  };
  for (const [key, count] of Object.entries(counts)) {
    document.querySelector(`#stat-${key}`).textContent = state.loading ? '—' : String(count);
    document.querySelector(`#tab-count-${key}`).textContent = String(count);
  }
  document.querySelectorAll('[data-tab]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.tab === state.activeTab);
  });

  if (state.loading) {
    tabContent.innerHTML = '<div class="loading-state"><span class="spinner"></span> Loading your archive…</div>';
    return;
  }
  if (state.loadError) {
    tabContent.innerHTML = `<div class="error-state"><div class="empty-icon" aria-hidden="true">!</div><h2>Could not load the archive</h2><p>${escapeHtml(state.loadError)}</p><button class="button button-secondary" type="button" id="retry-load">Try again</button></div>`;
    document.querySelector('#retry-load')?.addEventListener('click', loadState);
    return;
  }

  if (state.activeTab === 'models') tabContent.innerHTML = renderModels();
  else if (state.activeTab === 'benchmarks') tabContent.innerHTML = renderBenchmarks();
  else if (state.activeTab === 'plots') tabContent.innerHTML = renderPlots();
  else tabContent.innerHTML = renderScores();
}

function renderScores() {
  const addButton = '<button class="button button-primary" type="button" data-open-modal="score"><span class="button-plus">+</span> Add score</button>';
  const filterRecord = scoreFilterRecord();
  const filter = filterRecord ? state.scoreFilter : null;
  const filteredScores = filter
    ? state.scores.filter((score) => score[filter.type] === filterRecord[filter.type === 'model' ? 'model_id' : 'benchmark_id'])
    : state.scores;
  const showAllButton = filter
    ? '<button class="button button-secondary" type="button" data-clear-score-filter>Show all scores</button>'
    : '';
  const actions = `<div class="section-actions">${showAllButton}${addButton}</div>`;

  if (filter && filteredScores.length === 0) {
    const otherType = filter.type === 'model' ? 'benchmark' : 'model';
    return sectionHeading(`Scores for ${recordName(filterRecord)}`, `No ${otherType} results have been recorded yet.`, actions)
      + emptyState('↗', `No scores for ${recordName(filterRecord)}`, `Add a score to start building this ${filter.type}’s results.`, 'score', 'Add a score');
  }
  if (state.scores.length === 0) {
    return sectionHeading('Scores', 'Compare models on the benchmarks you care about.', actions)
      + emptyState('↗', 'No scores yet', 'Add a model and a benchmark, then record your first result here.', 'score', 'Add your first score');
  }

  const models = new Map(state.models.map((model) => [model.model_id, model]));
  const benchmarks = new Map(state.benchmarks.map((benchmark) => [benchmark.benchmark_id, benchmark]));
  const showModel = !filter || filter.type !== 'model';
  const showBenchmark = !filter || filter.type !== 'benchmark';
  const scoreSorters = {
    model: (score) => recordName(models.get(score.model)) || score.model,
    benchmark: (score) => recordName(benchmarks.get(score.benchmark)) || score.benchmark,
    score: (score) => score.score,
    source: (score) => safeUrl(score.source),
    created_at: (score) => timestampValue(score.created_at),
  };
  const rows = sortRecords(filteredScores, state.sorts.scores, scoreSorters);
  const body = rows.map((score) => {
    const model = models.get(score.model);
    const benchmark = benchmarks.get(score.benchmark);
    const source = safeUrl(score.source);
    const modelCell = showModel ? `<td>${model ? entityButton('model', model) : `<span class="cell-primary">${escapeHtml(score.model)}</span><span class="cell-secondary">Unknown model</span>`}</td>` : '';
    const benchmarkCell = showBenchmark ? `<td>${benchmark ? entityButton('benchmark', benchmark) : `<span class="cell-primary">${escapeHtml(score.benchmark)}</span><span class="cell-secondary">Unknown benchmark</span>`}</td>` : '';
    return `<tr>
      ${modelCell}
      ${benchmarkCell}
      <td><strong class="score-value">${escapeHtml(formatNumber(score.score))}</strong></td>
      <td>${source ? `<a class="source-link" href="${escapeHtml(source)}" target="_blank" rel="noopener noreferrer">View source ${externalLinkIcon}</a>` : '<span>—</span>'}</td>
      <td>${escapeHtml(formatDate(score.created_at))}</td>
      <td>${editButton('score', score.id, `score ${formatNumber(score.score)}`)}</td>
    </tr>`;
  }).join('');

  let title = 'Scores';
  let description;
  if (filter?.type === 'model') {
    title = `Scores for ${recordName(filterRecord)}`;
    const benchmarkCount = new Set(filteredScores.map((score) => score.benchmark)).size;
    description = `${filteredScores.length} result${filteredScores.length === 1 ? '' : 's'} across ${benchmarkCount} benchmark${benchmarkCount === 1 ? '' : 's'}.`;
  } else if (filter?.type === 'benchmark') {
    title = `Scores for ${recordName(filterRecord)}`;
    const modelCount = new Set(filteredScores.map((score) => score.model)).size;
    description = `${filteredScores.length} result${filteredScores.length === 1 ? '' : 's'} across ${modelCount} model${modelCount === 1 ? '' : 's'}.`;
  } else {
    const modelCount = new Set(filteredScores.map((score) => score.model)).size;
    description = `${filteredScores.length} result${filteredScores.length === 1 ? '' : 's'} across ${modelCount} model${modelCount === 1 ? '' : 's'}.`;
  }

  return sectionHeading(title, description, actions)
    + `<div class="table-card"><div class="table-scroll"><table><thead><tr>${showModel ? sortHeader('scores', 'model', 'Model') : ''}${showBenchmark ? sortHeader('scores', 'benchmark', 'Benchmark') : ''}${sortHeader('scores', 'score', 'Score')}${sortHeader('scores', 'source', 'Source')}${sortHeader('scores', 'created_at', 'Recorded')}<th>Actions</th></tr></thead><tbody>${body}</tbody></table></div></div>`;
}

function renderModels() {
  const addButton = '<button class="button button-primary" type="button" data-open-modal="model"><span class="button-plus">+</span> Add model</button>';
  if (state.models.length === 0) {
    return sectionHeading('Models', 'Keep model details together in one place.', addButton)
      + emptyState('◇', 'No models yet', 'Add your first model with its release date, size, context, and other details.', 'model', 'Add your first model');
  }
  const modelSorters = {
    name: (model) => recordName(model),
    date: (model) => timestampValue(model.date),
    total_parameters: (model) => model.total_parameters,
    open_weight: (model) => model.open_weight,
    context: (model) => model.context,
    modalities: (model) => modelModalities(model).join(', '),
    scores: (model) => entityScoreCount('model', model.model_id),
  };
  const rows = sortRecords(state.models, state.sorts.models, modelSorters).map((model) => {
    const url = safeUrl(model.url);
    const modalities = modelModalities(model);
    return `<tr>
      <td>${entityButton('model', model)}</td>
      <td>${escapeHtml(formatDate(model.date))}</td>
      <td>${escapeHtml(formatNumber(model.total_parameters, true))}</td>
      <td><span class="badge ${model.open_weight ? 'badge-open' : 'badge-closed'}">${model.open_weight ? 'Open weights' : 'Closed'}</span></td>
      <td>${escapeHtml(formatNumber(model.context, true))}</td>
      <td><div class="modality-list">${modalities.filter(Boolean).map((modality) => `<span class="modality">${escapeHtml(modality)}</span>`).join('') || '—'}</div></td>
      <td>${scoreCountButton('model', model)}</td>
      <td><div class="row-actions">${url ? `<a class="record-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Link ${externalLinkIcon}</a>` : '<span>—</span>'}${editButton('model', model.model_id, recordName(model))}</div></td>
    </tr>`;
  }).join('');
  return sectionHeading('Models', `${state.models.length} model${state.models.length === 1 ? '' : 's'} in the archive. Select a model to see its benchmark scores.`, addButton)
    + `<div class="table-card"><div class="table-scroll"><table><thead><tr>${sortHeader('models', 'name', 'Model')}${sortHeader('models', 'date', 'Released')}${sortHeader('models', 'total_parameters', 'Parameters')}${sortHeader('models', 'open_weight', 'Weights')}${sortHeader('models', 'context', 'Context')}${sortHeader('models', 'modalities', 'Modalities')}${sortHeader('models', 'scores', 'Scores')}<th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
}

function renderBenchmarks() {
  const addButton = '<button class="button button-primary" type="button" data-open-modal="benchmark"><span class="button-plus">+</span> Add benchmark</button>';
  if (state.benchmarks.length === 0) {
    return sectionHeading('Benchmarks', 'A shared yardstick for every result.', addButton)
      + emptyState('⌁', 'No benchmarks yet', 'Add a benchmark before recording scores against it.', 'benchmark', 'Add your first benchmark');
  }
  const benchmarkSorters = {
    name: (benchmark) => recordName(benchmark),
    date: (benchmark) => timestampValue(benchmark.date),
    url: (benchmark) => safeUrl(benchmark.url),
    scores: (benchmark) => entityScoreCount('benchmark', benchmark.benchmark_id),
  };
  const rows = sortRecords(state.benchmarks, state.sorts.benchmarks, benchmarkSorters).map((benchmark) => {
    const url = safeUrl(benchmark.url);
    return `<tr><td>${entityButton('benchmark', benchmark)}</td><td>${escapeHtml(formatDate(benchmark.date))}</td><td>${url ? `<a class="record-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Benchmark site ${externalLinkIcon}</a>` : '—'}</td><td>${scoreCountButton('benchmark', benchmark)}</td><td>${editButton('benchmark', benchmark.benchmark_id, recordName(benchmark))}</td></tr>`;
  }).join('');
  return sectionHeading('Benchmarks', `${state.benchmarks.length} benchmark${state.benchmarks.length === 1 ? '' : 's'} available for scoring. Select a benchmark to see its model scores.`, addButton)
    + `<div class="table-card"><div class="table-scroll"><table><thead><tr>${sortHeader('benchmarks', 'name', 'Benchmark')}${sortHeader('benchmarks', 'date', 'Released')}${sortHeader('benchmarks', 'url', 'Link')}${sortHeader('benchmarks', 'scores', 'Scores')}<th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
}

function renderPlots() {
  return sectionHeading('Plots', 'A home for trends and comparisons.') + `<div class="plots-empty"><div class="plots-icon">${plotIcon}</div><h2>Plots are taking shape</h2><p>Intelligence over time, parameter-count comparisons, and other visualizations will appear here.</p><span class="placeholder-chip">Coming soon</span></div>`;
}

class FuzzyField {
  constructor({ input, options, hiddenInput = null, records, allowCreate = false, onChange = () => {} }) {
    this.input = input;
    this.options = options;
    this.hiddenInput = hiddenInput;
    this.records = records;
    this.allowCreate = allowCreate;
    this.onChange = onChange;
    this.selected = null;
    this.matches = [];
    this.activeIndex = -1;
    this.open = false;
    this.options.id = `${input.id}-options`;
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-controls', this.options.id);
    this.options.setAttribute('role', 'listbox');

    input.addEventListener('input', () => {
      this.selected = null;
      if (this.hiddenInput) this.hiddenInput.value = '';
      this.open = true;
      this.activeIndex = -1;
      this.renderOptions();
      this.onChange(null);
    });
    input.addEventListener('focus', () => {
      this.open = true;
      this.renderOptions();
    });
    input.addEventListener('blur', () => {
      window.setTimeout(() => {
        this.open = false;
        this.renderOptions();
      }, 120);
    });
    input.addEventListener('keydown', (event) => this.handleKeydown(event));
    this.options.addEventListener('mousedown', (event) => event.preventDefault());
    this.options.addEventListener('click', (event) => {
      const option = event.target.closest('[data-fuzzy-index]');
      if (!option) return;
      const match = this.matches[Number(option.dataset.fuzzyIndex)];
      if (match) this.select(match.record);
    });
  }

  handleKeydown(event) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.open = true;
      this.renderOptions();
      if (this.matches.length === 0) return;
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      this.activeIndex = this.activeIndex < 0
        ? (direction === 1 ? 0 : this.matches.length - 1)
        : (this.activeIndex + direction + this.matches.length) % this.matches.length;
      this.updateActiveOption();
    } else if (event.key === 'Enter' && this.open && this.activeIndex >= 0) {
      event.preventDefault();
      const match = this.matches[this.activeIndex];
      if (match) this.select(match.record);
    } else if (event.key === 'Escape' && this.open) {
      event.preventDefault();
      event.stopPropagation();
      this.open = false;
      this.renderOptions();
    }
  }

  updateActiveOption() {
    this.options.querySelectorAll('[data-fuzzy-index]').forEach((option, index) => {
      option.classList.toggle('is-active', index === this.activeIndex);
    });
    const active = this.options.querySelector(`[data-fuzzy-index="${this.activeIndex}"]`);
    if (active) this.input.setAttribute('aria-activedescendant', active.id);
    else this.input.removeAttribute('aria-activedescendant');
  }

  select(record) {
    this.selected = record;
    this.input.value = recordName(record);
    if (this.hiddenInput) this.hiddenInput.value = recordId(record);
    this.open = false;
    this.renderOptions();
    this.onChange(record);
  }

  getRecords() {
    return typeof this.records === 'function' ? this.records() : this.records;
  }

  renderOptions() {
    this.input.setAttribute('aria-expanded', String(this.open));
    if (!this.open) {
      this.options.hidden = true;
      return;
    }
    const query = this.input.value.trim();
    const records = this.getRecords();
    this.matches = rankMatches(query, records, { limit: 8, threshold: query ? 0.22 : 0 });
    this.activeIndex = Math.min(this.activeIndex, this.matches.length - 1);
    let html = '';
    if (this.matches.length > 0) {
      html += this.matches.map(({ record, score }, index) => `<button class="fuzzy-option" type="button" role="option" id="${this.options.id}-option-${index}" data-fuzzy-index="${index}" aria-selected="false"><span class="fuzzy-option-main"><span class="fuzzy-option-name">${escapeHtml(recordName(record))}</span><span class="fuzzy-option-id">${escapeHtml(recordId(record))}</span></span>${query ? `<span class="fuzzy-option-score">${Math.round(score * 100)}% match</span>` : ''}</button>`).join('');
    } else {
      const noun = records === state.models ? 'model' : 'benchmark';
      html += `<div class="fuzzy-empty">${query ? `No matching ${noun} found.` : `No ${noun}s yet. Start typing to add one.`}</div>`;
    }
    if (this.allowCreate && query) {
      html += `<div class="fuzzy-footer">Keep typing to create “${escapeHtml(query)}”, or select an existing entry above.</div>`;
    } else if (!this.allowCreate) {
      html += `<div class="fuzzy-footer">Select an existing entry to use it in this score.</div>`;
    }
    this.options.innerHTML = html;
    this.options.hidden = false;
    this.updateActiveOption();
  }
}

function fuzzyFieldMarkup({ id, label, placeholder, inputName = '', hiddenName = '', required = true, help }) {
  return `<div class="field field-full fuzzy-field"><label for="${id}">${escapeHtml(label)} ${required ? '<span class="required">*</span>' : ''}</label><div class="fuzzy-input-wrap"><input id="${id}" ${inputName ? `name="${inputName}"` : ''} type="text" placeholder="${escapeHtml(placeholder)}" autocomplete="off" spellcheck="false" ${required ? 'required' : ''}>${searchIcon}<div class="fuzzy-options" id="${id}-options" hidden></div></div>${hiddenName ? `<input type="hidden" name="${hiddenName}" id="${id}-value">` : ''}<p class="field-help">${escapeHtml(help)}</p><div class="entity-warning" data-entity-warning hidden></div></div>`;
}

function formErrorMarkup() {
  return '<div class="form-error" role="alert" hidden></div>';
}

function modalActions(submitLabel) {
  return `<div class="modal-actions"><button class="button button-secondary" type="button" data-close-modal>Cancel</button><button class="button button-primary" type="submit">${escapeHtml(submitLabel)}</button></div>`;
}

function modalHeader(title, description) {
  return `<div class="modal-header"><div><h2 id="modal-title">${escapeHtml(title)}</h2><p>${escapeHtml(description)}</p></div><button class="modal-close" type="button" data-close-modal aria-label="Close dialog">×</button></div>`;
}

function openModal(type, record = null) {
  if (state.modal) closeModal();
  lastFocusedElement = document.activeElement;
  state.modal = { type, record };
  document.body.classList.add('modal-open');

  if (type === 'api') {
    modalRoot.innerHTML = `<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">${modalHeader('API docs', 'Add or edit data from AI agents, scripts, or your own tools.')}<div class="api-docs"><p>The API uses the same JSONL store as this UI. Send JSON with a <code>Content-Type: application/json</code> header.</p><h3>Endpoints</h3><ul><li><code>GET /api/state</code> — all models, benchmarks, and scores</li><li><code>POST /api/models</code> — create a model</li><li><code>POST /api/benchmarks</code> — create a benchmark</li><li><code>POST /api/scores</code> — record a score</li><li><code>PUT /api/models/:id</code>, <code>PUT /api/benchmarks/:id</code>, and <code>PUT /api/scores/:id</code> — edit an entry (PATCH also works)</li><li><code>GET /api/models/search?q=...</code> and the benchmark equivalent — fuzzy search</li></ul><h3>Create a model</h3><pre class="api-example">curl -X POST http://localhost:3000/api/models \\
  -H 'Content-Type: application/json' \\
  -d '{"name":"Example Model","open_weight":true,"total_parameters":7000000000}'</pre><h3>Record a score</h3><pre class="api-example">curl -X POST http://localhost:3000/api/scores \\
  -H 'Content-Type: application/json' \\
  -d '{"model":"example-model","benchmark":"example-benchmark","score":82.5,"source":"https://example.com/result"}'</pre><p class="api-note">Names are matched without punctuation or capitalization differences. If a new name is very similar to an existing one, the API returns a <code>409</code> with suggestions. Set <code>confirm_similar: true</code> only after checking that it is genuinely a different entry.</p></div></section></div>`;
  } else if (type === 'model' || type === 'benchmark') {
    const isModel = type === 'model';
    const editing = Boolean(record);
    const title = editing ? `Edit ${type}` : isModel ? 'Add a model' : 'Add a benchmark';
    const description = editing
      ? `Update this ${type}. Its canonical ID will stay unchanged.`
      : isModel ? 'Create a reusable model entry for scores and plots.' : 'Create a reusable benchmark entry for scores.';
    const nameField = editing
      ? `<div class="field field-full"><label for="${type}-name">${isModel ? 'Model' : 'Benchmark'} name <span class="required">*</span></label><input id="${type}-name" name="name" type="text" required autocomplete="off"><p class="field-help">The ID “${escapeHtml(record[isModel ? 'model_id' : 'benchmark_id'])}” will remain stable, so existing scores keep working.</p><div class="entity-warning" data-entity-warning hidden></div></div>`
      : fuzzyFieldMarkup({
        id: `${type}-name`,
        label: isModel ? 'Model name' : 'Benchmark name',
        placeholder: isModel ? 'Search or type a model name…' : 'Search or type a benchmark name…',
        inputName: 'name',
        help: 'Search existing entries first. Punctuation and capitalization are ignored when matching.',
      });
    const details = isModel ? `
      <div class="field"><label for="model-date">Release date</label><input id="model-date" name="date" type="date"></div>
      <div class="field"><label for="model-url">Model URL</label><input id="model-url" name="url" type="url" placeholder="https://huggingface.co/…"></div>
      <div class="field"><label for="model-total-parameters">Total parameters</label><input id="model-total-parameters" name="total_parameters" type="text" placeholder="4B"><p class="field-help">Use a number or a K, M, B, or T suffix, such as 4B or 1.5T.</p></div>
      <div class="field"><label for="model-active-parameters">Active parameters</label><input id="model-active-parameters" name="active_parameters" type="text" placeholder="4B"><p class="field-help">Optional; enter it in the same format as total parameters.</p></div>
      <div class="field"><label for="model-memory">Memory (GB)</label><input id="model-memory" name="memory_gb" type="number" min="0" step="any" placeholder="Optional"></div>
      <div class="field"><label for="model-context">Context length</label><input id="model-context" name="context" type="number" min="0" step="1" placeholder="128000"></div>
      <div class="field field-full"><label for="model-modalities">Modalities</label><input id="model-modalities" name="modalities" type="text" placeholder="text, image, audio"><p class="field-help">Comma-separated inputs accepted by the model.</p></div>
      <div class="field"><label for="model-cost-per-task">Cost per task (USD)</label><input id="model-cost-per-task" name="cost_per_task_usd" type="number" min="0" step="any"></div>
      <div class="field"><label for="model-input-price">Input price (USD / 1M tokens)</label><input id="model-input-price" name="input_price_usd_per_million_tokens" type="number" min="0" step="any"></div>
      <div class="field"><label for="model-output-price">Output price (USD / 1M tokens)</label><input id="model-output-price" name="output_price_usd_per_million_tokens" type="number" min="0" step="any"></div>
      <div class="field"><label for="model-cache-hit-price">Cache hit price (USD / 1M tokens)</label><input id="model-cache-hit-price" name="cache_hit_price_usd_per_million_tokens" type="number" min="0" step="any"></div>
      <div class="field"><label for="model-cache-write-price">Cache write price (USD / 1M tokens)</label><input id="model-cache-write-price" name="cache_write_price_usd_per_million_tokens" type="number" min="0" step="any"></div>
      <div class="field"><label for="model-time-per-task">Time per task (minutes)</label><input id="model-time-per-task" name="time_per_task_minutes" type="number" min="0" step="any"></div>
      <div class="field"><label for="model-average-speed">Average speed (tokens / second)</label><input id="model-average-speed" name="average_tokens_per_second" type="number" min="0" step="any"></div>
      <div class="field"><label for="model-first-answer-latency">First answer latency (seconds)</label><input id="model-first-answer-latency" name="first_answer_latency_seconds" type="number" min="0" step="any"></div>
      <div class="field"><label for="model-first-token-latency">First token latency (seconds)</label><input id="model-first-token-latency" name="first_token_latency_seconds" type="number" min="0" step="any"></div>
      <div class="field"><label for="model-license">License</label><input id="model-license" name="license" type="text" placeholder="Open or Proprietary"></div>
      <label class="checkbox-row full-row"><input name="open_weight" type="checkbox"> Open weights</label>
    ` : `<div class="field"><label for="benchmark-date">Release date</label><input id="benchmark-date" name="date" type="date"></div><div class="field"><label for="benchmark-url">Benchmark URL</label><input id="benchmark-url" name="url" type="url" placeholder="https://example.com/benchmark"></div>`;
    modalRoot.innerHTML = `<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">${modalHeader(title, description)}<form class="modal-form" id="record-form"><div class="form-grid">${nameField}${details}</div><div class="similar-confirm" data-similar-confirm hidden><label><input name="confirm_similar" type="checkbox"> This is a different ${isModel ? 'model' : 'benchmark'}; I’ve checked the similar entries.</label></div>${formErrorMarkup()}${modalActions(editing ? 'Save changes' : `Create ${type}`)}</form></section></div>`;
    if (editing) {
      populateEntityForm(type, record);
      setupEditEntityForm(type, record);
    } else {
      setupEntityForm(type);
    }
  } else if (type === 'score') {
    const editing = Boolean(record);
    const title = editing ? 'Edit score' : 'Add a score';
    const description = editing
      ? 'Update the result or choose different existing entries.'
      : 'Choose existing entries with fuzzy search, then record the result.';
    modalRoot.innerHTML = `<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">${modalHeader(title, description)}<form class="modal-form" id="record-form"><div class="form-grid">${fuzzyFieldMarkup({ id: 'score-model', label: 'Model', placeholder: 'Search models…', hiddenName: 'model', help: 'Select an existing model. Add new models from the Models tab.' })}${fuzzyFieldMarkup({ id: 'score-benchmark', label: 'Benchmark', placeholder: 'Search benchmarks…', hiddenName: 'benchmark', help: 'Select an existing benchmark. Add new benchmarks from the Benchmarks tab.' })}<div class="field"><label for="score-value">Score <span class="required">*</span></label><input id="score-value" name="score" type="number" step="any" required placeholder="82.5"><p class="field-help">Use the benchmark’s native scale.</p></div><div class="field"><label for="score-source">Source URL</label><input id="score-source" name="source" type="url" placeholder="https://example.com/result"><p class="field-help">Optional, but recommended for traceability.</p></div></div>${formErrorMarkup()}${modalActions(editing ? 'Save changes' : 'Save score')}</form></section></div>`;
    setupScoreForm(record);
  }

  const firstInput = modalRoot.querySelector('input:not([type="hidden"])') ?? modalRoot.querySelector('button');
  window.setTimeout(() => firstInput?.focus(), 0);
}

function closeModal() {
  if (!state.modal) return;
  state.modal = null;
  modalRoot.innerHTML = '';
  document.body.classList.remove('modal-open');
  if (lastFocusedElement?.isConnected) lastFocusedElement.focus();
}

function showFormError(form, error) {
  const box = form.querySelector('.form-error');
  if (!box) return;
  box.textContent = error.message || String(error);
  box.hidden = false;
  box.scrollIntoView({ block: 'nearest' });
}

function clearFormError(form) {
  const box = form.querySelector('.form-error');
  if (box) box.hidden = true;
}

function numberOrNull(form, name, { compact = false, integer = false, label = name } = {}) {
  const value = form.elements[name]?.value;
  if (value === undefined || value.trim() === '') return null;

  let number;
  try {
    number = compact ? parseCompactNumber(value) : Number(value);
  } catch (error) {
    throw new Error(`${label} ${error.message}`);
  }
  if (!Number.isFinite(number)) throw new Error(`${label} must be a finite number.`);
  if (integer && !Number.isInteger(number)) throw new Error(`${label} must be a whole number.`);
  if (number < 0) throw new Error(`${label} must not be negative.`);
  return number;
}

function populateEntityForm(type, record) {
  const form = document.querySelector('#record-form');
  form.elements.name.value = record.name ?? '';
  const fields = type === 'model'
    ? [
      'date', 'url', 'total_parameters', 'active_parameters', 'memory_gb', 'context', 'modalities',
      'cost_per_task_usd', 'input_price_usd_per_million_tokens', 'output_price_usd_per_million_tokens',
      'cache_hit_price_usd_per_million_tokens', 'cache_write_price_usd_per_million_tokens',
      'time_per_task_minutes', 'average_tokens_per_second', 'first_answer_latency_seconds',
      'first_token_latency_seconds', 'license',
    ]
    : ['date', 'url'];
  for (const field of fields) {
    const element = form.elements[field];
    if (!element) continue;
    if (field === 'date') element.value = dateInputValue(record[field]);
    else if (field === 'modalities') {
      element.value = Array.isArray(record[field]) ? record[field].join(', ') : String(record[field] ?? '');
    } else element.value = record[field] ?? '';
  }
  if (form.elements.open_weight) form.elements.open_weight.checked = Boolean(record.open_weight);
}

function entityPayloadFromForm(type, form, name) {
  const isModel = type === 'model';
  const payload = {
    name,
    date: form.elements.date?.value || null,
    url: form.elements.url?.value || null,
    confirm_similar: form.elements.confirm_similar.checked,
  };
  if (isModel) {
    Object.assign(payload, {
      open_weight: form.elements.open_weight.checked,
      total_parameters: numberOrNull(form, 'total_parameters', {
        compact: true,
        integer: true,
        label: 'Total parameters',
      }),
      active_parameters: numberOrNull(form, 'active_parameters', {
        compact: true,
        integer: true,
        label: 'Active parameters',
      }),
      memory_gb: numberOrNull(form, 'memory_gb', { label: 'Memory (GB)' }),
      context: numberOrNull(form, 'context', { integer: true, label: 'Context length' }),
      modalities: form.elements.modalities.value,
      cost_per_task_usd: numberOrNull(form, 'cost_per_task_usd', { label: 'Cost per task' }),
      input_price_usd_per_million_tokens: numberOrNull(form, 'input_price_usd_per_million_tokens', { label: 'Input price' }),
      output_price_usd_per_million_tokens: numberOrNull(form, 'output_price_usd_per_million_tokens', { label: 'Output price' }),
      cache_hit_price_usd_per_million_tokens: numberOrNull(form, 'cache_hit_price_usd_per_million_tokens', { label: 'Cache hit price' }),
      cache_write_price_usd_per_million_tokens: numberOrNull(form, 'cache_write_price_usd_per_million_tokens', { label: 'Cache write price' }),
      time_per_task_minutes: numberOrNull(form, 'time_per_task_minutes', { label: 'Time per task' }),
      average_tokens_per_second: numberOrNull(form, 'average_tokens_per_second', { label: 'Average speed' }),
      first_answer_latency_seconds: numberOrNull(form, 'first_answer_latency_seconds', { label: 'First answer latency' }),
      first_token_latency_seconds: numberOrNull(form, 'first_token_latency_seconds', { label: 'First token latency' }),
      license: form.elements.license?.value || null,
    });
  }
  return payload;
}

function updateEntityForm(type, field, form) {
  const isModel = type === 'model';
  const records = isModel ? state.models : state.benchmarks;
  const input = field.input;
  const name = input.value.trim();
  const warning = form.querySelector('[data-entity-warning]');
  const confirmWrap = form.querySelector('[data-similar-confirm]');
  const confirm = form.elements.confirm_similar;
  const submit = form.querySelector('[type="submit"]');
  const exact = name ? records.find((record) => compactName(recordName(record)) === compactName(name)) : null;
  const similar = name && !field.selected ? findSimilar(name, records, SIMILAR_NAME_THRESHOLD) : [];
  let blocked = !name;

  warning.hidden = true;
  warning.classList.remove('is-exact');
  confirmWrap.hidden = true;
  if (field.selected || exact) {
    const existing = field.selected ?? exact;
    warning.innerHTML = `<strong>Already in the archive:</strong> ${escapeHtml(recordName(existing))}. Select it when adding a score, or change the name to create a different entry.`;
    warning.classList.add('is-exact');
    warning.hidden = false;
    blocked = true;
  } else if (similar.length > 0) {
    warning.innerHTML = `<strong>Possible duplicate.</strong> Similar: ${similar.map(({ record }) => escapeHtml(recordName(record))).join(', ')}. Select an existing entry or confirm this is different below.`;
    warning.hidden = false;
    confirmWrap.hidden = false;
    if (!confirm.checked) blocked = true;
  }
  submit.disabled = blocked || form.dataset.submitting === 'true';
}

function setupEntityForm(type) {
  const form = document.querySelector('#record-form');
  const isModel = type === 'model';
  const input = form.elements.name;
  const field = new FuzzyField({
    input,
    options: form.querySelector('.fuzzy-options'),
    records: () => (isModel ? state.models : state.benchmarks),
    allowCreate: true,
    onChange: () => {
      clearFormError(form);
      updateEntityForm(type, field, form);
    },
  });
  state.modal.field = field;
  form.elements.confirm_similar.addEventListener('change', () => updateEntityForm(type, field, form));
  input.addEventListener('input', () => clearFormError(form));
  form.addEventListener('submit', (event) => handleEntitySubmit(event, type, field, form));
  updateEntityForm(type, field, form);
}

function updateEditEntityForm(type, record, form) {
  const isModel = type === 'model';
  const idField = isModel ? 'model_id' : 'benchmark_id';
  const records = isModel ? state.models : state.benchmarks;
  const others = records.filter((candidate) => candidate[idField] !== record[idField]);
  const name = form.elements.name.value.trim();
  const nameId = slugifyName(name);
  const exact = name ? others.find((candidate) => (
    (compactName(candidate[idField]) === compactName(nameId)
      || compactName(recordName(candidate)) === compactName(name))
    && (!isModel || !isExplicitModelDisambiguation({ name }, record, candidate))
  )) : null;
  const nameChanged = compactName(recordName(record)) !== compactName(name);
  const similar = name && !exact && nameChanged
    ? findSimilar(name, others, SIMILAR_NAME_THRESHOLD)
    : [];
  const warning = form.querySelector('[data-entity-warning]');
  const confirmWrap = form.querySelector('[data-similar-confirm]');
  const confirm = form.elements.confirm_similar;
  const submit = form.querySelector('[type="submit"]');

  warning.hidden = true;
  warning.classList.remove('is-exact');
  confirmWrap.hidden = true;
  if (exact) {
    warning.innerHTML = `<strong>Already in the archive:</strong> Another ${type} uses “${escapeHtml(recordName(exact))}” or its ID.`;
    warning.classList.add('is-exact');
    warning.hidden = false;
  } else if (similar.length > 0) {
    warning.innerHTML = `<strong>Possible duplicate.</strong> Similar: ${similar.map(({ record: candidate }) => escapeHtml(recordName(candidate))).join(', ')}. Confirm this is a different ${type} below.`;
    warning.hidden = false;
    confirmWrap.hidden = false;
  }
  submit.disabled = !name || Boolean(exact)
    || (similar.length > 0 && !confirm.checked)
    || form.dataset.submitting === 'true';
}

function setupEditEntityForm(type, record) {
  const form = document.querySelector('#record-form');
  const input = form.elements.name;
  const update = () => updateEditEntityForm(type, record, form);
  input.addEventListener('input', () => {
    clearFormError(form);
    update();
  });
  form.elements.confirm_similar.addEventListener('change', update);
  form.addEventListener('submit', (event) => handleEditEntitySubmit(event, type, record, form));
  update();
}

async function handleEditEntitySubmit(event, type, record, form) {
  event.preventDefault();
  clearFormError(form);
  const isModel = type === 'model';
  const idField = isModel ? 'model_id' : 'benchmark_id';
  const name = form.elements.name.value.trim();
  if (!name) return showFormError(form, new Error(`Enter a ${type} name.`));

  const records = isModel ? state.models : state.benchmarks;
  const others = records.filter((candidate) => candidate[idField] !== record[idField]);
  const nameId = slugifyName(name);
  const duplicate = others.find((candidate) => (
    (compactName(candidate[idField]) === compactName(nameId)
      || compactName(recordName(candidate)) === compactName(name))
    && (!isModel || !isExplicitModelDisambiguation({ name }, record, candidate))
  ));
  if (duplicate) {
    updateEditEntityForm(type, record, form);
    return showFormError(form, new Error(`“${recordName(duplicate)}” already exists. Choose a different name.`));
  }
  const nameChanged = compactName(recordName(record)) !== compactName(name);
  const similar = nameChanged ? findSimilar(name, others, SIMILAR_NAME_THRESHOLD) : [];
  if (similar.length > 0 && !form.elements.confirm_similar.checked) {
    updateEditEntityForm(type, record, form);
    return showFormError(form, new Error(`A very similar ${type} already exists. Confirm that this is a different entry.`));
  }

  let payload;
  try {
    payload = entityPayloadFromForm(type, form, name);
  } catch (error) {
    return showFormError(form, error);
  }

  const submit = form.querySelector('[type="submit"]');
  form.dataset.submitting = 'true';
  submit.disabled = true;
  submit.textContent = 'Saving…';
  try {
    const endpoint = isModel ? '/api/models' : '/api/benchmarks';
    const updated = await apiRequest(`${endpoint}/${encodeURIComponent(record[idField])}`, {
      method: 'PUT',
      body: payload,
    });
    closeModal();
    state.activeTab = isModel ? 'models' : 'benchmarks';
    await loadState();
    showToast(`${isModel ? 'Model' : 'Benchmark'} “${recordName(updated)}” updated.`);
  } catch (error) {
    showFormError(form, error);
    if (error.details?.similar?.length) {
      form.querySelector('[data-similar-confirm]').hidden = false;
    }
  } finally {
    if (form.isConnected) {
      delete form.dataset.submitting;
      submit.textContent = 'Save changes';
      updateEditEntityForm(type, record, form);
    }
  }
}

async function handleEntitySubmit(event, type, field, form) {
  event.preventDefault();
  clearFormError(form);
  const isModel = type === 'model';
  const name = field.input.value.trim();
  if (!name) return showFormError(form, new Error(`Enter a ${type} name.`));
  if (field.selected) return showFormError(form, new Error('That entry already exists. Change the name if you mean to create a different entry.'));
  const records = isModel ? state.models : state.benchmarks;
  const exact = records.find((record) => compactName(recordName(record)) === compactName(name));
  if (exact) return showFormError(form, new Error(`“${recordName(exact)}” already exists. Select it instead of creating a duplicate.`));
  const similar = findSimilar(name, records, SIMILAR_NAME_THRESHOLD);
  if (similar.length > 0 && !form.elements.confirm_similar.checked) {
    updateEntityForm(type, field, form);
    return showFormError(form, new Error('A very similar entry already exists. Select it, or confirm that this is a different entry.'));
  }

  let payload;
  try {
    payload = entityPayloadFromForm(type, form, name);
  } catch (error) {
    return showFormError(form, error);
  }

  const submit = form.querySelector('[type="submit"]');
  form.dataset.submitting = 'true';
  submit.disabled = true;
  submit.textContent = 'Saving…';
  try {
    const record = await apiRequest(isModel ? '/api/models' : '/api/benchmarks', { method: 'POST', body: payload });
    closeModal();
    state.activeTab = isModel ? 'models' : 'benchmarks';
    await loadState();
    showToast(`${isModel ? 'Model' : 'Benchmark'} “${recordName(record)}” added.`);
  } catch (error) {
    showFormError(form, error);
    if (error.details?.similar?.length) updateEntityForm(type, field, form);
  } finally {
    if (form.isConnected) {
      delete form.dataset.submitting;
      submit.textContent = `Create ${type}`;
      updateEntityForm(type, field, form);
    }
  }
}

function setupScoreForm(record = null) {
  const form = document.querySelector('#record-form');
  const modelInput = form.querySelector('#score-model');
  const benchmarkInput = form.querySelector('#score-benchmark');
  const modelField = new FuzzyField({
    input: modelInput,
    options: form.querySelector('#score-model-options'),
    hiddenInput: form.elements.model,
    records: () => state.models,
    onChange: () => clearFormError(form),
  });
  const benchmarkField = new FuzzyField({
    input: benchmarkInput,
    options: form.querySelector('#score-benchmark-options'),
    hiddenInput: form.elements.benchmark,
    records: () => state.benchmarks,
    onChange: () => clearFormError(form),
  });
  state.modal.modelField = modelField;
  state.modal.benchmarkField = benchmarkField;
  form.addEventListener('submit', (event) => handleScoreSubmit(event, form, modelField, benchmarkField, record));

  if (record) {
    form.elements.score.value = record.score ?? '';
    form.elements.source.value = record.source ?? '';
    const model = state.models.find((candidate) => candidate.model_id === record.model);
    const benchmark = state.benchmarks.find((candidate) => candidate.benchmark_id === record.benchmark);
    if (model) modelField.select(model);
    else modelInput.value = record.model ?? '';
    if (benchmark) benchmarkField.select(benchmark);
    else benchmarkInput.value = record.benchmark ?? '';
  }
}

async function handleScoreSubmit(event, form, modelField, benchmarkField, original = null) {
  event.preventDefault();
  clearFormError(form);
  if (!modelField.selected) return showFormError(form, new Error('Choose an existing model from the fuzzy search list.'));
  if (!benchmarkField.selected) return showFormError(form, new Error('Choose an existing benchmark from the fuzzy search list.'));
  if (form.elements.score.value === '') return showFormError(form, new Error('Enter a score.'));
  const score = Number(form.elements.score.value);
  if (!Number.isFinite(score)) return showFormError(form, new Error('Score must be a finite number.'));

  const payload = {
    model: recordId(modelField.selected),
    benchmark: recordId(benchmarkField.selected),
    score,
    source: form.elements.source.value || null,
  };
  const editing = Boolean(original);
  const submit = form.querySelector('[type="submit"]');
  form.dataset.submitting = 'true';
  submit.disabled = true;
  submit.textContent = 'Saving…';
  try {
    const endpoint = editing ? `/api/scores/${encodeURIComponent(original.id)}` : '/api/scores';
    const saved = await apiRequest(endpoint, { method: editing ? 'PUT' : 'POST', body: payload });
    closeModal();
    if (!editing) state.scoreFilter = null;
    state.activeTab = 'scores';
    await loadState();
    showToast(`Score ${formatNumber(saved.score)} ${editing ? 'updated' : 'saved'}.`);
  } catch (error) {
    showFormError(form, error);
  } finally {
    if (form.isConnected) {
      delete form.dataset.submitting;
      submit.disabled = false;
      submit.textContent = editing ? 'Save changes' : 'Save score';
    }
  }
}

function showToast(message, type = 'success') {
  const toast = document.createElement('div');
  toast.className = `toast${type === 'error' ? ' is-error' : ''}`;
  toast.textContent = message;
  toastRoot.append(toast);
  window.setTimeout(() => toast.remove(), 4200);
}

document.addEventListener('click', (event) => {
  const tab = event.target.closest('[data-tab]');
  if (tab) {
    state.activeTab = tab.dataset.tab;
    state.scoreFilter = null;
    render();
    return;
  }
  const sortButton = event.target.closest('[data-sort-table][data-sort-key]');
  if (sortButton) {
    const table = sortButton.dataset.sortTable;
    const key = sortButton.dataset.sortKey;
    if (!state.sorts[table] || !key) return;
    const current = state.sorts[table];
    state.sorts[table] = {
      key,
      direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc',
    };
    render();
    document.querySelector(`[data-sort-table="${table}"][data-sort-key="${key}"]`)?.focus();
    return;
  }
  const viewScores = event.target.closest('[data-view-scores]');
  if (viewScores) {
    const type = viewScores.dataset.viewScores;
    const id = viewScores.dataset.recordId;
    const collection = type === 'model' ? 'models' : type === 'benchmark' ? 'benchmarks' : null;
    const idField = type === 'model' ? 'model_id' : 'benchmark_id';
    if (collection && state[collection].some((record) => record[idField] === id)) {
      const hidesActiveScoreSort = (type === 'model' && state.sorts.scores.key === 'model')
        || (type === 'benchmark' && state.sorts.scores.key === 'benchmark');
      if (hidesActiveScoreSort) state.sorts.scores = { ...defaultSorts.scores };
      state.scoreFilter = { type, id };
      state.activeTab = 'scores';
      render();
    }
    return;
  }
  if (event.target.closest('[data-clear-score-filter]')) {
    state.scoreFilter = null;
    render();
    return;
  }
  const open = event.target.closest('[data-open-modal]');
  if (open) {
    openModal(open.dataset.openModal);
    return;
  }
  const edit = event.target.closest('[data-edit]');
  if (edit) {
    const type = edit.dataset.edit;
    const collection = type === 'model' ? 'models' : type === 'benchmark' ? 'benchmarks' : type === 'score' ? 'scores' : null;
    const idField = type === 'model' ? 'model_id' : type === 'benchmark' ? 'benchmark_id' : 'id';
    const record = collection ? state[collection].find((candidate) => candidate[idField] === edit.dataset.recordId) : null;
    if (record) openModal(type, record);
    return;
  }
  if (event.target.closest('[data-close-modal]')) closeModal();
});

document.querySelector('#api-button').addEventListener('click', () => openModal('api'));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.modal && !event.defaultPrevented) closeModal();
});

loadState();
