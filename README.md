# aindex

A local-first database and web UI for language models and their benchmark scores. Everything is stored as JSONL files, and the same HTTP API is available to AI agents and scripts.

## What is included

- **Scores, Models, and Benchmarks tabs** with searchable tables and summary counts.
- **Clickable model and benchmark names** open filtered score views: model results are grouped by benchmark, and benchmark results include every model. Score counts and multiple sources are preserved.
- **Add and edit dialogs** for models, benchmarks, and scores, with row-level Edit actions and compact parameter counts such as `4B`, `700M`, and `1.5T`.
- **Fuzzy comboboxes** for choosing existing models and benchmarks. Matching ignores capitalization, punctuation, diacritics, and letter/number spacing differences, and also handles common typos and adjacent transpositions.
- **Duplicate protection** in both the UI and API. Exact normalized duplicates are rejected; very similar names return suggestions and require an explicit confirmation before creating or renaming to a different entry.
- **A Plots tab** with an intentionally empty placeholder. Intelligence-over-time and parameter-count plots can be added later without changing the data model.
- **A JSON API** for agents, including fuzzy search endpoints.
- **JSONL persistence** with no external runtime dependencies.

## Run it

Requires Node.js 20 or newer.

```bash
npm start
```

Open [http://localhost:3000](http://localhost:3000). There is nothing to install or build; the app uses native browser modules and Node's standard library.

For development with automatic server restarts:

```bash
npm run dev
```

Configuration is available through environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | Listen address |
| `AINDEX_DATA_DIR` | `./data` | Directory containing the JSONL files |

The app itself has no runtime dependencies. Install the development dependency and run the automated API and UI tests with:

```bash
npm install
npm test
```

## Data files

The server creates these files on first use:

- `data/models.jsonl`
- `data/benchmarks.jsonl`
- `data/scores.jsonl`

Local data files are intentionally gitignored. Each non-empty line is one JSON object. Creates are appended and edits atomically rewrite the affected file; writes are serialized within a server process, and records are loaded back into memory at startup.

### Models

```json
{
  "model_id": "gpt-4",
  "name": "GPT-4",
  "date": 1678752000,
  "url": "https://huggingface.co/example",
  "open_weight": false,
  "total_parameters": 1700000000000,
  "active_parameters": null,
  "memory_gb": null,
  "context": 128000,
  "modalities": ["text", "image"]
}
```

`model_id` is initially a canonical slug derived from the name (or from an explicitly supplied `model_id`). `name` is the display name. IDs remain stable when an entry is edited, so existing score references keep working. `date` is a Unix timestamp in seconds; ISO date strings are accepted by the API and converted. Numeric metadata fields are nullable. `modalities` is an array.

In the UI and API, `total_parameters` and `active_parameters` accept either numbers or compact strings with a `K` (thousand), `M` (million), `B` (billion), or `T` (trillion) suffix. Suffixes are case-insensitive and decimals are supported, so `4B`, `4m`, and `1.5T` are valid. Values are stored as numbers.

### Benchmarks

```json
{
  "benchmark_id": "mmlu",
  "name": "MMLU",
  "date": null,
  "url": "https://example.com/mmlu"
}
```

### Scores

```json
{
  "id": "a-stable-record-id",
  "model": "gpt-4",
  "benchmark": "mmlu",
  "source": "https://example.com/result",
  "score": 86.4,
  "created_at": "2026-01-01T00:00:00.000Z"
}
```

`model` and `benchmark` contain canonical IDs. `source` is optional and is stored as an empty string when omitted. A model/benchmark/source tuple can have only one score; use a different source for another result. Scores use the benchmark's native scale—the API deliberately does not assume that every benchmark is 0–100.

## UI workflow

1. Add a model and/or benchmark if they do not already exist.
2. Open **Add score** and start typing a model or benchmark name.
3. Select an existing entry from the fuzzy list. The selected canonical ID is sent to the API.
4. Enter the score and, optionally, its source URL.
5. Use **Edit** on any table row to change its details. Score dialogs are prefilled with the existing model, benchmark, value, and source; model and benchmark dialogs retain their canonical IDs when names change.
6. Click a model or benchmark name (or its score count) to see only its related results. Model views show benchmark scores; benchmark views show model scores. Use **Show all scores** to clear the filter.

The create-model and create-benchmark forms also search existing entries as you type. If a name is already present, creation is blocked. If it is very similar to an existing entry, select the existing entry or explicitly confirm that it is different.

## API

The API is available under `/api` and allows cross-origin requests for local agent tools.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Health check |
| `GET` | `/api/state` | Return all models, benchmarks, and scores |
| `GET` | `/api/models` | List models; optionally pass `?q=` for fuzzy results |
| `POST` | `/api/models` | Create a model |
| `PUT` / `PATCH` | `/api/models/:id` | Edit a model |
| `GET` | `/api/models/search?q=...` | Fuzzy model search |
| `GET` | `/api/benchmarks` | List benchmarks; optionally pass `?q=` |
| `POST` | `/api/benchmarks` | Create a benchmark |
| `PUT` / `PATCH` | `/api/benchmarks/:id` | Edit a benchmark |
| `GET` | `/api/benchmarks/search?q=...` | Fuzzy benchmark search |
| `GET` | `/api/scores` | List scores |
| `POST` | `/api/scores` | Create a score |
| `PUT` / `PATCH` | `/api/scores/:id` | Edit a score |
| `GET` | `/api` | Endpoint index |

### Create a model

```bash
curl -X POST http://localhost:3000/api/models \
  -H 'Content-Type: application/json' \
  -d '{
    "name": "Example Model",
    "date": "2026-01-01",
    "url": "https://huggingface.co/example",
    "open_weight": true,
    "total_parameters": 7000000000,
    "active_parameters": 7000000000,
    "memory_gb": 16,
    "context": 128000,
    "modalities": ["text", "image"]
  }'
```

`name` is required. For a minimal request, `model_id` can be used instead of `name`. The optional model fields are `date`, `url`, `open_weight`, `total_parameters`, `active_parameters`, `memory_gb`, `context`, and `modalities` (an array or comma-separated string). Parameter counts also accept compact strings such as `"total_parameters": "4B"`.

### Create a benchmark

```bash
curl -X POST http://localhost:3000/api/benchmarks \
  -H 'Content-Type: application/json' \
  -d '{"name":"Example Benchmark","url":"https://example.com/benchmark"}'
```

`name` is required; `date` and `url` are optional. `benchmark_id` can be used instead of `name` for a minimal request.

### Edit an entry

Send `PUT` or `PATCH` to the item URL with the fields to change. Omitted fields are preserved; IDs and score `created_at` timestamps cannot be changed.

```bash
curl -X PUT http://localhost:3000/api/models/example-model \
  -H 'Content-Type: application/json' \
  -d '{"name":"Example Model Revised","total_parameters":"8B"}'

curl -X PATCH http://localhost:3000/api/benchmarks/example-benchmark \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com/revised-benchmark"}'

curl -X PUT http://localhost:3000/api/scores/a-stable-record-id \
  -H 'Content-Type: application/json' \
  -d '{"score":84.1,"source":"https://example.com/revised-result"}'
```

Model and benchmark updates use the same duplicate and similar-name checks as creation, excluding the record being edited. Score updates also reject duplicate model/benchmark/source tuples.

### Record a score

```bash
curl -X POST http://localhost:3000/api/scores \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "example-model",
    "benchmark": "example-benchmark",
    "score": 82.5,
    "source": "https://example.com/result"
  }'
```

`model` and `benchmark` can be canonical IDs or exact names (with the same normalization used by the UI). The server does not silently choose a fuzzy match: an unknown reference returns `404` with suggestions. `score` is required and must be finite. `source` is optional.

### Search and errors

```bash
curl 'http://localhost:3000/api/models/search?q=gpt'
```

Search responses have this shape:

```json
{
  "query": "gpt",
  "results": [{ "model_id": "gpt-4", "name": "GPT-4", "similarity": 0.6 }]
}
```

Errors use HTTP status codes and a consistent JSON body:

```json
{
  "error": {
    "code": "DUPLICATE_MODEL",
    "message": "Model “GPT-4” already exists.",
    "existing": { "model_id": "gpt-4", "name": "GPT-4" }
  }
}
```

For a very similar but not identical name, the code is `SIMILAR_MODEL` or `SIMILAR_BENCHMARK`, and `similar` contains ranked suggestions. After verifying that the new entry is genuinely different, agents can retry with `"confirm_similar": true`. Exact duplicates are always rejected.

## Project layout

```text
server.js             Process entry point
src/server.js         HTTP routing, JSON API, and static assets
src/store.js          Validation, canonical IDs, and JSONL persistence
shared/fuzzy.js       Matching shared by browser and server
shared/numbers.js     Compact number parsing shared by browser and server
public/               Native HTML, CSS, and browser JavaScript
tests/                Node test-runner coverage
```

The Plots tab is a deliberate placeholder for now; no charting dependency or placeholder data is loaded.
