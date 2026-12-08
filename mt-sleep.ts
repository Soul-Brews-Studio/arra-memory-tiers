// The sleep-time vector pass: scan the newest live documents, ask the vector store for each one's nearest neighbours, and queue a
// SUPERSEDE suggestion for every pair above the similarity threshold (mt-queue.ts, listed by the review routes). It never writes a
// document: a person approves, and approving goes through host.documents.supersede. Ported from arra core's src/workers/
// sleep-consolidation.ts (neighbours: store.queryById, host.vector SDK 0.2.3; the database: host.db, read only).
import type { Db } from './mt-db.ts';
import { queueConsolidationSuggestions, queuedConsolidationCount } from './mt-queue.ts';
import type { ConsolidationPlan } from './mt-plan.ts';
import { objectExists } from './mt-plan.ts';
import { runLlmPass, llmStatus, type LlmPassResult } from './mt-sleep-llm.ts';
import { tokenizeForConsolidation } from './mt-tokenize.ts';
import {
  SCAN_SQL, confidenceOf, flagsFrom, modelFromReason, neighbours, round, tokenOverlap, type Ask, type Candidate, type Env, type Flags, type Logger, type RawDoc, type SleepVector,
} from './mt-sleep-shared.ts';

export type SleepOptions = {
  env?: Env; config?: Record<string, unknown>; force?: boolean; limit?: number; now?: number;
  vector?: SleepVector; ask?: Ask; logger?: Logger;
};
export type SleepResult = {
  enabled: boolean; scanned: number; planned: number; suggestionsEmitted: number; queueSize: number; deleted: 0;
  plans: ConsolidationPlan[]; llm?: LlmPassResult;
};

const MAX_SCAN_LIMIT = 500;
const status = {
  running: false, lastScanned: 0, lastSuggestionsEmitted: 0, suggestionsEmitted: 0, queueSize: 0,
  lastRun: undefined as string | undefined, lastDurationMs: undefined as number | undefined, lastError: undefined as string | undefined,
};
export const setRunning = (running: boolean): void => { status.running = running; };

/** What GET /api/memory/worker answers (core's health block `memory.consolidationWorker`, as a route: there is no health hook for a plugin). */
export function sleepStatus(env: Env = process.env, config: Record<string, unknown> = {}) {
  const flags = flagsFrom(env, config);
  return {
    ...status, enabled: flags.enabled, vectorEnabled: flags.vector, intervalMs: flags.intervalMs, similarityThreshold: flags.similarityThreshold,
    llm: llmStatus(flags), queueSize: queuedConsolidationCount(),
    ...(flags.enabled ? {} : { disabledReason: 'set ORACLE_CONSOLIDATION_WORKER=1 or ORACLE_CONSOLIDATION_LLM=1 (or the plugin config worker / llm) to enable' }),
  };
}

export async function runSleepSweep(db: Db, input: SleepOptions = {}): Promise<SleepResult> {
  const started = Date.now();
  const flags = flagsFrom(input.env, input.config);
  if (!flags.enabled && !input.force) return finish(flags.enabled, started, [], 0);
  const now = input.now ?? started;
  try {
    const runVector = flags.vector || input.force;
    const docs = runVector ? loadDocs(db, Math.min(MAX_SCAN_LIMIT, Math.max(0, Math.floor(input.limit ?? 250))), now) : [];
    const plans = runVector ? await vectorPlans(docs, flags, input) : [];
    const queued = queueConsolidationSuggestions(plans.map((plan) => ({
      ...plan, queuedAt: now, source: 'sleep-time-vector' as const, model: modelFromReason(plan.reason), similarity: plan.cosine,
    })));
    const llm = await runLlmPass(db, { ...input, now, dedupThreshold: flags.similarityThreshold });
    if (llm.error) status.lastError = llm.error; // an LLM pass that cannot run shows in GET /api/memory/worker
    return finish(true, started, [...plans, ...llm.plans], Math.max(docs.length, llm.scanned), queued.emitted + llm.suggestionsEmitted, llm);
  } catch (error) {
    status.lastError = error instanceof Error ? error.message : String(error);
    input.logger?.error?.(status.lastError);
    return finish(true, started, [], 0);
  }
}

async function vectorPlans(docs: Candidate[], flags: Flags, input: SleepOptions): Promise<ConsolidationPlan[]> {
  if (!input.vector) throw new Error('host.vector is not available to the memory-tiers plugin: add it to "host.needs" in plugin.json');
  const keys = Object.keys(await input.vector.models());
  const byId = new Map(docs.map((doc) => [doc.id, doc]));
  const plans = new Map<string, ConsolidationPlan>();
  for (const key of keys) {
    const store = await input.vector.connect(key);
    for (const doc of docs) {
      const result = await neighbours(store, doc.id, 'sleep-consolidation', input.logger);
      result.ids.forEach((id, index) => {
        const other = byId.get(id);
        if (!other || other.id === doc.id || other.tenantId !== doc.tenantId || other.type !== doc.type) return;
        const similarity = similarityFromDistance(result.distances[index]);
        if (similarity < flags.similarityThreshold) return;
        const [oldDoc, newDoc] = chooseOld(doc, other);
        const pairKey = `${oldDoc.tenantId}:${oldDoc.id}->${newDoc.id}`;
        if (!plans.has(pairKey)) plans.set(pairKey, plan(oldDoc, newDoc, key, similarity));
      });
    }
  }
  return [...plans.values()];
}

function loadDocs(db: Db, limit: number, now: number): Candidate[] {
  if (limit <= 0) return [];
  const hasFts = objectExists(db, 'oracle_fts');
  const content = hasFts ? "coalesce(f.content, '')" : "''";
  const join = hasFts ? 'LEFT JOIN (SELECT c0 AS id, c1 AS content FROM oracle_fts_content) f ON f.id = d.id' : ''; // indexed lookup, as core's search/fts-lookup.ts
  const rows = db.query<RawDoc, [number]>(SCAN_SQL(content, join)).all(limit);
  return rows.map((row) => ({ ...row, confidence: confidenceOf(row, now), tokens: new Set(tokenizeForConsolidation(`${row.content}\n${row.concepts}\n${row.sourceFile}`)) }));
}

function plan(oldDoc: Candidate, newDoc: Candidate, model: string, similarity: number): ConsolidationPlan {
  return {
    oldId: oldDoc.id, newId: newDoc.id, tenantId: oldDoc.tenantId, cosine: round(similarity),
    ftsOverlap: tokenOverlap(oldDoc.tokens, newDoc.tokens), oldConfidence: oldDoc.confidence, newConfidence: newDoc.confidence,
    reason: `sleep-time vector duplicate (model=${model}, similarity=${round(similarity)})`,
  };
}

function chooseOld(left: Candidate, right: Candidate): [Candidate, Candidate] {
  if (left.confidence !== right.confidence) return left.confidence < right.confidence ? [left, right] : [right, left];
  if (left.updatedAt !== right.updatedAt) return left.updatedAt < right.updatedAt ? [left, right] : [right, left];
  return left.createdAt <= right.createdAt ? [left, right] : [right, left];
}

/** core: cosineDistanceToSimilarity: LanceDB cosine distance is 0..2, the similarity 0..1. */
function similarityFromDistance(value: unknown): number {
  const distance = Number(value);
  if (!Number.isFinite(distance) || distance < 0) return 0;
  return round(Math.max(0, Math.min(1, 1 - distance / 2)));
}

function finish(enabled: boolean, started: number, plans: ConsolidationPlan[], scanned: number, emitted = 0, llm?: LlmPassResult): SleepResult {
  status.lastRun = new Date(started).toISOString();
  status.lastDurationMs = Date.now() - started;
  status.lastScanned = scanned;
  status.lastSuggestionsEmitted = emitted;
  status.suggestionsEmitted += emitted;
  status.queueSize = queuedConsolidationCount();
  return { enabled, scanned, planned: plans.length, suggestionsEmitted: emitted, queueSize: status.queueSize, deleted: 0, plans, ...(llm ? { llm } : {}) };
}
