# arra-memory-tiers

The memory store of arra as a plugin: save a memory, recall it by keyword or by meaning, watch it move between the `core`, `warm` and `cold` tiers by heat, close out a session into one, read the morning tape, and review the consolidation suggestions. Fourteen routes under `/api/memory/`, the same ones arra answered when the memory store was built in, and the sleep-time consolidation workers.

## Install

```
maw plugin install Soul-Brews-Studio/arra-memory-tiers
arra plugin install Soul-Brews-Studio/arra-memory-tiers
```

Update: `maw plugin update memory-tiers`

Needs Bun and arra with plugin SDK 0.2.5 or newer (`sdk` in `plugin.json`: an older server refuses the plugin instead of running it without the host members it needs). arra no longer ships these routes (#3149): without the plugin `/api/memory/*` answers 404 with a hint that says where to install it from. The Studio pages `/memory` and `/memory/consolidation` are this plugin's own (prebuilt bundle `memory.page.mjs`, plugin SDK page type B): without the plugin those two paths show "No page here" with a link to the plugin list.

## Quick start

Nothing to configure: the plugin uses arra's own database through `ctx.host.db` and adopts the table `oracle_memories` in place; rows stay.

```
curl -s -X POST 'http://127.0.0.1:47778/api/memory/save' -H 'content-type: application/json' \
  -d '{"content":"Read the morning tape before coding","title":"Wake rule","tags":["wake"],"tier":"core"}'
curl -s 'http://127.0.0.1:47778/api/memory/recall?q=morning'
curl -s 'http://127.0.0.1:47778/api/memory/tiers?limit=3'
curl -s 'http://127.0.0.1:47778/api/memory/morning-tape?format=md'
```

| route | input | answers |
|---|---|---|
| `POST /api/memory/save` | `content` (required), `title`, `tags`, `source`, `tier`, `validFrom`, `validTo` / `validUntil` | `{ success, memory, vector }`; 400 for empty content or an inverted valid time |
| `POST /api/memory/closeout` | `summary` (required), `title`, `next`, `blockers`, `artifacts`, `tags` | the same, saved as a close-out memory |
| `GET /api/memory/recall` | `q`, `limit`, `includeCold`, `asOf` | `{ query, total, confidence, items }`, ranked |
| `GET /api/memory/search` | `q` (required), `limit`, `asOf` | semantic search over the memory vectors; 400 without `q`, 503 when the store is down |
| `GET /api/memory/fanout` | `q` (required), `limit`, `asOf` | every embedding collection, fused by reciprocal rank, re-ranked by confidence and entity links |
| `GET /api/memory/stats` | none | counts, heat buckets, confidence histogram, supersede chains, valid-time coverage |
| `GET /api/memory/tiers` | `limit` | `{ counts, total, items }` per tier |
| `GET /api/memory/morning-tape` | `limit`, `format=md` | a two-minute recovery tape, JSON or markdown |
| `GET /api/memory/consolidation/pending` (also `/suggestions`) | `limit` | near-duplicate documents the worker would supersede |
| `POST /api/memory/consolidation/:id/approve`, `/reject` (also under `/suggestions/:id/`) | `{ reason }` | approve supersedes and is audited; reject is audited |
| `GET /api/memory/worker` | none | the sleep worker's status: on or off and why, last run, suggestions emitted, queue size (what arra's `/api/health` carried as `memory.consolidationWorker`; the same status is in `/api/health` under `plugins.memory-tiers`, contributed with `host.health`, SDK 0.2.5) |

## Configuration

| env | default | what |
|---|---|---|
| `ORACLE_MEMORY_FANOUT_CONFIDENCE_WEIGHT` (legacy `ARRA_MEMORY_FANOUT_CONFIDENCE_WEIGHT`) | 0.25 | share of confidence in the fanout ranking, 0 to 1 |
| `ORACLE_MEMORY_USAGE_CONFIDENCE_WEIGHT` | 0.1 | weight of usage in the confidence score, 0 to 0.1 |
| `MEMORY_TTL_AUTOSUPERSEDE` | off | `1` or `true`: a memory past its `validTo` is marked superseded on the next read |
| `ORACLE_RETRIEVE_DEPTH` | 100 | candidate pool of the semantic search (1 to 500) |
| `ORACLE_CONSOLIDATION_WORKER` or plugin config `worker` | off | `1`: every 15 minutes (`ORACLE_CONSOLIDATION_WORKER_INTERVAL_MS`, 60 s to 24 h) ask the vector store for the neighbours of the 250 newest documents and queue a SUPERSEDE suggestion above `ORACLE_CONSOLIDATION_SIMILARITY_THRESHOLD` (0.95) |
| `ORACLE_CONSOLIDATION_LLM` or plugin config `llm` | off | `1`: also ask the model about close, non-duplicate pairs (at most `ORACLE_CONSOLIDATION_LLM_CAP`, 10, per sweep). Needs `ORACLE_ASK_LLM=1` and `ORACLE_ASK_LLM_URL` on the server (`host.llm`): without them the pass says so in `GET /api/memory/worker` and does nothing; it does not switch the model on |

The database, the tenant rules (`X-Oracle-Tenant`, `ORACLE_TENANT_API_KEYS`, `ORACLE_TENANT_TOKENS`), the API key / token check (`ARRA_API_KEY`, `ARRA_API_TOKEN`) and the embedder are arra's: the host answers 400 for a bad tenant header and 401 without the key before a handler of this plugin is called.

## Notes

- **The table.** `oracle_memories` (17 columns, 8 indexes) is adopted from core by `migrations/0000_adopt.sql`, written `IF NOT EXISTS`: a database that has it keeps every row. `oracle_entity_links` (6 M rows) is search's table and is never touched; fanout only reads it through a host port.
- **Parity with core** is tested, not claimed: `tests/parity-*.test.ts` send the same requests to this plugin and compare status and body byte for byte with what arra's own routes answered (recall, save, closeout, tiers, stats, morning tape, search, fanout, the review; tenants; the audit rows; the supersede). core's answers are recorded in `tests/golden/*.json` (a sequential tape: request n of a run is entry n), so the tests run without arra; `MT_RECORD=1 ARRA_CORE_DIR=... just test` re-records them from an arra checkout that still has `src/routes/memory`.
- **Host members used** (`host.needs` in `plugin.json`, SDK 0.2.5): `db` (read, and write to `oracle_memories` only), `tenant`, `vector` (read and write: `connect()` is core's default collection, `bge-m3` else the first; the sleep worker uses `queryById`), `llm` (the sleep LLM pass), `entities` (entity-link signals for the fanout; the table stays search's), `audit` (the approve and reject rows), `documents.supersede` (approve), `documents.bumpUsage` (what a fanout that returned a document adds to its usage), `health` (the worker status in `/api/health`, registered in `init`). Each is a port in `mt-host.ts`; a member the host does not give is a 503 naming it, never an empty 200.
- **Timeouts** (measured on a 524 k-document database): `fanout` 30 s, `search` and the four consolidation list, approve and reject routes 15 s; every other route keeps the loader's 5 s.
- **Three deliberate differences from core.** A body arra's schema refuses answers 422 on both sides with the same `error` and `code`, but `details.message` is a short sentence here and Elysia's JSON dump there. The audit rows of approve and reject are written by `host.audit`, so `who` is `plugin:memory-tiers` and the actor (`x-actor`, else `api` or `anonymous`) is inside `what`, as it already was in core's row. The supersede and the usage bump run in the request's tenant (core's approve ran the supersede in `default` when the request had none).
- **The workers.** `init` starts the sleep-time sweeps when they are switched on, `destroy` stops them and aborts the model call they wait for; never two sweeps at once. The suggestions are queued in process memory, in the same module graph the review routes read, so a suggestion queued by a sweep is listed by `consolidation/pending`; a plugin reload (or a restart) empties the queue, which the next sweep refills. The queue is per process: the stdio MCP server loads plugins in a process of its own and would run its own worker if the env switch is set there.
- **Pages.** `/memory/heat` (recall, stats, memory health) and `/memory/heat/consolidation` (the review queue; both sat at `/memory` until 2026-12-08, when arra core's memory tiers took that path) are one bundle, `memory.page.mjs` with `memory.page.css`, built from `page/` by `bun build.ts` and committed (an install runs no build); `tests/bundle.test.ts` fails when they are stale. The `Heat` menu row (section `memory`, order 60) comes with the plugin. arra's `/api/docs/json` does not list plugin routes.

## Development

```
git clone https://github.com/Soul-Brews-Studio/arra-memory-tiers && cd arra-memory-tiers
just test       # bun test --isolate tests/  (temp databases only; arra's real database is never opened)
just check      # parse every server file, validate plugin.json and the journal
just install    # copy this checkout to ~/.arra/plugins/memory-tiers
bun install && bun build.ts   # rebuild memory.page.mjs and .css from page/ (commit both)
```

The loader, guard and confidence-parity tests run arra's own loader and host and need an arra checkout: `ARRA_CORE_DIR=/path/to/arra-oracle-v3 just test` (they skip without one). Files stay at 250 lines or fewer. Test doubles: `tests/fake-host.ts` (a `ctx.host` over a bun:sqlite database that refuses what arra's host refuses), `tests/replay-ports.ts` (core's recorded answers for entity signals and supersede). Server side: `index.ts`; handlers `mt-handlers.ts`, `mt-review.ts`; store `mt-store.ts`; scoring `mt-confidence.ts`, `mt-rank.ts`, `mt-salience.ts`, `mt-rerank.ts`; search `mt-fanout.ts`, `mt-vector.ts`, `mt-search.ts`; review `mt-consolidation.ts`, `mt-plan.ts`, `mt-queue.ts`; workers `mt-worker.ts` (init, destroy, GET /worker), `mt-sleep.ts`, `mt-sleep-llm.ts`, `mt-sleep-shared.ts`; the host: ports `mt-host.ts`, database `mt-db.ts`. SDK types: `plugin-sdk.d.ts` (copied from arra's `docs/sdk/`).

Versioning: CalVer `yy.m.d-alpha.HMM`, `just calver` to bump.
