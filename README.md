# arra-memory-tiers

The memory store of arra as a plugin: save a memory, recall it by keyword or by meaning, watch it move between the `core`, `warm` and `cold` tiers by heat, close out a session into one, read the morning tape, and review the consolidation suggestions. Fourteen routes under `/api/memory/`, the same ones arra answers today.

## Install

```
maw plugin install Soul-Brews-Studio/arra-memory-tiers
arra plugin install Soul-Brews-Studio/arra-memory-tiers
```

Update: `maw plugin update memory-tiers`

Needs Bun. **Phase A: do not install it yet.** arra still ships these routes itself, and an installed plugin answers the same paths ahead of them; without the host API (#3133) its search and fanout cannot reach the vector store. See Notes and `PHASE-B.md`.

## Quick start

Nothing to configure: the plugin opens arra's own database (`ORACLE_DB_PATH`, else `$ORACLE_DATA_DIR/oracle.db`, else `~/.arra-oracle-v2/oracle.db`) and adopts the table `oracle_memories` in place; rows stay.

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

## Configuration

| env | default | what |
|---|---|---|
| `ORACLE_DB_PATH`, `ORACLE_DATA_DIR` | `~/.arra-oracle-v2/oracle.db` | the database |
| `ORACLE_MEMORY_FANOUT_CONFIDENCE_WEIGHT` (legacy `ARRA_MEMORY_FANOUT_CONFIDENCE_WEIGHT`) | 0.25 | share of confidence in the fanout ranking, 0 to 1 |
| `ORACLE_MEMORY_USAGE_CONFIDENCE_WEIGHT` | 0.1 | weight of usage in the confidence score, 0 to 0.1 |
| `MEMORY_TTL_AUTOSUPERSEDE` | off | `1` or `true`: a memory past its `validTo` is marked superseded on the next read |
| `ORACLE_RETRIEVE_DEPTH` | 100 | candidate pool of the semantic search (1 to 500) |
| `ARRA_API_KEY`, `ARRA_API_TOKEN` | none | when set, every route answers 401 without the key or token (arra's own rule, repeated here) |
| `ORACLE_TENANT_API_KEYS`, `ORACLE_TENANT_TOKENS` | none | the tenant rules arra applies to every route; the plugin applies the same ones |

## Notes

- **The table.** `oracle_memories` (17 columns, 8 indexes) is adopted from core by `migrations/0000_adopt.sql`, written `IF NOT EXISTS`: a database that has it keeps every row. `oracle_entity_links` (6 M rows) is search's table and is never touched; fanout only reads it through a host port.
- **Parity with core** is tested, not claimed: `tests/parity-*.test.ts` send the same requests to arra's own routes and to this plugin on copies of one seeded database and compare status and body byte for byte (recall, save, closeout, tiers, stats, morning tape, search, fanout, the review; tenants; the audit rows; the supersede). They need an arra checkout (`ARRA_CORE_DIR`, default a sibling `arra-oracle-v3`) and skip without one.
- **One known difference.** A body arra's schema refuses answers 422 on both sides with the same `error` and `code`; `details.message` is a short sentence here and Elysia's JSON dump there.
- **Ports, phase A.** What a plugin cannot import is a port in `mt-host.ts`: the vector store, the entity signals, `supersede`, the usage bump. The default host has none, so `search` and `fanout` answer 503 naming the port, `save` reports `vector: { indexed: false, error }` (as core does when the store is down), and `approve` answers 503 and changes nothing. The tests plug in core's real code.
- **Slow routes.** The loader stops a handler at 5,000 ms. Measured on a real 524 k-document database, `consolidation/pending` takes 0.4 s at the default limit and 2 s at `limit=1000` (what approve and reject scan for an id with `->`); `fanout` and `search` wait for the embedder. Give these `timeoutMs` once the loader has it (#3133): see `PHASE-B.md`.
- **Not here yet.** The sleep and LLM consolidation workers, the pages (`/memory`, `/memory/consolidation`) and the `Tiers` menu row stay in arra for phase A.

## Development

```
git clone https://github.com/Soul-Brews-Studio/arra-memory-tiers && cd arra-memory-tiers
just test       # bun test --isolate tests/  (temp databases only; the real oracle.db is never opened)
just check      # parse every server file, validate plugin.json and the journal
just install    # copy this checkout to ~/.arra/plugins/memory-tiers
```

Parity and loader tests need an arra checkout: `ARRA_CORE_DIR=/path/to/arra-oracle-v3 just test`. Files stay at 250 lines or fewer. Server side: `index.ts`; handlers `mt-handlers.ts`, `mt-review.ts`; store `mt-store.ts`; scoring `mt-confidence.ts`, `mt-rank.ts`, `mt-salience.ts`, `mt-rerank.ts`; search `mt-fanout.ts`, `mt-vector.ts`, `mt-search.ts`; review `mt-consolidation.ts`, `mt-plan.ts`, `mt-queue.ts`; ports `mt-host.ts`; guard and tenant `mt-guard.ts`, `mt-tenant.ts`.
