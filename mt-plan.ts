// The dry-run half of arra core's consolidation worker (src/workers/consolidation.ts, consolidation-docs.ts): scan the newest
// live documents of a tenant, tokenize them, and plan which near-duplicate pair should supersede which. It only reads
// oracle_documents and the FTS shadow table; applying a plan goes through the host's supersede port, never through here.
import type { Database } from 'bun:sqlite';
import { tokenizeForConsolidation } from './mt-tokenize.ts';


// core: src/search/fts-lookup.ts. oracle_fts.id is UNINDEXED, so documents are looked up through the FTS shadow table, by index.
export const FTS_ORIGINAL_C1 = 'COALESCE((SELECT o.content FROM oracle_document_content o WHERE o.id = c0), c1)';
export const FTS_BY_ID = `(SELECT id AS rowid_, c0 AS id, ${FTS_ORIGINAL_C1} AS content, c2 AS concepts FROM oracle_fts_content)`;
export const ftsContentIn = (count: number): string =>
  `SELECT c0 AS id, ${FTS_ORIGINAL_C1} AS content FROM oracle_fts_content WHERE c0 IN (${Array(count).fill('?').join(',')})`;

export function objectExists(sqlite: Database, name: string): boolean {
  return Boolean(
    sqlite.query<{ name: string }, [string]>(
      'SELECT name FROM sqlite_master WHERE name = ? LIMIT 1',
    ).get(name),
  );
}

// No join to oracle_fts: joining it then ORDER BY ... LIMIT makes SQLite
// materialise the whole join before sorting, and oracle_fts.id is UNINDEXED, so
// each probe is a full scan — the query does not finish in 100s even at LIMIT 50
// (0.9s without the ORDER BY). Inline on a GET it pinned the server ~11min. #2836
export function docsSql(tenantId?: string): string {
  const tenant = tenantId ? 'AND d.tenant_id = ?' : '';
  return `
    SELECT d.id, d.tenant_id AS tenantId, d.type, d.source_file AS sourceFile,
      d.concepts, d.created_at AS createdAt, d.updated_at AS updatedAt,
      d.indexed_at AS indexedAt, d.project, d.created_by AS createdBy
    FROM oracle_documents d
    WHERE d.superseded_by IS NULL ${tenant}
    ORDER BY d.updated_at DESC
    LIMIT ?`;
}

/** Content for one page of ids: ONE FTS scan, not one per row. */
export function contentForPage(sqlite: Database, ids: string[]): Map<string, string> {
  if (ids.length === 0 || !objectExists(sqlite, 'oracle_fts')) return new Map();
  const rows = sqlite
    .query<{ id: string; content: string | null }, string[]>(
      ftsContentIn(ids.length),
    )
    .all(...ids);
  return new Map(rows.map((row) => [row.id, row.content ?? '']));
}

type RawDoc = {
  id: string; tenantId: string; type: string; sourceFile: string; concepts: string;
  createdAt: number; updatedAt: number; indexedAt: number; project: string | null;
  createdBy: string | null; content: string;
};
type CandidateDoc = RawDoc & { tokens: string[]; tokenSet: Set<string>; confidence: ConfidenceReceipt };
type ResolvedOptions = {
  dryRun: boolean; limit: number; minCosine: number; minFtsOverlap: number;
  staleDays: number; tenantId?: string; now: number;
};

export type ConsolidationOptions = { limit?: number; minCosine?: number; minFtsOverlap?: number; staleDays?: number; tenantId?: string; now?: number };
export type ConfidenceReceipt = {
  id: string; tenantId: string; score: number; stale: boolean;
  label: 'high' | 'medium' | 'low'; reasons: string[];
};
export type ConsolidationPlan = {
  oldId: string; newId: string; tenantId: string; cosine: number; ftsOverlap: number;
  oldConfidence: number; newConfidence: number; reason: string;
};

const DAY_MS = 86_400_000;
const DEFAULTS = { dryRun: true, limit: 250, minCosine: 0.94, minFtsOverlap: 0.86, staleDays: 45 };
const MAX_SCAN_LIMIT = 1_000;
const MIN_EVIDENCE_TOKENS = 6;

function clamp(value: number, min = 0, max = 1): number { return Math.min(max, Math.max(min, value)); }

function round(value: number): number { return Number(value.toFixed(4)); }

function finiteNumber(value: unknown, fallback: number): number { return typeof value === 'number' && Number.isFinite(value) ? value : fallback; }

function resolveOptions(input: ConsolidationOptions): ResolvedOptions {
  const tenantId = typeof input.tenantId === 'string' ? input.tenantId.trim() : undefined;
  return {
    dryRun: true,
    limit: Math.max(0, Math.min(MAX_SCAN_LIMIT, Math.floor(finiteNumber(input.limit, DEFAULTS.limit)))),
    minCosine: clamp(finiteNumber(input.minCosine, DEFAULTS.minCosine)),
    minFtsOverlap: clamp(finiteNumber(input.minFtsOverlap, DEFAULTS.minFtsOverlap)),
    staleDays: Math.max(1, Math.floor(finiteNumber(input.staleDays, DEFAULTS.staleDays))),
    now: finiteNumber(input.now, Date.now()),
    ...(tenantId ? { tenantId } : {}),
  };
}

// Unicode-aware: `[a-z0-9_:-]` matched ASCII only, so a Thai, Japanese or Cyrillic
// document tokenized to fewer tokens — or, for 10 documents in the live corpus, to NOTHING,
// and `cosine()` returns 0 for an empty side, so they were never consolidation candidates
// at all (#2912).
//
// Measured before changing it, on the 900 Thai-containing documents where this differs most
// (404,550 pairwise comparisons at the shipped 0.96/0.9 thresholds):
//   ascii   -> 117 candidate pairs, 8 documents tokenizing to nothing
//   unicode -> 117 candidate pairs, 0 documents tokenizing to nothing
//   pairs unique to either: 0 — the SETS are identical, not merely the counts
//
// For pure-ASCII text the two regexes match identical runs after `.toLowerCase()`, so this is
// a no-op everywhere except the non-ASCII population that was being dropped.
function tokenize(text: string): string[] {
  return tokenizeForConsolidation(text);
}

function cosine(left: string[], right: string[]): number {
  if (!left.length || !right.length) return 0;
  const counts = new Map<string, number>();
  for (const token of left) counts.set(token, (counts.get(token) ?? 0) + 1);
  const rightCounts = new Map<string, number>();
  for (const token of right) rightCounts.set(token, (rightCounts.get(token) ?? 0) + 1);
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (const value of counts.values()) leftNorm += value * value;
  for (const [token, value] of rightCounts) {
    rightNorm += value * value;
    dot += (counts.get(token) ?? 0) * value;
  }
  return round(dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm)));
}

function ftsOverlap(left: Set<string>, right: Set<string>): number {
  const smallest = left.size <= right.size ? left : right;
  const largest = left.size <= right.size ? right : left;
  if (!smallest.size) return 0;
  let intersection = 0;
  for (const token of smallest) if (largest.has(token)) intersection += 1;
  return round(intersection / smallest.size);
}

function confidenceFor(doc: RawDoc, tokens: string[], now: number, staleDays: number): ConfidenceReceipt {
  const ageDays = Math.max(0, Math.floor((now - (doc.updatedAt || doc.createdAt)) / DAY_MS));
  const freshness = clamp(1 - (ageDays / Math.max(1, staleDays * 3)));
  const provenance = (doc.project ? 0.45 : 0) + (doc.createdBy ? 0.35 : 0) + (doc.sourceFile ? 0.2 : 0);
  const completeness = clamp(tokens.length / 80);
  const score = round((freshness * 0.45) + (provenance * 0.35) + (completeness * 0.2));
  const stale = ageDays >= staleDays || !doc.indexedAt;
  return { id: doc.id, tenantId: doc.tenantId, score, stale, label: score >= 0.75 ? 'high' : score >= 0.45 ? 'medium' : 'low',
    reasons: [stale ? 'stale_document' : 'fresh_document', doc.project ? 'project_provenance' : 'missing_project', tokens.length >= 40 ? 'content_complete' : 'content_sparse'] };
}


function loadDocs(sqlite: Database, options: ResolvedOptions): CandidateDoc[] {
  const params = options.tenantId ? [options.tenantId, options.limit] : [options.limit];
  const rows = sqlite.query<RawDoc, (string | number)[]>(docsSql(options.tenantId)).all(...params);
  const contents = contentForPage(sqlite, rows.map((row) => row.id));
  return rows.map((row) => {
    const content = contents.get(row.id) ?? '';
    const tokens = tokenize(`${content}\n${row.concepts}\n${row.sourceFile}`);
    return { ...row, content, tokens, tokenSet: new Set(tokens), confidence: confidenceFor(row, tokens, options.now, options.staleDays) };
  });
}

function chooseOld(left: CandidateDoc, right: CandidateDoc): [CandidateDoc, CandidateDoc] {
  if (left.confidence.score !== right.confidence.score) {
    return left.confidence.score < right.confidence.score ? [left, right] : [right, left];
  }
  if (left.updatedAt !== right.updatedAt) return left.updatedAt < right.updatedAt ? [left, right] : [right, left];
  return left.createdAt <= right.createdAt ? [left, right] : [right, left];
}

function planDocs(docs: CandidateDoc[], options: ResolvedOptions): ConsolidationPlan[] {
  const plans: ConsolidationPlan[] = [];
  const used = new Set<string>();
  for (let i = 0; i < docs.length; i += 1) {
    for (let j = i + 1; j < docs.length; j += 1) {
      const left = docs[i];
      const right = docs[j];
      if (left.tenantId !== right.tenantId || left.type !== right.type) continue;
      if (used.has(left.id) || used.has(right.id)) continue;
      if (Math.min(left.tokenSet.size, right.tokenSet.size) < MIN_EVIDENCE_TOKENS) continue;
      const sim = cosine(left.tokens, right.tokens);
      const overlap = ftsOverlap(left.tokenSet, right.tokenSet);
      if (sim < options.minCosine || overlap < options.minFtsOverlap) continue;
      const [oldDoc, newDoc] = chooseOld(left, right);
      used.add(oldDoc.id);
      used.add(newDoc.id);
      plans.push({
        oldId: oldDoc.id,
        newId: newDoc.id,
        tenantId: oldDoc.tenantId,
        cosine: sim,
        ftsOverlap: overlap,
        oldConfidence: oldDoc.confidence.score,
        newConfidence: newDoc.confidence.score,
        reason: `async consolidation duplicate (cosine=${sim}, fts_overlap=${overlap})`,
      });
    }
  }
  return plans;
}


export function planConsolidation(sqlite: Database, input: ConsolidationOptions = {}): { scanned: number; plans: ConsolidationPlan[] } {
  const options = resolveOptions(input);
  const docs = loadDocs(sqlite, options);
  return { scanned: docs.length, plans: planDocs(docs, options) };
}
