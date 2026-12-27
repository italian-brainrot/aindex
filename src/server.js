import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IndexStore, StoreError } from './store.js';
import { normalizeName, rankMatches } from '../shared/fuzzy.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(projectRoot, 'public');
const sharedDir = path.join(projectRoot, 'shared');
const MAX_BODY_BYTES = 1024 * 1024;

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
  });
  response.end(body);
}

async function readJson(request) {
  const length = Number(request.headers['content-length'] ?? 0);
  if (length > MAX_BODY_BYTES) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
    }
  }
  if (!body.trim()) throw new HttpError(400, 'INVALID_JSON', 'Request body must contain JSON.');
  try {
    return JSON.parse(body);
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Request body contains invalid JSON.');
  }
}

function matchesForApi(query, records) {
  const hasQuery = normalizeName(query).length > 0;
  return rankMatches(query, records, {
    limit: Number.POSITIVE_INFINITY,
    threshold: hasQuery ? 0.22 : 0,
  }).map(({ record, score }) => ({ ...record, similarity: Number(score.toFixed(3)) }));
}

function apiIndex() {
  return {
    name: 'aindex API',
    version: 1,
    endpoints: {
      state: 'GET /api/state',
      models: 'GET|POST /api/models',
      model: 'PUT|PATCH /api/models/:id',
      modelSearch: 'GET /api/models/search?q=...',
      benchmarks: 'GET|POST /api/benchmarks',
      benchmark: 'PUT|PATCH /api/benchmarks/:id',
      benchmarkSearch: 'GET /api/benchmarks/search?q=...',
      scores: 'GET|POST /api/scores',
      score: 'PUT|PATCH /api/scores/:id',
      health: 'GET /api/health',
    },
  };
}

async function handleApi(request, response, url, store) {
  const pathname = url.pathname;
  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, PUT, PATCH, OPTIONS',
      'access-control-allow-headers': 'content-type',
    });
    response.end();
    return;
  }

  if (pathname === '/api' && request.method === 'GET') {
    sendJson(response, 200, apiIndex());
    return;
  }
  if (pathname === '/api/health' && request.method === 'GET') {
    sendJson(response, 200, { ok: true });
    return;
  }
  if (pathname === '/api/state' && request.method === 'GET') {
    sendJson(response, 200, await store.getState());
    return;
  }

  const searchMatch = pathname.match(/^\/api\/(models|benchmarks)\/search$/);
  if (searchMatch && request.method === 'GET') {
    const collection = searchMatch[1];
    const state = await store.getState();
    const query = url.searchParams.get('q') ?? '';
    sendJson(response, 200, {
      query,
      results: matchesForApi(query, state[collection]),
    });
    return;
  }

  const itemMatch = pathname.match(/^\/api\/(models|benchmarks|scores)\/([^/]+)$/);
  if (itemMatch && !(itemMatch[1] !== 'scores' && itemMatch[2] === 'search')) {
    if (!['PUT', 'PATCH'].includes(request.method)) {
      throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Use PUT or PATCH for this endpoint.');
    }
    const collection = itemMatch[1];
    let id;
    try {
      id = decodeURIComponent(itemMatch[2]);
    } catch {
      throw new HttpError(400, 'INVALID_ID', 'Record ID contains invalid URL encoding.');
    }
    const input = await readJson(request);
    let record;
    if (collection === 'models') record = await store.updateModel(id, input);
    else if (collection === 'benchmarks') record = await store.updateBenchmark(id, input);
    else record = await store.updateScore(id, input);
    sendJson(response, 200, record);
    return;
  }

  const collectionMatch = pathname.match(/^\/api\/(models|benchmarks|scores)$/);
  if (!collectionMatch) throw new HttpError(404, 'NOT_FOUND', 'API endpoint not found.');
  const collection = collectionMatch[1];

  if (request.method === 'GET') {
    const state = await store.getState();
    const query = url.searchParams.get('q');
    const records = query === null
      ? state[collection]
      : matchesForApi(query, state[collection]);
    sendJson(response, 200, records);
    return;
  }

  if (request.method === 'POST') {
    const input = await readJson(request);
    let record;
    if (collection === 'models') record = await store.createModel(input);
    else if (collection === 'benchmarks') record = await store.createBenchmark(input);
    else record = await store.createScore(input);
    sendJson(response, 201, record);
    return;
  }

  throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Use GET or POST for this endpoint.');
}

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function serveStatic(request, response, pathname) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Static files only support GET and HEAD.');
  }
  const isShared = pathname.startsWith('/shared/');
  const base = isShared ? sharedDir : publicDir;
  let relative = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (isShared) relative = relative.slice('shared/'.length);
  if (!relative || relative.includes('\0')) throw new HttpError(404, 'NOT_FOUND', 'File not found.');
  const filename = path.resolve(base, relative);
  if (filename !== base && !filename.startsWith(`${base}${path.sep}`)) {
    throw new HttpError(404, 'NOT_FOUND', 'File not found.');
  }
  let info;
  try {
    info = await stat(filename);
  } catch {
    throw new HttpError(404, 'NOT_FOUND', 'File not found.');
  }
  if (!info.isFile()) throw new HttpError(404, 'NOT_FOUND', 'File not found.');
  const body = await readFile(filename);
  response.writeHead(200, {
    'content-type': contentTypes[path.extname(filename)] ?? 'application/octet-stream',
    'content-length': body.length,
    'cache-control': 'no-cache',
  });
  response.end(request.method === 'HEAD' ? undefined : body);
}

export async function createAindexServer({ dataDir = path.join(projectRoot, 'data') } = {}) {
  const store = new IndexStore(dataDir);
  await store.init();
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        await handleApi(request, response, url, store);
      } else {
        await serveStatic(request, response, url.pathname);
      }
    } catch (error) {
      if (response.headersSent) {
        response.end();
        return;
      }
      if (error instanceof StoreError || error instanceof HttpError) {
        sendJson(response, error.status, {
          error: {
            code: error.code,
            message: error.message,
            ...(error.details ?? {}),
          },
        });
      } else {
        console.error('Request failed:', error);
        sendJson(response, 500, {
          error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on the server.' },
        });
      }
    }
  });
  server.store = store;
  return server;
}
