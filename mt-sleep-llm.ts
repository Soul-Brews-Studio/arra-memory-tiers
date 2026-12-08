// The sleep-time LLM pass: for each pair of documents that are close but not duplicates (similarity between the floor and the dedup
// threshold) ask the model whether one SUPERSEDES the other, and queue the answers it commits to as suggestions. It never writes a
// document and never asks for a deletion. The model is host.llm (the endpoint the operator configured for POST /api/ask): when the
// server has none, the pass says so in its result and the worker status, it does not force one on. Ported from arra core's
// src/workers/sleep-consolidation-llm.ts.
import type { Db } from './mt-db.ts';
import { FTS_BY_ID, objectExists, type ConsolidationPlan } from './mt-plan.ts';
import { queueConsolidationSuggestions } from './mt-queue.ts';
import { tokenSetForConsolidation } from './mt-tokenize.ts';
import {
  SCAN_SQL, confidenceOf, flagsFrom, modelFromReason, neighbours, round, tokenOverlap, type Ask, type AskSource, type Candidate, type Env, type Logger, type RawDoc, type SleepVector,
} from './mt-sleep-shared.ts';

type Pair = { left: Candidate; right: Candidate; model: string; similarity: number };
type Decision = { oldId: string; newId: string; reason: string; model: string };
export type LlmPassOptions = {
  env?: Env; config?: Record<string, unknown>; now?: number; limit?: number; dedupThreshold?: number; vector?: SleepVector; ask?: Ask; logger?: Logger;
};
export type LlmPassResult = {
  enabled: boolean; scanned: number; pairs: number; planned: number; suggestionsEmitted: number; skipped: number; plans: ConsolidationPlan[];
  /** why an enabled pass did nothing: the server has no LLM, or no vector store */
  error?: string;
};

const LLM_SIMILARITY_FLOOR = 0.6;
const DEFAULT_DEDUP_THRESHOLD = 0.95;
export const NO_LLM = 'host.llm is not configured on this server: set ORACLE_ASK_LLM=1 and ORACLE_ASK_LLM_URL (the consolidation LLM pass does not force it on)';

export function llmStatus(flags: { llm: boolean; llmCap: number }) {
  return { enabled: flags.llm, cap: flags.llmCap, similarityFloor: LLM_SIMILARITY_FLOOR };
}

export async function runLlmPass(db: Db, input: LlmPassOptions = {}): Promise<LlmPassResult> {
  const flags = flagsFrom(input.env, input.config);
  if (!flags.llm) return empty(false);
  if (!input.ask) { input.logger?.warn?.(`[sleep-consolidation:llm] ${NO_LLM}`); return empty(true, NO_LLM); }
  if (!input.vector) return empty(true, 'host.vector is not available to the memory-tiers plugin: add it to "host.needs" in plugin.json');
  const now = input.now ?? Date.now();
  const docs = loadDocs(db, Math.min(500, Math.max(0, Math.floor(input.limit ?? 250))), now);
  const pairs = await candidatePairs(docs, input.dedupThreshold ?? DEFAULT_DEDUP_THRESHOLD, input.vector, input.logger);
  const plans: ConsolidationPlan[] = [];
  let calls = 0;
  for (const pair of pairs) {
    if (calls >= flags.llmCap || plans.length >= flags.llmCap) break;
    calls += 1;
    const decision = parseDecision(await input.ask(promptFor(pair)), pair, input.env ?? process.env);
    if (!decision) continue;
    const plan = planFrom(pair, decision);
    if (plan) plans.push(plan);
  }
  const queued = queueConsolidationSuggestions(plans.map((plan) => ({
    ...plan, queuedAt: now, source: 'sleep-time-llm' as const, model: modelFromReason(plan.reason), similarity: plan.cosine,
  })));
  return { enabled: true, scanned: docs.length, pairs: calls, planned: plans.length, suggestionsEmitted: queued.emitted, skipped: Math.max(0, calls - plans.length), plans };
}

async function candidatePairs(docs: Candidate[], dedupThreshold: number, vector: SleepVector, logger?: Logger): Promise<Pair[]> {
  const byId = new Map(docs.map((doc) => [doc.id, doc]));
  const pairs = new Map<string, Pair>();
  for (const key of Object.keys(await vector.models())) {
    const store = await vector.connect(key);
    for (const doc of docs) {
      const result = await neighbours(store, doc.id, 'sleep-consolidation:llm', logger);
      result.ids.forEach((id, index) => {
        const other = byId.get(id);
        if (!other || other.id === doc.id || other.tenantId !== doc.tenantId || other.type !== doc.type) return;
        const similarity = similarityFromDistance(result.distances[index]);
        if (similarity >= dedupThreshold || similarity < LLM_SIMILARITY_FLOOR) return;
        const pairKey = [doc.id, other.id].sort().join('::');
        if (!pairs.has(pairKey)) pairs.set(pairKey, { left: doc, right: other, model: key, similarity });
      });
    }
  }
  return [...pairs.values()].sort((a, b) => b.similarity - a.similarity);
}

function loadDocs(db: Db, limit: number, now: number): Candidate[] {
  if (limit <= 0) return [];
  const hasFts = objectExists(db, 'oracle_fts');
  const content = hasFts ? "coalesce(f.content, '')" : "''";
  const join = hasFts ? `LEFT JOIN ${FTS_BY_ID} f ON f.id = d.id` : '';
  const rows = db.query<RawDoc, [number]>(SCAN_SQL(content, join)).all(limit);
  return rows.map((row) => ({ ...row, confidence: confidenceOf(row, now), tokens: tokenSetForConsolidation(`${row.content}\n${row.concepts}\n${row.sourceFile}`) }));
}

function promptFor(pair: Pair) {
  return {
    instruction: [
      'You are a consolidation reviewer. Decide if one source supersedes the other.',
      'Only return SUPERSEDE when the newer/better source corrects, replaces, or contradicts the older one.',
      'Never request deletion or direct writes. Return JSON only:',
      '{"action":"SUPERSEDE|NOOP","oldId":"...","newId":"...","reason":"...","model":"..."}.',
    ].join(' '),
    question: `Do ${pair.left.id} and ${pair.right.id} require a SUPERSEDE suggestion or NOOP?`,
    sources: [sourceFrom(pair.left, 1, pair.similarity), sourceFrom(pair.right, 2, pair.similarity)],
  };
}

function sourceFrom(doc: Candidate, index: number, score: number): AskSource {
  return {
    index, id: doc.id, type: doc.type, title: doc.sourceFile.split('/').pop() ?? doc.id, sourceFile: doc.sourceFile, score,
    confidence: doc.confidence, excerpt: doc.content.replace(/\s+/g, ' ').trim().slice(0, 420), stale: false,
  };
}

function parseDecision(raw: unknown, pair: Pair, env: Env): Decision | null {
  const record = firstRecord(typeof raw === 'string' ? jsonish(raw) : raw);
  if (String(record?.action ?? '').toUpperCase() !== 'SUPERSEDE') return null;
  const oldId = String(record?.oldId ?? record?.old_id ?? '');
  const newId = String(record?.newId ?? record?.new_id ?? '');
  const ids = new Set([pair.left.id, pair.right.id]);
  if (oldId === newId || !ids.has(oldId) || !ids.has(newId)) return null;
  const reason = String(record?.reason ?? '').trim();
  return { oldId, newId, reason: reason || 'LLM marked this pair as superseding', model: String(record?.model ?? env.ORACLE_ASK_LLM_MODEL ?? 'ask-llm') };
}

function firstRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const calls = Array.isArray(record.calls) ? record.calls : undefined;
  return (calls?.find((item) => item && typeof item === 'object') ?? record) as Record<string, unknown>;
}

function jsonish(raw: string): unknown {
  const fenced = raw.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1] ?? raw.trim();
  const start = fenced.indexOf('{');
  if (start < 0) return null;
  try { return JSON.parse(fenced.slice(start)); } catch { return null; }
}

function planFrom(pair: Pair, decision: Decision): ConsolidationPlan | null {
  const docs = new Map([[pair.left.id, pair.left], [pair.right.id, pair.right]]);
  const oldDoc = docs.get(decision.oldId), newDoc = docs.get(decision.newId);
  if (!oldDoc || !newDoc || oldDoc.id === newDoc.id) return null;
  return {
    oldId: oldDoc.id, newId: newDoc.id, tenantId: oldDoc.tenantId, cosine: round(pair.similarity), ftsOverlap: tokenOverlap(oldDoc.tokens, newDoc.tokens),
    oldConfidence: oldDoc.confidence, newConfidence: newDoc.confidence,
    reason: `sleep-time LLM SUPERSEDE-suggest (model=${decision.model}, vector_model=${pair.model}, similarity=${round(pair.similarity)}): ${decision.reason}`,
  };
}

/** Unlike the vector pass, this one reads distance <= 1 as 1 - d, and a larger one as 1 / (1 + d) (core's own, kept as it was). */
function similarityFromDistance(value: unknown): number {
  const distance = Number(value ?? 1);
  if (!Number.isFinite(distance) || distance < 0) return 0;
  return round(distance <= 1 ? 1 - distance : 1 / (1 + distance));
}

function empty(enabled: boolean, error?: string): LlmPassResult {
  return { enabled, scanned: 0, pairs: 0, planned: 0, suggestionsEmitted: 0, skipped: 0, plans: [], ...(error ? { error } : {}) };
}
