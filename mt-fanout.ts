// GET /api/memory/fanout: the same query to every embedding collection, fused by reciprocal rank, re-ranked by the confidence of
// the memory and by entity links (core: routes/memory/fanout.ts). The vector stores and the entity signals come from host ports.
import type { Database } from 'bun:sqlite';
import { memoryConfidence, type MemoryConfidence } from './mt-confidence.ts';
import { toFanoutSearchResults, type FanoutSearchResult, type SearchResult } from './mt-fanout-results.ts';
import { getHost, portMissing, type EntitySignal, type MemoryHost } from './mt-host.ts';
import { parseMemoryLimit } from './mt-model.ts';
import { clampMemoryConfidenceWeight, memoryConfidenceRerankConfig, memoryFanoutConfidenceWeight } from './mt-rerank.ts';
import { asOfResponse, attachSupersedeStatus, filterCandidates, parseAsOf, supersedeWarnings } from './mt-search.ts';
import { estimateFanoutCost } from './mt-cost.ts';
import type { MemoryRecord } from './mt-types.ts';

export type RankedResult = SearchResult & {
  fusedScore: number; rankingScore: number; confidenceWeight: number; confidence: MemoryConfidence; entitySignal?: EntitySignal;
  matches: Array<{ collection: string; rank: number; score: number }>;
};
export type FanoutDeps = { confidenceWeight?: number; reinforce?: (ids: string[]) => void | Promise<void>; now?: () => Date };
type Answer = { status: number; body: Record<string, unknown> };

const RRF_K = 60;
const sanitize = (q: string): string => q.replace(/<[^>]*>/g, '').replace(/[\x00-\x1f]/g, '').trim();
const round6 = (value: number): number => +value.toFixed(6);

function confidenceFor(result: FanoutSearchResult, now: Date, usageWeight?: number): MemoryConfidence {
  const timestamp = result.updatedAt ?? result.createdAt ?? new Date(0).toISOString();
  const memory: MemoryRecord = {
    id: result.id, content: result.content, title: result.title, tags: result.tags?.length ? result.tags : result.concepts,
    source: result.memorySource, createdAt: result.createdAt ?? timestamp, updatedAt: result.updatedAt ?? timestamp,
    usageCount: result.usageCount, lastAccessedAt: result.lastAccessedAt,
  };
  return memoryConfidence(memory, { mode: 'semantic', semanticScore: result.score ?? 0, now, usageWeight });
}

export function fanoutEntitySignalConfig(confidenceWeight: number) {
  const weight = round6(Math.min(0.06, confidenceWeight / 4));
  return { enabled: weight > 0, source: 'oracle_entity_links' as const, weight, graph: false };
}

export function fuseRankedResults(
  byCollection: Record<string, SearchResult[]>,
  limit: number,
  options: { confidenceWeight?: number; usageWeight?: number; now?: Date; entitySignals?: Map<string, EntitySignal> } = {},
): RankedResult[] {
  const fused = new Map<string, RankedResult>();
  const weight = options.confidenceWeight === undefined ? memoryFanoutConfidenceWeight() : clampMemoryConfidenceWeight(options.confidenceWeight);
  const entityConfig = fanoutEntitySignalConfig(weight);
  const confidencePart = weight - entityConfig.weight;
  const now = options.now ?? new Date();
  for (const [collection, results] of Object.entries(byCollection)) {
    results.forEach((result, index) => {
      const candidate = result as FanoutSearchResult;
      const rank = index + 1;
      const contribution = 1 / (RRF_K + rank);
      const score = result.score ?? 0;
      const confidence = confidenceFor(candidate, now, options.usageWeight);
      const existing = fused.get(result.id);
      if (!existing) {
        fused.set(result.id, {
          ...result, confidence, entitySignal: options.entitySignals?.get(result.id), fusedScore: contribution, rankingScore: 0,
          confidenceWeight: weight, matches: [{ collection, rank, score }],
        });
        return;
      }
      if (score > (existing.score ?? 0) || confidence.score > existing.confidence.score) Object.assign(existing, result, { confidence });
      existing.entitySignal ??= options.entitySignals?.get(result.id);
      existing.fusedScore += contribution;
      existing.matches.push({ collection, rank, score });
      existing.source = 'hybrid';
    });
  }
  const maxFusedScore = Math.max(0, ...[...fused.values()].map((item) => item.fusedScore));
  return [...fused.values()]
    .map((item) => {
      const rrf = maxFusedScore ? item.fusedScore / maxFusedScore : 0;
      const { entitySignal, ...result } = item;
      const entity = entitySignal?.score ?? 0;
      return {
        ...result,
        ...(entity ? { entity_score: round6(entity), entity_matches: entitySignal?.matches ?? [] } : {}),
        fusedScore: round6(item.fusedScore),
        rankingScore: round6((rrf * (1 - weight)) + (item.confidence.score * confidencePart) + (entity * entityConfig.weight)),
      };
    })
    .sort((a, b) => b.rankingScore - a.rankingScore || b.fusedScore - a.fusedScore || (b.score ?? 0) - (a.score ?? 0))
    .slice(0, limit);
}

/** The fanout answer as { status, body } (the handler wraps it the way core's server does). */
export async function runFanout(
  db: Database, query: { q?: string; limit?: string; asOf?: string }, tenant: string | undefined, deps: FanoutDeps = {}, host: MemoryHost = getHost(),
): Promise<Answer> {
  if (!query.q) return { status: 400, body: { error: 'Missing query parameter: q' } };
  const q = sanitize(query.q);
  if (!q) return { status: 400, body: { error: 'Invalid query: empty after sanitization' } };
  if (!host.vector) return { status: 503, body: { error: portMissing('host.vector').message } };
  const models = host.vector.models();
  const collections = Object.keys(models);
  const limit = parseMemoryLimit(query.limit);
  const asOf = parseAsOf(query.asOf);
  if (!asOf.ok) return { status: 400, body: { error: asOf.error } };
  const errors: Record<string, string> = {};
  const byCollection: Record<string, SearchResult[]> = {};
  const where = tenant ? { tenant_id: tenant } : undefined;
  const rerankConfig = memoryConfidenceRerankConfig();
  const configuredConfidenceWeight = deps.confidenceWeight === undefined ? rerankConfig.confidenceWeight : clampMemoryConfidenceWeight(deps.confidenceWeight);
  const entitySignalConfig = fanoutEntitySignalConfig(configuredConfidenceWeight);

  const settled = await Promise.allSettled(collections.map(async (key) => {
    const store = await host.vector!.connect(key, models);
    return { key, result: await store.query(q, limit, where) };
  }));
  settled.forEach((item, index) => {
    const key = collections[index];
    if (item.status === 'rejected') { errors[key] = item.reason instanceof Error ? item.reason.message : String(item.reason); return; }
    byCollection[key] = filterCandidates(db, toFanoutSearchResults(key, item.value.result), asOf.value, tenant);
  });
  const candidateIds = Object.values(byCollection).flatMap((results) => results.map((result) => result.id));
  const entitySignals = entitySignalConfig.enabled && host.entitySignals ? host.entitySignals(candidateIds, q, tenant) : undefined;
  const results = fuseRankedResults(byCollection, limit, { confidenceWeight: configuredConfidenceWeight, entitySignals, now: deps.now?.() });
  attachSupersedeStatus(db, results as unknown as Array<Record<string, unknown>>, tenant);
  const warnings = supersedeWarnings(results as unknown as Array<Record<string, unknown>>);
  scheduleReinforcement(results, deps.reinforce ?? host.reinforce);

  return { status: 200, body: {
    query: q, strategy: 'reciprocal_rank_fusion', collections, totalCollections: collections.length,
    ranking: {
      strategy: rerankConfig.strategy, rrfK: RRF_K, confidenceWeight: configuredConfidenceWeight,
      confidenceRerankingEnabled: configuredConfidenceWeight > 0,
      confidenceWeightSource: deps.confidenceWeight === undefined ? rerankConfig.source : 'injected',
      confidenceSource: rerankConfig.confidenceSource, entitySignal: entitySignalConfig,
    },
    results,
    ...(warnings.length ? { warnings } : {}),
    ...asOfResponse(asOf.value),
    errors,
    cost: estimateFanoutCost(q, collections),
  } };
}

/** core: reinforcement.ts. Usage is bumped after the answer went out, once per distinct id, and a failure is only logged. */
function scheduleReinforcement(results: Array<{ id: string }>, reinforce: ((ids: string[]) => void | Promise<void>) | null | undefined): void {
  const ids = [...new Set(results.map((result) => result.id).filter(Boolean))];
  if (!ids.length || !reinforce) return;
  const fail = (error: unknown) => console.error('Failed to reinforce memory retrieval:', error);
  setTimeout(() => { try { void Promise.resolve(reinforce(ids)).catch(fail); } catch (error) { fail(error); } });
}
