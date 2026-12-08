// The routes of /api/memory/*, as loader handlers (core: src/routes/memory/*.ts, one file per route there). Every handler
// answers a Response so the status and the bytes are the ones core's server produces. Order of refusals is core's too:
// the tenant headers first (400), then the API key / token (401), then the body (422), then the route.
import type { Database } from 'bun:sqlite';
import { refusal } from './mt-guard.ts';
import { MEMORY_CONFIDENCE_STRATEGY } from './mt-confidence.ts';
import { formatCloseoutMemory } from './mt-closeout.ts';
import { openDb } from './mt-db.ts';
import { runFanout, type FanoutDeps } from './mt-fanout.ts';
import { invalidAsOfMessage, entityScoreFromHit, mergeHits, msAsOf } from './mt-hits.ts';
import { PortMissingError } from './mt-host.ts';
import { buildMorningTape } from './mt-morning.ts';
import { checkCloseoutBody, checkQuery, checkSaveBody, parseMemoryLimit } from './mt-model.ts';
import { rankMemories } from './mt-rank.ts';
import { invalid, standard, structured, tenantRefusal } from './mt-respond.ts';
import { asOfResponse, candidatePoolSize } from './mt-search.ts';
import { memoryStats } from './mt-stats.ts';
import { MemoryStore } from './mt-store.ts';
import { tenantOf } from './mt-tenant.ts';
import { VectorMemoryIndex, type MemoryVectorIndex } from './mt-vector.ts';

export type Ctx = { request?: Request; query?: Record<string, unknown>; params?: Record<string, string>; body?: unknown };
export type Deps = { store?: MemoryStore; vectorIndex?: MemoryVectorIndex; database?: () => Database; fanout?: FanoutDeps };
type Q = Record<string, string | undefined>;
type Run = (tenant: string | undefined, request: Request) => Response | Promise<Response>;

/** Tenant, then the key check, then `run`; a thrown error answers like core's error middleware (503 for a missing host port). */
export async function guarded(ctx: Ctx, run: Run): Promise<Response> {
  const request = ctx.request ?? new Request('http://local/');
  let tenant: string | undefined;
  try { tenant = tenantOf(request.headers); } catch (error) { return tenantRefusal(error); }
  const refused = refusal(ctx.request);
  if (refused) return refused;
  try { return await run(tenant, request); } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return structured(error instanceof PortMissingError ? 503 : 500, message, request);
  }
}

const failure = (error: unknown, fallback: string, status = 400): Response =>
  standard({ success: false, error: error instanceof Error ? error.message : fallback }, status);

export function createMemoryHandlers(deps: Deps = {}) {
  const store = deps.store ?? new MemoryStore();
  const vectorIndex = deps.vectorIndex ?? new VectorMemoryIndex();
  const database = deps.database ?? openDb;
  const q = (ctx: Ctx): Q => (ctx.query ?? {}) as Q;
  const read = (keys: string[], ctx: Ctx, next: Run): Promise<Response> =>
    guarded(ctx, (tenant, request) => { const bad = checkQuery(ctx.query, keys); return bad ? invalid(bad, request) : next(tenant, request); });

  return {
    save: (ctx: Ctx) => guarded(ctx, async (tenant, request) => {
      const body = checkSaveBody(ctx.body);
      if (!body.ok) return invalid(body.message, request);
      try {
        const memory = store.forTenant(tenant).save(body.value);
        return standard({ success: true, memory, vector: await vectorIndex.index(memory) });
      } catch (error) { return failure(error, 'failed to save memory'); }
    }),

    closeout: (ctx: Ctx) => guarded(ctx, async (tenant, request) => {
      const body = checkCloseoutBody(ctx.body);
      if (!body.ok) return invalid(body.message, request);
      try {
        const memory = store.forTenant(tenant).save(formatCloseoutMemory(body.value));
        return standard({ success: true, memory, vector: await vectorIndex.index(memory) });
      } catch (error) { return failure(error, 'failed to close out memory'); }
    }),

    recall: (ctx: Ctx) => read(['q', 'limit', 'includeCold', 'asOf'], ctx, (tenant) => {
      const query = q(ctx);
      const includeCold = query.includeCold === undefined ? undefined : query.includeCold === 'true' || query.includeCold === '1';
      try {
        const candidates = store.forTenant(tenant).recall(query.q ?? '', parseMemoryLimit(query.limit), { asOf: query.asOf, includeCold });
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
        const records = store.forTenant(tenant).getByIds(hits.map((hit) => hit.memoryId), { asOf: query.asOf });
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
      const answer = await runFanout(database(), q(ctx), tenant, deps.fanout);
      return standard(answer.body, answer.status);
    }),

    stats: (ctx: Ctx) => guarded(ctx, (tenant) => standard(memoryStats(database(), tenant))),

    tiers: (ctx: Ctx) => read(['limit'], ctx, (tenant) => standard({
      strategy: 'heat-based-tiered-salience', tiers: ['core', 'warm', 'cold'],
      eviction: 'cold memories are preserved and excluded from ambient recall unless requested',
      ...store.forTenant(tenant).tierSummary(parseMemoryLimit(q(ctx).limit, 5, 25)),
    })),

    morningTape: (ctx: Ctx) => read(['limit', 'format'], ctx, (tenant) => {
      const query = q(ctx);
      const tape = buildMorningTape(store.forTenant(tenant).recall('', parseMemoryLimit(query.limit, 8, 25)));
      if (query.format === 'markdown' || query.format === 'md') return new Response(tape.markdown, { headers: { 'content-type': 'text/markdown; charset=utf-8' } });
      return standard(tape);
    }),
  };
}
