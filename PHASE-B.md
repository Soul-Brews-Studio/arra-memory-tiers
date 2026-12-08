# PHASE-B: take the memory cluster out of core (after wave 0 lands: #3132 tables, #3133 host API, #3134 pages, #3152 auth)

Line numbers are arra at `9f19e0d1` (branch `feat/split-memory-3149`, which carries one extra commit: `oracle_memories` on `ADOPTABLE_TABLES`, `src/plugins/plugin-db.ts:25`, with `tests/plugins/plugin-db-adopt-memories.test.ts`). Phase A built this plugin and left core as it was, except that one line.
Do the steps in order; each box is one change. The Studio pages are NOT in this plugin yet (phase A decision): the pages move after #3134, as a second PR.

## Status, 2026-12-08 (plugin side of phase B done; core removal waits on step 1 below)

Done in this repo (plugin 0.2.0, SDK `^0.2.2`): every port of `mt-host.ts` is built from a `ctx.host` member (`vector`, `entities`, `documents.supersede`, `documents.bumpUsage`, `audit`; the database is `host.db`, the tenant `host.tenant`), so `search` and `fanout` no longer answer 503 for a missing port; `mt-guard.ts`, `mt-tenant.ts` and the own database handle are deleted; the timeouts are in `plugin.json` (fanout 30000, search and the four review routes 15000); core's answers are recorded in `tests/golden/` and the parity tests replay them without arra. Proven on a real arra server (core's memory extension switched off, plugin installed in a temp home, `ARRA_API_TOKEN` set): all 14 routes answer 401 without the token, and 200 or 404 with it; search and fanout answer from a vector-proxy.

Not done, and why (each is a missing piece, not a choice):
- **Step 1, the workers.** `sleep-consolidation.ts` and `sleep-consolidation-llm.ts` call `store.queryById(id, 6)` (nearest neighbours of a stored vector); `host.vector.connect()` gives `query`, `addDocuments`, `deleteDocuments` only. Emulating it with `query(text)` re-embeds 250 documents per sweep and changes the neighbours, so it is not a port. Needs `queryById` on `HostVectorStore` (SDK 0.2.3, additive). `host.llm.ask` replaces `envAskClient` but needs `ORACLE_ASK_LLM=1` where the worker forced it on; `host.health.contribute` does not exist (the `memory.consolidationWorker` health block).
- **Step 1, the rest of `consolidation.ts`.** `runConsolidationWorker` with `dryRun: false`, `consolidation-llm.ts` (`input.llm`), `fact-curation.ts` and `createConsolidationWorker` have no production caller in core (`rg createConsolidationWorker src`: its own file; the route only calls the dry-run, which `mt-plan.ts` already is). They write documents through drizzle and `runWithTenant`; a plugin has neither. Decide with Nat: retire them as `memory-consolidation.ts` (step 2) or give the host a tenant-scoped supersede for background work.
- **Steps 3 to 6 of the core removal** (the routes, extensions, openapi, catalog, tests, RETIRED rows) follow once the workers have a home, because the queue and the routes must move in one release.

## 0. Blockers before core drops its routes

What the plugin takes from core through `mt-host.ts` ports today, and what #3133's host (read in `/opt/tmp/arra-3110/wt-host/src/plugins/sdk/types.ts`, uncommitted at the time of writing) gives for each:

| port (`mt-host.ts`) | core code it stands for | in the #3133 host? | to do |
|---|---|---|---|
| `vector` (`models()`, `connect(key)` with `query` and `addDocuments`) | `src/vector/factory.ts` `getEmbeddingModels`, `ensureVectorStoreConnected('bge-m3')`; used by save/closeout (`vector.ts:25`), search (`search.ts:21`) and fanout (`fanout.ts:162`) | **no**: `host.documents.search` searches documents, it does not write memory vectors or query a named collection | ask #3133 for `host.vector` (`models()`, `connect(key)`); until then save answers `vector.indexed:false`, search/fanout 503 |
| `entitySignals(ids, query, tenant)` | `entitySignalsForCandidates` + `augmentQueryWithAcronyms` over `oracle_entity_links` (`fanout.ts:180`) | **no** | ask for `host.search.entitySignals`; the table stays search's, never adopt it |
| `supersede({oldId,newId,reason}, tenant)` | `runSupersede` (`consolidation.ts:5,36`): writes `oracle_documents` and `supersede_log` | partly: `host.documents.supersede(id, by, reason?)` | adapt it: `setHost({ supersede: (r) => adapt(await host.documents.supersede(r.oldId, r.newId, r.reason)) })`; check it returns the `{payload,isError}` JSON of `runSupersede` and that a missing document is an error, not a throw (`tests/parity-review.test.ts` is the proof) |
| `reinforce(ids)` | `bumpDocumentUsage` (`reinforcement.ts:1`) bumps `oracle_documents.usage_count` | **no** (`host.db` writes only owned tables) | ask for `host.documents.touch(ids)`; until then fanout does not bump usage |
| `audit_log` insert and read (plain SQL in `mt-consolidation.ts`, `writeAudit`) | `db.insert(auditLog)` (`consolidation.ts:146`) | read yes (`host.db.all`); **write no** (not an owned table) | ask for `host.audit.append({who, what, requestId})` or an `audit_log` exception in `host.db.write`; replace `writeAudit` and the two `db.prepare` calls |
| `oracle_documents`, `oracle_fts_content`, `oracle_document_content` reads (`mt-plan.ts`, `mt-search.ts`) | the consolidation scan, the bi-temporal filter, the supersede status | yes: `host.db.all` (read-only default) | swap `openDb()` for `host.db` behind the one function in `mt-db.ts`; `Database.prepare().all()` becomes `host.db.all(sql, params)` (synchronous, same rows) |

- [ ] **Tenant (#3133).** `mt-tenant.ts` ports `src/middleware/tenant.ts:7-130,157-165`. Use `host.tenant.where()` / `id()` and delete it. Careful: core's `currentTenantId()` is `undefined` with no tenant header and then reads are NOT narrowed (every tenant), while `activeTenantId()` is `'default'`. `host.tenant.id(): string` has no `undefined`; use `where()` (empty clause = unnarrowed) for reads and `id()` for writes, and keep `tests/parity-memory.test.ts` "tenants" green.
- [ ] **Auth gate (#3152).** `mt-guard.ts` is a copy of `arra-federation/fed-guard.ts` (ARRA_API_KEY, ARRA_API_TOKEN). Delete it when the loader gives plugin routes the same gate; `tests/guard.test.ts` (14 routes refuse without a key) must stay green, then check on a live server with `ARRA_API_TOKEN` set that `/api/memory/stats` answers 401 with no header.
- [ ] **Database handle.** `mt-db.ts` is the one place that opens `oracle.db`; with `host.db` delete it and pass the host through `createMemoryHandlers({ database })`.
- [ ] **Handler timeout.** The loader stops a handler at 5,000 ms. Slow routes (measured on the live 524 k-document database, read-only): `consolidation/pending` 0.4 s at the default limit, 0.6 s at 250, **2.0 s at `limit=1000`**, which is what approve and reject scan when the id contains `->`; `fanout` and `search` wait for one embedding call per collection. When `timeoutMs` per route lands (#3133, `unified-manifest.ts` in `wt-host`), put in `plugin.json`: `fanout` 30000, `search` 15000, the four consolidation list/approve/reject entries 15000. Everything else stays at the default.
- [ ] **Health.** `src/extensions/memory-consolidation/extension.ts:9` answers `health.collect` with `memory.consolidationWorker`. A plugin has no such hook: ask #3133 for `host.health.contribute(section, fn)` or have the server read a status handler from the plugin. `memory.fanoutReranking` (`health.ts:183`) stays in core (see step 3).
- [ ] **Lifecycle.** The issue sketch says `lifecycle: { start: true, stop: true }`: those two booleans are validated and then read by nothing (`rg "lifecycle\??\.(start|stop)" src` finds only the validators, `unified-manifest.ts:215-216`, `server/plugin/unified-types.ts:104-108`). Start the sleep worker in the `init` handler and stop it in `destroy`.
- [ ] **Catalog switch (a latent bug, fix in the same PR or before).** `src/catalog/builtin.ts:66-68` has no `extensions` field for `memory-tiers`, so switching the plugin off hides the pages and leaves `/api/memory/*` and the sleep worker running (compare `forum` at `:83`, `canvas` at `:63`). Fix: `extensions: ['memory', 'memory-consolidation']` on that entry, and a test next to `tests/server/extension-routes.test.ts` (the forum case at line 30 is the model): with `ORACLE_DISABLE_EXTENSION=memory`, `GET /api/memory/stats` answers 404 and `GET /api/health` stays 200. This is a core behaviour change on its own: do it as its own commit. After the move the field is moot (the plugin is the owner and its switch is the plugin switch).
- [ ] **Plugin routes in the docs.** Plugin routes are not in `app.routes`, so they are absent from `/api/docs/json`. `src/openapi/memory.ts` (174 lines, called from `src/openapi/index.ts:99`) loses its routes. Either keep the file as static shapes in core, or have the plugin ship them (#3133 has no member for this). Decide before removing.

## 1. The sleep and LLM consolidation workers (not in phase A)

Phase A ported the 14 routes, the store, the scoring and the review (which needs only the dry-run half of the worker: `mt-plan.ts`, `mt-queue.ts`, `mt-tokenize.ts`). The background workers are not ported: they need `host.vector`, an LLM client (`routes/ask/synthesis.ts` `envAskClient`) and a job loop, none of which a plugin has yet.

- [ ] Port `src/workers/sleep-consolidation.ts` (236), `sleep-consolidation-llm.ts` (222), `consolidation-llm.ts` (236), `fact-curation.ts` (201), and the live half of `consolidation.ts` (the `runSupersede` loop, `createConsolidationWorker`). They import `confidence.ts` and `store.ts` (the plugin has both as `mt-confidence.ts`, `mt-store.ts`), `@/vector/factory.ts` (host.vector), `@/routes/ask/synthesis.ts` (needs a host `ask`/LLM member: **ask #3133**), `@/extensions/job.ts` `intervalJob` (replace with `setInterval` in `init`, `clearInterval` in `destroy`).
- [ ] The suggestion queue (`mt-queue.ts`) is a process-local `Map`: a plugin reload (`src/plugins/runtime-reload.ts`) drops it, and today the queue is written by the core worker and read by the route in one process. The routes and the worker must move in the SAME release or the list silently loses the LLM suggestions: do not ship the routes without the worker. Either accept the loss on reload (it is a cache of a 5-minute sweep) or keep it in `host.settings`.
- [ ] Port `tests/workers/{consolidation-llm,consolidation-worker,fact-curation,sleep-consolidation}.test.ts` (4 of the 5 files, 560 of 795 lines) with them.

## 2. `src/workers/memory-consolidation.ts` (233 lines): retire it (decision for Nat)

Evidence that it is dead, not "to move":
- Imported by nothing but `tests/workers/memory-consolidation.test.ts:12` (`rg "workers/memory-consolidation|runMemoryConsolidationWorker" src tests scripts docs cli frontend/src`: the file itself, its test, `docs/architecture/memory-layer.md:119`).
- Its own header (`:4-19`) says "NOT WIRED" and "the memory tier is manual by decision (Nat, 2026-07-25)"; the table it works on has 0 rows on the live database.
- Last real change: 2026-07-27 (#2914, #2920 tokenizer); written 2026-06-17 (#2409).

Recommendation: delete it and its test and add a `docs/RETIRED.md` row (`git show <sha>:src/workers/memory-consolidation.ts`, "NOT WIRED by decision 2026-07-25, 0 rows, no caller", succeeded by "nothing: memories are manual, the document consolidation worker covers duplicates"); delete the "Memory-table worker" row in `docs/architecture/memory-layer.md:119`; drop its mention from `src/workers/tokenize.ts:7`. Not moved to the plugin: it would carry a dead drizzle path into a plugin that has no drizzle. Do it as a separate PR from the extraction; it is also safe to do first.

## 3. The small interface core keeps (`confidence`)

Two core files import from the memory cluster and neither is memory's feature:

- `src/routes/vector/entity-boost.ts:6-7` imports `memoryConfidence` and `MemoryRecord`; `confidenceForHit` (`:133-145`) builds a fake `MemoryRecord` for a document hit. Used by `GET /api/vector/search` (`routes/vector/search.ts:12`).
- `src/routes/health/health.ts:9,183` imports `memoryConfidenceRerankConfig` for `memory.fanoutReranking` (an env reader, no database).

Phase A moved nothing they need. Phase B, one commit in core before the removal:
- [ ] `git mv src/routes/memory/confidence.ts src/search/memory-confidence.ts` and `rerank-config.ts` to `src/search/memory-rerank-config.ts`.
- [ ] In the moved `memory-confidence.ts` replace `import type { MemoryRecord } from './store.ts'` with `export type ConfidenceInput = { source?: string; tags?: string[]; title?: string; createdAt: string; updatedAt: string; usageCount?: number; lastAccessedAt?: string }` and take that in `memoryConfidence(memory: ConfidenceInput, ...)` (it reads only those fields: `confidence.ts:44-61`). `MemoryRecord` is a structural superset, so the plugin's call sites compile unchanged.
- [ ] `entity-boost.ts:6-7` and `health.ts:9`: import from the new files; drop the `MemoryRecord` cast at `entity-boost.ts:133` (build a `ConfidenceInput`).
- [ ] The plugin keeps its own `mt-confidence.ts` and `mt-rerank.ts` (the routes rank with them). Two copies of a 234-line scoring function drift: add `tests/confidence-parity.test.ts` here that runs both on a table of 40 inputs (skip without core), or have core export them through `host.search` and delete the copies. Pick one before merging; the parity test is the cheap one.
- [ ] `health.ts:183` keeps `memory.fanoutReranking` (it is config, true with the plugin off too). `tests/http/health/extensions.test.ts:25` expects `['fanoutReranking','consolidationWorker']` and `tests/http/health/status.test.ts:46-55` the worker block: with the worker gone from core, change both to expect `fanoutReranking` only, and add the worker block to the plugin's health test.
- [ ] `src/routes/search/asof.ts:6-8` names the three memory paths as as-of capable. They are strings of other endpoints' answers (`ask`, `vector/search`, `search`, `list`): keep them. `tests/http/ask/contract.test.ts:127` asserts `asOfSupportedEndpoints` contains `/api/memory/search`: unchanged.

## 4. Core removals (one PR in arra, after steps 0 to 3)

| what | where |
|---|---|
| routes folder | `src/routes/memory/` (32 files, 2,020 lines, incl. `routes.gen.ts`); `bun scripts/gen-routes.ts` for the table |
| extensions | `src/extensions/memory/` (`extension.ts`, `routes.ts`, 8 lines), `src/extensions/memory-consolidation/extension.ts` (10); `src/extensions/routes.ts:17` (import) and `:41` (`'memory': memoryRoutes`); `src/extensions/index.ts:8` (import), `:26` (import), `:32` and `:35` (names in `BUILTIN_EXTENSIONS`) |
| workers | `consolidation.ts` 233, `consolidation-llm.ts` 236, `consolidation-queue.ts` 41, `consolidation-docs.ts` 43, `sleep-consolidation.ts` 236, `sleep-consolidation-llm.ts` 222, `fact-curation.ts` 201, `tokenize.ts` 59 (only the workers import it); `memory-consolidation.ts` per step 2 |
| openapi | `src/openapi/memory.ts` (174), `src/openapi/index.ts:3,99`; tag `memory` at `:22` (see step 0) |
| catalog | `src/catalog/builtin.ts:66-68` keeps the entry only until the plugin's own menu exists; `src/menu/frontend.ts:12-13` (static rows `/memory`, `/memory/consolidation`) go with the pages |
| pages (second PR, after #3134) | `frontend/src/pages/memory/` (15 files, 1,141 lines + `__tests__/` 6 files, 350), `frontend/src/api/memory.ts` (110), rows `frontend/src/plugins/pages.tsx:37-38`; `frontend/src/pages/Memory.tsx` (82) is the map shell, a different feature: stays |
| columns | `src/db/schema.ts:78` (`oracleMemories`) and `drizzle-schema.ts:13`: keep until the plugin owns the table for a release (`plugin_tables` says so); migrations 0021/0026/0033/0034/0036/0037 stay (core's journal never loses a file) |
| docs | `docs/architecture/memory-layer.md`, `memory-pipeline.md`, `docs/API.md`: add "(plugin `memory-tiers`)"; `docs/RETIRED.md` rows (step 6) |
| comments only | `src/routes/health/stats-cache.ts:10`, `src/util/yielding-timeout.ts:18` name `/api/memory/consolidation/suggestions` as a past slow route: leave |

Stays in core: `oracle_entity_links` and `search/entity-ranking.ts`, `oracle_documents`, `oracle_fts*`, `supersede_log`, `runSupersede`, `audit_log`, `routes/search/asof.ts`, the `bge-m3` collection and the vector factory.

## 5. Tests to move or change in arra

Move to this repo (27 files, 3,376 lines) and run them here with `bun test --isolate`:
- [ ] `tests/http/memory/` (17 files, 1,975 lines): they call `createRoutes` and the stores; port to the handlers (`createMemoryHandlers({ store, vectorIndex, database })`) and keep their assertions. `tests/parity-*.test.ts` here already prove the same inputs give the same bytes, so a port may be assertion-for-assertion; record the 14 core answers into `tests/fixtures/` BEFORE core drops the routes, because parity needs core to compare with.
- [ ] `tests/integration/memory/` (2, 261), `tests/eval/memory-golden.test.ts` (195), `tests/db/memory-valid-time.test.ts` (66), `tests/http/tenant/memory-isolation.test.ts` (84).
- [ ] `tests/workers/` four files (step 1); `memory-consolidation.test.ts` is deleted with the worker (step 2).

Change in core (shared with other clusters):
- [ ] `tests/eval/phase1-entity-golden-baseline.test.ts:57-58`: builds `memoryFanoutRoute` as the golden baseline of entity ranking; rebuild it from `fuseRankedResults` copied into the test, or drop the fanout leg.
- [ ] `tests/http/errors/route-cluster-error-paths.test.ts:20` (import) and `:77` (the `memory` row, 400 `Missing query parameter: q`): remove; `tests/parity-search.test.ts` asserts the same status and text.
- [ ] `tests/build/route-clusters-mounted.test.ts:59`: `'memory'` is in `REQUIRED_SEGMENTS`; plugin routes are not in `app.routes`, so drop it (the comment above the list says removal is a deliberate act: say so in the commit).
- [ ] `tests/http/ask/contract.test.ts:127`, `tests/http/search/bitemporal-read.test.ts:112`, `tests/http/vector/search-asof.test.ts:69`: they list the memory paths as strings; unchanged.
- [ ] `tests/server/extension-routes.test.ts`: the catalog fix of step 0 adds a case; the `every route extension, switched off alone` test (line 40) loses `memory` and `memory-consolidation`.
- [ ] Gate: `bunx tsc --noEmit`, `bun test --isolate` per folder (`tests/http/vector/`, `tests/http/health/`, `tests/build/`, `tests/server/`, `tests/plugins/`, `tests/workers/`); exit 133 is bun crashing (CLAUDE.md), re-run the folder.

## 6. docs/RETIRED.md rows (same PR as the removal)

| when | what | stopped | record (restore with) | succeeded by | why |
|---|---|---|---|---|---|
| (date) | built-in memory cluster: `src/routes/memory/`, `src/extensions/memory/`, `src/extensions/memory-consolidation/`, `src/workers/{consolidation,consolidation-llm,consolidation-queue,consolidation-docs,sleep-consolidation,sleep-consolidation-llm,fact-curation,tokenize}.ts`, `src/openapi/memory.ts` | `ORACLE_DISABLE_EXTENSION=memory` / `memory-consolidation` no longer exist; `/api/memory/*` is served by the plugin | `git show <sha>:src/routes/memory/store.ts` (and the rest); `oracle_memories` rows are not moved: the plugin adopts the table in place | plugin `memory-tiers` (`Soul-Brews-Studio/arra-memory-tiers`) | the memory store leaves core in the plugin split (#3128); `confidence.ts` and `rerank-config.ts` stay in core under `src/search/` for vector search and health |
| (date) | `src/workers/memory-consolidation.ts` and `tests/workers/memory-consolidation.test.ts` | no production caller since it was written; "NOT WIRED by decision", Nat 2026-07-25; 0 rows in `oracle_memories` | `git show <sha>:src/workers/memory-consolidation.ts` | nothing (memories are manual) | dead code with a working-looking name (the defect class of #2822); if Nat decides to keep it, move it to the plugin instead and delete this row |

## 7. Verify on a live server (not on :47790, never against the live database without a backup)

- [ ] Baseline first, while core still has the routes: for each of the 14 routes record status, headers and JSON body against a seeded temp database (the parity tests already do this against two copies; record real answers into `tests/fixtures/`).
- [ ] Install from the index on a clean `~/.arra/plugins`: `GET /api/plugins` lists `memory-tiers` ok, `plugin_tables` shows `oracle_memories` owned by it, the row count is unchanged.
- [ ] Diff the 14 answers: JSON byte for byte except the one known 422 `details.message` text and `correlationId`.
- [ ] `GET /api/vector/search` and `/api/health` unchanged with the plugin on and with it off (health loses only `memory.consolidationWorker`).
- [ ] Plugin off: `/api/memory/*` answers 404 and the Tiers row is gone from the menu.
- [ ] `ARRA_API_TOKEN` set: all 14 answer 401 without the token.
- [ ] A tenant header on save, recall and stats stays inside that tenant.
- [ ] `oracle_memories` vectors written to `bge-m3` by `VectorMemoryIndex` stay behind when the plugin is removed (type `memory`, id `memory:<id>`); the table is empty here, unverified on other machines: `SELECT count(*) FROM oracle_memories` on each box before it updates.
