// The routes of /api/memory/*, as loader handlers (core: src/routes/memory/*.ts, one file per route there). Every handler
// answers a Response so the status and the bytes are the ones core's server produces. What core's hooks did before a route ran
// is the host's now: the tenant headers (400) and the API key / token (401) are answered before a plugin handler is called
// (core's tenant fetch wrapper and src/plugins/route-guard.ts), and `ctx.host.tenant` tells the tenant of the request.
import type { PluginHost } from './plugin-sdk.d.ts';
import { MEMORY_CONFIDENCE_STRATEGY } from './mt-confidence.ts';
import { formatCloseoutMemory } from './mt-closeout.ts';
import { dbOf, type Db } from './mt-db.ts';
import { runFanout, type FanoutDeps } from './mt-fanout.ts';
import { invalidAsOfMessage, entityScoreFromHit, mergeHits, msAsOf } from './mt-hits.ts';
import { PortMissingError, withHost } from './mt-host.ts';
import { buildMorningTape } from './mt-morning.ts';
import { checkCloseoutBody, checkQuery, checkSaveBody, parseMemoryLimit } from './mt-model.ts';
import { rankMemories } from './mt-rank.ts';
import { invalid, standard, structured } from './mt-respond.ts';
import { asOfResponse, candidatePoolSize } from './mt-search.ts';
import { memoryStats } from './mt-stats.ts';
import { MemoryStore } from './mt-store.ts';
import { VectorMemoryIndex, type MemoryVectorIndex } from './mt-vector.ts';

export type Ctx = { request?: Request; query?: Record<string, unknown>; params?: Record<string, string>; body?: unknown; host?: PluginHost };
export type Deps = { store?: MemoryStore; vectorIndex?: MemoryVectorIndex; database?: () => Db; fanout?: FanoutDeps };
type Q = Record<string, string | undefined>;
type Run = (tenant: string | undefined, request: Request) => Response | Promise<Response>;

/** The tenant of the request (none = reads are not narrowed), then `run` with this request's ports; a thrown error answers like core's error middleware (503 for a missing port). */
export async function guarded(ctx: Ctx, run: Run): Promise<Response> {
  const request = ctx.request ?? new Request('http://local/');
  const tenant = ctx.host?.tenant?.current();
  return withHost(ctx.host, async () => {
    try { return await run(tenant, request); } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return structured(error instanceof PortMissingError ? 503 : 500, message, request);
    }
  });
}

/** The database of one request, opened once per request: a test's own, else `ctx.host.db`. */
export const requestDb = (ctx: Ctx, own?: () => Db): (() => Db) => { let db: Db | undefined; return () => (db ??= own ? own() : dbOf(ctx.host)); };

const failure = (error: unknown, fallback: string, status = 400): Response =>
  standard({ success: false, error: error instanceof Error ? error.message : fallback }, status);

export function createMemoryHandlers(deps: Deps = {}) {
  const vectorIndex = deps.vectorIndex ?? new VectorMemoryIndex();
  /** The store of this request's tenant, over this request's database. */
  const storeFor = (ctx: Ctx, tenant: string | undefined): MemoryStore =>
    (deps.store ?? new MemoryStore(requestDb(ctx, deps.database))).forTenant(tenant);
  const q = (ctx: Ctx): Q => (ctx.query ?? {}) as Q;
  const read = (keys: string[], ctx: Ctx, next: Run): Promise<Response> =>
    guarded(ctx, (tenant, request) => { const bad = checkQuery(ctx.query, keys); return bad ? invalid(bad, request) : next(tenant, request); });

  return {
    save: (ctx: Ctx) => guarded(ctx, async (tenant, request) => {
      const body = checkSaveBody(ctx.body);
      if (!body.ok) return invalid(body.message, request);
      try {
        const memory = storeFor(ctx, tenant).save(body.value);
        return standard({ success: true, memory, vector: await vectorIndex.index(memory) });
      } catch (error) { return failure(error, 'failed to save memory'); }
    }),

    closeout: (ctx: Ctx) => guarded(ctx, async (tenant, request) => {
      const body = checkCloseoutBody(ctx.body);
      if (!body.ok) return invalid(body.message, request);
      try {
        const memory = storeFor(ctx, tenant).save(formatCloseoutMemory(body.value));
        return standard({ success: true, memory, vector: await vectorIndex.index(memory) });
      } catch (error) { return failure(error, 'failed to close out memory'); }
    }),

    recall: (ctx: Ctx) => read(['q', 'limit', 'includeCold', 'asOf'], ctx, (tenant) => {
      const query = q(ctx);
      const includeCold = query.includeCold === undefined ? undefined : query.includeCold === 'true' || query.includeCold === '1';
      try {
        const candidates = storeFor(ctx, tenant).recall(query.q ?? '', parseMemoryLimit(query.limit), { asOf: query.asOf, includeCold });
        const items = rankMemories(candidates, { mode: 'keyword', asOf: query.asOf });
        return standard({ query: query.q ?? '', ...asOfResponse(msAsOf(query.asOf)), total: items.length, confidence: MEMORY_CONFIDENCE_STRATEGY, items });
      } catch (error) { return failure(error, invalidAsOfMessage(error)); }
    }),

    search: (ctx: Ctx) => read(['q', 'limit', 'asOf'], ctx, async (tenant) => {
      const query = q(ctx);
      if (!query.q?.trim()) return standard({ success: false, error: 'Missing query parameter: q', results: [] }, 400);
      const limit = parseMemoryLimit(query.limit);
      try {
        msAsOf(query.asOf);
        const candidateLimit = candidatePoolSize(limit);
        const hits = await vectorIndex.search(query.q, candidateLimit, tenant);
        const records = storeFor(ctx, tenant).getByIds(hits.map((hit) => hit.memoryId), { asOf: query.asOf });
        const merged = mergeHits(hits, records, tenant);
        const scores = new Map(hits.map((hit) => [hit.memoryId, hit.score]));
        const entityScores = new Map(hits.map((hit) => [hit.memoryId, entityScoreFromHit(hit)]));
        const results = rankMemories(merged, {
          mode: 'semantic', asOf: query.asOf, score: (memory) => scores.get(memory.id), entityScore: (memory) => entityScores.get(memory.id),
        }).slice(0, limit);
        return standard({
          success: true, query: query.q, ...asOfResponse(msAsOf(query.asOf)), total: results.length, confidence: MEMORY_CONFIDENCE_STRATEGY,
          ranking: { strategy: 'valid_time_confidence_heat_entity_match', candidatePool: candidateLimit }, results,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'memory vector search failed';
        return standard({ success: false, error: message, results: [] }, message.includes('valid-time') ? 400 : 503);
      }
    }),

    fanout: (ctx: Ctx) => read(['q', 'limit', 'asOf'], ctx, async (tenant) => {
      const answer = await runFanout(requestDb(ctx, deps.database)(), q(ctx), tenant, deps.fanout);
      return standard(answer.body, answer.status);
    }),

    stats: (ctx: Ctx) => guarded(ctx, (tenant) => standard(memoryStats(requestDb(ctx, deps.database)(), tenant))),

    tiers: (ctx: Ctx) => read(['limit'], ctx, (tenant) => standard({
      strategy: 'heat-based-tiered-salience', tiers: ['core', 'warm', 'cold'],
      eviction: 'cold memories are preserved and excluded from ambient recall unless requested',
      ...storeFor(ctx, tenant).tierSummary(parseMemoryLimit(q(ctx).limit, 5, 25)),
    })),

    morningTape: (ctx: Ctx) => read(['limit', 'format'], ctx, (tenant) => {
      const query = q(ctx);
      const tape = buildMorningTape(storeFor(ctx, tenant).recall('', parseMemoryLimit(query.limit, 8, 25)));
      if (query.format === 'markdown' || query.format === 'md') return new Response(tape.markdown, { headers: { 'content-type': 'text/markdown; charset=utf-8' } });
      return standard(tape);
    }),
  };
}
