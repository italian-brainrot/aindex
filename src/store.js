import { appendFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  compactName,
  findSimilar,
  isExplicitModelDisambiguation,
  recordName,
  slugifyName,
  SIMILAR_NAME_THRESHOLD,
} from '../shared/fuzzy.js';
import { parseCompactNumber } from '../shared/numbers.js';

export class StoreError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function cleanString(value, field, { required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new StoreError(400, 'VALIDATION_ERROR', `${field} is required.`);
    return null;
  }
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new StoreError(400, 'VALIDATION_ERROR', `${field} must be a string.`);
  }
  const result = String(value).trim();
  if (!result) {
    if (required) throw new StoreError(400, 'VALIDATION_ERROR', `${field} is required.`);
    return null;
  }
  return result;
}

function optionalNumber(value, field, { integer = false, nonNegative = false, compact = false } = {}) {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return null;
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new StoreError(400, 'VALIDATION_ERROR', `${field} must be a finite number.`);
  }
  let number;
  try {
    number = compact ? parseCompactNumber(value) : Number(value);
  } catch (error) {
    throw new StoreError(400, 'VALIDATION_ERROR', `${field} ${error.message}`);
  }
  if (!Number.isFinite(number)) {
    throw new StoreError(400, 'VALIDATION_ERROR', `${field} must be a finite number.`);
  }
  if (integer && !Number.isInteger(number)) {
    throw new StoreError(400, 'VALIDATION_ERROR', `${field} must be an integer.`);
  }
  if (nonNegative && number < 0) {
    throw new StoreError(400, 'VALIDATION_ERROR', `${field} must not be negative.`);
  }
  return number;
}

function optionalUrl(value, field) {
  const string = cleanString(value, field);
  if (string === null) return null;
  try {
    const url = new URL(string);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Unsupported protocol');
    return url.toString();
  } catch {
    throw new StoreError(400, 'VALIDATION_ERROR', `${field} must be a valid http(s) URL.`);
  }
}

function optionalDate(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value.trim()))) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
      throw new StoreError(400, 'VALIDATION_ERROR', 'date must be a valid Unix timestamp.');
    }
    // Accept milliseconds as a convenience, but persist Unix seconds.
    return Math.floor(numeric > 1e12 ? numeric / 1000 : numeric);
  }
  const milliseconds = Date.parse(String(value));
  if (!Number.isFinite(milliseconds)) {
    throw new StoreError(400, 'VALIDATION_ERROR', 'date must be an ISO date or Unix timestamp.');
  }
  return Math.floor(milliseconds / 1000);
}

function parseModalities(value) {
  if (value === undefined || value === null || value === '') return [];
  const values = Array.isArray(value) ? value : String(value).split(',');
  return [...new Set(values.map((item) => String(item).trim().toLowerCase()).filter(Boolean))];
}

function entityIdentity(input, kind) {
  const idField = kind === 'model' ? 'model_id' : 'benchmark_id';
  const genericField = kind === 'model' ? 'model' : 'benchmark';
  const name = cleanString(input.name ?? input[idField] ?? input[genericField], `${kind} name`, {
    required: true,
  });
  const id = slugifyName(input[idField] ?? name);
  if (!id) {
    throw new StoreError(400, 'VALIDATION_ERROR', `${kind} name must contain letters or numbers.`);
  }
  return { name, id };
}

function modelMetadata(input) {
  if (input.open_weight !== undefined && typeof input.open_weight !== 'boolean') {
    throw new StoreError(400, 'VALIDATION_ERROR', 'open_weight must be a boolean.');
  }
  return {
    date: optionalDate(input.date),
    url: optionalUrl(input.url, 'url'),
    open_weight: input.open_weight ?? false,
    total_parameters: optionalNumber(input.total_parameters, 'total_parameters', {
      integer: true,
      nonNegative: true,
      compact: true,
    }),
    active_parameters: optionalNumber(input.active_parameters, 'active_parameters', {
      integer: true,
      nonNegative: true,
      compact: true,
    }),
    memory_gb: optionalNumber(input.memory_gb, 'memory_gb', { nonNegative: true }),
    context: optionalNumber(input.context, 'context', { integer: true, nonNegative: true }),
    modalities: parseModalities(input.modalities),
    cost_per_task_usd: optionalNumber(input.cost_per_task_usd, 'cost_per_task_usd', { nonNegative: true }),
    input_price_usd_per_million_tokens: optionalNumber(
      input.input_price_usd_per_million_tokens,
      'input_price_usd_per_million_tokens',
      { nonNegative: true },
    ),
    output_price_usd_per_million_tokens: optionalNumber(
      input.output_price_usd_per_million_tokens,
      'output_price_usd_per_million_tokens',
      { nonNegative: true },
    ),
    cache_hit_price_usd_per_million_tokens: optionalNumber(
      input.cache_hit_price_usd_per_million_tokens,
      'cache_hit_price_usd_per_million_tokens',
      { nonNegative: true },
    ),
    cache_write_price_usd_per_million_tokens: optionalNumber(
      input.cache_write_price_usd_per_million_tokens,
      'cache_write_price_usd_per_million_tokens',
      { nonNegative: true },
    ),
    time_per_task_minutes: optionalNumber(input.time_per_task_minutes, 'time_per_task_minutes', { nonNegative: true }),
    average_tokens_per_second: optionalNumber(
      input.average_tokens_per_second,
      'average_tokens_per_second',
      { nonNegative: true },
    ),
    first_answer_latency_seconds: optionalNumber(
      input.first_answer_latency_seconds,
      'first_answer_latency_seconds',
      { nonNegative: true },
    ),
    first_token_latency_seconds: optionalNumber(
      input.first_token_latency_seconds,
      'first_token_latency_seconds',
      { nonNegative: true },
    ),
    license: cleanString(input.license, 'license'),
  };
}

function benchmarkMetadata(input) {
  return {
    date: optionalDate(input.date),
    url: optionalUrl(input.url, 'url'),
  };
}

function similarRecords(matches) {
  return matches.map(({ record, score }) => ({
    ...record,
    similarity: Number(score.toFixed(3)),
  }));
}

function assertObject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new StoreError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object.');
  }
}

function collectionKind(collection) {
  if (collection === 'models') return 'model';
  if (collection === 'benchmarks') return 'benchmark';
  return 'score';
}

export class IndexStore {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.files = {
      models: 'models.jsonl',
      benchmarks: 'benchmarks.jsonl',
      scores: 'scores.jsonl',
    };
    this.models = [];
    this.benchmarks = [];
    this.scores = [];
    this.mutationQueue = Promise.resolve();
    this.ready = this.initialize();
  }

  async initialize() {
    await mkdir(this.dataDir, { recursive: true });
    const collections = await Promise.all(
      Object.entries(this.files).map(async ([collection, filename]) => {
        const contents = await readFile(path.join(this.dataDir, filename), 'utf8').catch((error) => {
          if (error.code === 'ENOENT') return '';
          throw error;
        });
        const records = [];
        for (const [index, line] of contents.split('\n').entries()) {
          if (!line.trim()) continue;
          try {
            records.push(JSON.parse(line));
          } catch {
            throw new Error(`Invalid JSON in ${filename} at line ${index + 1}.`);
          }
        }
        return [collection, records];
      }),
    );
    for (const [collection, records] of collections) this[collection] = records;
  }

  async init() {
    return this.ready;
  }

  async getState() {
    await this.ready;
    return {
      models: this.models,
      benchmarks: this.benchmarks,
      scores: this.scores,
    };
  }

  enqueue(operation) {
    const run = this.mutationQueue.then(async () => {
      await this.ready;
      return operation();
    });
    this.mutationQueue = run.catch(() => {});
    return run;
  }

  async append(collection, record) {
    const filename = path.join(this.dataDir, this.files[collection]);
    await appendFile(filename, `${JSON.stringify(record)}\n`, 'utf8');
    this[collection].push(record);
    return record;
  }

  async rewrite(collection, records) {
    const filename = path.join(this.dataDir, this.files[collection]);
    const temporary = `${filename}.${process.pid}.${randomUUID()}.tmp`;
    const contents = records.map((record) => `${JSON.stringify(record)}\n`).join('');
    try {
      await writeFile(temporary, contents, 'utf8');
      await rename(temporary, filename);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
    this[collection] = records;
  }

  async replace(collection, idField, id, record) {
    const records = this[collection].map((candidate) => (
      candidate[idField] === id ? record : candidate
    ));
    await this.rewrite(collection, records);
    return record;
  }

  findById(collection, id) {
    const idField = collection === 'models' ? 'model_id' : collection === 'benchmarks' ? 'benchmark_id' : 'id';
    const record = this[collection].find((candidate) => candidate[idField] === id);
    if (!record) {
      const kind = collectionKind(collection);
      const label = kind[0].toUpperCase() + kind.slice(1);
      throw new StoreError(404, `${kind.toUpperCase()}_NOT_FOUND`, `${label} “${id}” was not found.`);
    }
    return record;
  }

  async createModel(input) {
    assertObject(input);
    return this.enqueue(async () => {
      const { name, id } = entityIdentity(input, 'model');
      const duplicate = this.models.find((model) => (
        (compactName(model.model_id) === compactName(id) || compactName(recordName(model)) === compactName(name))
        && !isExplicitModelDisambiguation(input, null, model)
      ));
      if (duplicate) {
        throw new StoreError(409, 'DUPLICATE_MODEL', `Model “${recordName(duplicate)}” already exists.`, {
          existing: duplicate,
        });
      }

      const similar = findSimilar(name, this.models, SIMILAR_NAME_THRESHOLD);
      if (similar.length > 0 && input.confirm_similar !== true) {
        throw new StoreError(
          409,
          'SIMILAR_MODEL',
          `“${name}” is very similar to an existing model. Select the existing model or confirm this is different.`,
          { similar: similarRecords(similar) },
        );
      }

      const record = {
        model_id: id,
        name,
        ...modelMetadata(input),
      };
      return this.append('models', record);
    });
  }

  async updateModel(modelId, input) {
    assertObject(input);
    return this.enqueue(async () => {
      const existing = this.findById('models', modelId);
      if (input.model_id !== undefined && input.model_id !== existing.model_id) {
        throw new StoreError(400, 'VALIDATION_ERROR', 'model_id cannot be changed.');
      }
      const nameInput = input.name !== undefined
        ? input.name
        : input.model !== undefined ? input.model : existing.name;
      const name = cleanString(nameInput, 'model name', { required: true });
      const nameId = slugifyName(name);
      if (!nameId) {
        throw new StoreError(400, 'VALIDATION_ERROR', 'model name must contain letters or numbers.');
      }
      const merged = { ...existing, ...input, model_id: existing.model_id };
      const others = this.models.filter((model) => model.model_id !== existing.model_id);
      const duplicate = others.find((model) => (
        (compactName(model.model_id) === compactName(nameId)
          || compactName(recordName(model)) === compactName(name))
        && !isExplicitModelDisambiguation(input, existing, model)
      ));
      if (duplicate) {
        throw new StoreError(409, 'DUPLICATE_MODEL', `Model “${recordName(duplicate)}” already exists.`, {
          existing: duplicate,
        });
      }

      const nameChanged = compactName(recordName(existing)) !== compactName(name);
      const similar = nameChanged ? findSimilar(name, others, SIMILAR_NAME_THRESHOLD) : [];
      if (similar.length > 0 && input.confirm_similar !== true) {
        throw new StoreError(
          409,
          'SIMILAR_MODEL',
          `“${name}” is very similar to an existing model. Select the existing model or confirm this is different.`,
          { similar: similarRecords(similar) },
        );
      }

      const record = {
        ...existing,
        model_id: existing.model_id,
        name,
        ...modelMetadata(merged),
      };
      return this.replace('models', 'model_id', existing.model_id, record);
    });
  }

  async createBenchmark(input) {
    assertObject(input);
    return this.enqueue(async () => {
      const { name, id } = entityIdentity(input, 'benchmark');
      const existing = this.benchmarks.find((benchmark) => (
        compactName(benchmark.benchmark_id) === compactName(id) || compactName(recordName(benchmark)) === compactName(name)
      ));
      if (existing) {
        throw new StoreError(409, 'DUPLICATE_BENCHMARK', `Benchmark “${recordName(existing)}” already exists.`, {
          existing,
        });
      }

      const similar = findSimilar(name, this.benchmarks, SIMILAR_NAME_THRESHOLD);
      if (similar.length > 0 && input.confirm_similar !== true) {
        throw new StoreError(
          409,
          'SIMILAR_BENCHMARK',
          `“${name}” is very similar to an existing benchmark. Select the existing benchmark or confirm this is different.`,
          { similar: similarRecords(similar) },
        );
      }

      const record = {
        benchmark_id: id,
        name,
        ...benchmarkMetadata(input),
      };
      return this.append('benchmarks', record);
    });
  }

  async updateBenchmark(benchmarkId, input) {
    assertObject(input);
    return this.enqueue(async () => {
      const existing = this.findById('benchmarks', benchmarkId);
      if (input.benchmark_id !== undefined && input.benchmark_id !== existing.benchmark_id) {
        throw new StoreError(400, 'VALIDATION_ERROR', 'benchmark_id cannot be changed.');
      }
      const nameInput = input.name !== undefined
        ? input.name
        : input.benchmark !== undefined ? input.benchmark : existing.name;
      const name = cleanString(nameInput, 'benchmark name', { required: true });
      const nameId = slugifyName(name);
      if (!nameId) {
        throw new StoreError(400, 'VALIDATION_ERROR', 'benchmark name must contain letters or numbers.');
      }
      const merged = { ...existing, ...input, benchmark_id: existing.benchmark_id };
      const others = this.benchmarks.filter((benchmark) => benchmark.benchmark_id !== existing.benchmark_id);
      const duplicate = others.find((benchmark) => (
        compactName(benchmark.benchmark_id) === compactName(nameId)
        || compactName(recordName(benchmark)) === compactName(name)
      ));
      if (duplicate) {
        throw new StoreError(409, 'DUPLICATE_BENCHMARK', `Benchmark “${recordName(duplicate)}” already exists.`, {
          existing: duplicate,
        });
      }

      const nameChanged = compactName(recordName(existing)) !== compactName(name);
      const similar = nameChanged ? findSimilar(name, others, SIMILAR_NAME_THRESHOLD) : [];
      if (similar.length > 0 && input.confirm_similar !== true) {
        throw new StoreError(
          409,
          'SIMILAR_BENCHMARK',
          `“${name}” is very similar to an existing benchmark. Select the existing benchmark or confirm this is different.`,
          { similar: similarRecords(similar) },
        );
      }

      const record = {
        ...existing,
        benchmark_id: existing.benchmark_id,
        name,
        ...benchmarkMetadata(merged),
      };
      return this.replace('benchmarks', 'benchmark_id', existing.benchmark_id, record);
    });
  }

  resolveEntity(records, reference, kind) {
    const idField = kind === 'model' ? 'model_id' : 'benchmark_id';
    const direct = records.find((record) => record[idField] === reference);
    if (direct) return direct;

    const exactNameMatches = records.filter((record) => recordName(record) === String(reference).trim());
    if (exactNameMatches.length === 1) return exactNameMatches[0];
    if (exactNameMatches.length > 1) {
      throw new StoreError(409, 'AMBIGUOUS_ENTITY', `More than one ${kind} matches “${reference}”.`);
    }

    const referenceKey = compactName(reference);
    if (!referenceKey) {
      throw new StoreError(400, 'VALIDATION_ERROR', `${kind} reference must contain letters or numbers.`);
    }
    const matches = records.filter((record) => (
      compactName(recordName(record)) === referenceKey
      || compactName(record[idField]) === referenceKey
    ));
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new StoreError(409, 'AMBIGUOUS_ENTITY', `More than one ${kind} matches “${reference}”.`);
    }

    const similar = findSimilar(reference, records, 0.35);
    throw new StoreError(
      404,
      `${kind.toUpperCase()}_NOT_FOUND`,
      `${kind === 'model' ? 'Model' : 'Benchmark'} “${reference}” was not found. Choose an existing entry.`,
      { similar: similarRecords(similar) },
    );
  }

  async createScore(input) {
    assertObject(input);
    return this.enqueue(async () => {
      const modelReference = cleanString(input.model ?? input.model_id ?? input.modelId, 'model', {
        required: true,
      });
      const benchmarkReference = cleanString(
        input.benchmark ?? input.benchmark_id ?? input.benchmarkId,
        'benchmark',
        { required: true },
      );
      const model = this.resolveEntity(this.models, modelReference, 'model');
      const benchmark = this.resolveEntity(this.benchmarks, benchmarkReference, 'benchmark');
      const score = optionalNumber(input.score ?? input.value, 'score');
      if (score === null) {
        throw new StoreError(400, 'VALIDATION_ERROR', 'score is required and must be a finite number.');
      }
      const source = optionalUrl(input.source, 'source') ?? '';
      const existing = this.scores.find((record) => (
        record.model === model.model_id
        && record.benchmark === benchmark.benchmark_id
        && String(record.source ?? '') === source
      ));
      if (existing) {
        throw new StoreError(
          409,
          'DUPLICATE_SCORE',
          'A score already exists for this model, benchmark, and source.',
          { existing },
        );
      }

      const record = {
        id: randomUUID(),
        model: model.model_id,
        benchmark: benchmark.benchmark_id,
        source,
        score,
        created_at: new Date().toISOString(),
      };
      return this.append('scores', record);
    });
  }

  async updateScore(scoreId, input) {
    assertObject(input);
    return this.enqueue(async () => {
      const existing = this.findById('scores', scoreId);
      if (input.id !== undefined && input.id !== existing.id) {
        throw new StoreError(400, 'VALIDATION_ERROR', 'score id cannot be changed.');
      }
      const merged = { ...existing, ...input };
      if (input.model === undefined) {
        if (input.model_id !== undefined) merged.model = input.model_id;
        else if (input.modelId !== undefined) merged.model = input.modelId;
      }
      if (input.benchmark === undefined) {
        if (input.benchmark_id !== undefined) merged.benchmark = input.benchmark_id;
        else if (input.benchmarkId !== undefined) merged.benchmark = input.benchmarkId;
      }

      const modelReference = cleanString(merged.model ?? merged.model_id ?? merged.modelId, 'model', {
        required: true,
      });
      const benchmarkReference = cleanString(
        merged.benchmark ?? merged.benchmark_id ?? merged.benchmarkId,
        'benchmark',
        { required: true },
      );
      const model = this.resolveEntity(this.models, modelReference, 'model');
      const benchmark = this.resolveEntity(this.benchmarks, benchmarkReference, 'benchmark');
      const scoreInput = input.score !== undefined
        ? input.score
        : input.value !== undefined ? input.value : existing.score;
      const score = optionalNumber(scoreInput, 'score');
      if (score === null) {
        throw new StoreError(400, 'VALIDATION_ERROR', 'score is required and must be a finite number.');
      }
      const source = optionalUrl(merged.source, 'source') ?? '';
      const duplicate = this.scores.find((record) => (
        record !== existing
        && record.model === model.model_id
        && record.benchmark === benchmark.benchmark_id
        && String(record.source ?? '') === source
      ));
      if (duplicate) {
        throw new StoreError(
          409,
          'DUPLICATE_SCORE',
          'A score already exists for this model, benchmark, and source.',
          { existing: duplicate },
        );
      }

      const record = {
        ...existing,
        id: existing.id,
        model: model.model_id,
        benchmark: benchmark.benchmark_id,
        source,
        score,
        created_at: existing.created_at,
      };
      return this.replace('scores', 'id', existing.id, record);
    });
  }
}
