// What the two sleep-time passes (mt-sleep.ts: vector duplicates; mt-sleep-llm.ts: an LLM decides) share: the switches, the document
// rows they scan, and the small maths. Ported from arra core's src/workers/sleep-consolidation*.ts, which read the same tables.
import { memoryConfidence } from './mt-confidence.ts';

export type Env = Record<string, string | undefined>;
export type Logger = { warn?: (message: string) => void; error?: (message: string) => void };
export type Hits = { ids: string[]; documents: string[]; metadatas: Array<Record<string, unknown>>; distances: number[] };
/** host.vector, as the passes use it: the collections, and a store that can find the neighbours of a stored document. */
export type SleepVector = { models(): Promise<Record<string, unknown>>; connect(key: string): Promise<{ queryById(id: string, limit?: number): Promise<Hits> }> };
export type AskSource = {
  index: number; id: string; type: string; title: string; sourceFile: string; score: number; confidence: number; excerpt: string; stale: boolean;
};
/** host.llm.ask with the worker's own abort signal. */
export type Ask = (prompt: { instruction: string; question: string; sources: AskSource[] }) => Promise<unknown>;

export type RawDoc = {
  id: string; tenantId: string; type: string; sourceFile: string; concepts: string;
  createdAt: number; updatedAt: number; usageCount: number; lastAccessedAt: number | null; content: string;
};
export type Candidate = RawDoc & { confidence: number; tokens: Set<string> };

export type Flags = { vector: boolean; llm: boolean; enabled: boolean; intervalMs: number; similarityThreshold: number; llmCap: number };

/** The switches: the env the core worker read (ORACLE_CONSOLIDATION_*), or the plugin's own `worker` / `llm` config (Plugins page, oracle_plugin_set). */
export function flagsFrom(env: Env = process.env, config: Record<string, unknown> = {}): Flags {
  const vector = env.ORACLE_CONSOLIDATION_WORKER === '1' || config.worker === true;
  const llm = env.ORACLE_CONSOLIDATION_LLM === '1' || config.llm === true;
  return {
    vector, llm, enabled: vector || llm,
    intervalMs: intEnv(env.ORACLE_CONSOLIDATION_WORKER_INTERVAL_MS, 15 * 60 * 1000, 60_000, 86_400_000),
    similarityThreshold: floatEnv(env.ORACLE_CONSOLIDATION_SIMILARITY_THRESHOLD, 0.95, 0, 1),
    llmCap: intEnv(env.ORACLE_CONSOLIDATION_LLM_CAP, 10, 1, 100),
  };
}

export const SCAN_SQL = (content: string, join: string): string => `
    SELECT d.id, d.tenant_id AS tenantId, d.type, d.source_file AS sourceFile, d.concepts,
      d.created_at AS createdAt, d.updated_at AS updatedAt, d.usage_count AS usageCount,
      d.last_accessed_at AS lastAccessedAt, ${content} AS content
    FROM oracle_documents d ${join}
    WHERE d.superseded_by IS NULL
    ORDER BY d.updated_at DESC
    LIMIT ?`;

/** The confidence of a document, scored as a memory (what core's sweeps did with a fake MemoryRecord). */
export function confidenceOf(doc: RawDoc, now: number): number {
  return memoryConfidence({
    source: doc.sourceFile, tags: tagList(doc.concepts), createdAt: new Date(doc.createdAt).toISOString(), updatedAt: new Date(doc.updatedAt).toISOString(),
    usageCount: doc.usageCount, lastAccessedAt: doc.lastAccessedAt ? new Date(doc.lastAccessedAt).toISOString() : undefined,
  }, { mode: 'semantic', semanticScore: 1, now: new Date(now) }).score;
}

export const round = (value: number): number => Number(value.toFixed(4));
export const modelFromReason = (reason: string): string => reason.match(/model=([^,)]+)/)?.[1] ?? 'unknown';
export function tagList(value: string): string[] { try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed.map(String) : []; } catch { return []; } }
export function tokenOverlap(left: Set<string>, right: Set<string>): number {
  const [smallest, largest] = left.size <= right.size ? [left, right] : [right, left];
  if (!smallest.size) return 0;
  let hits = 0;
  for (const token of smallest) if (largest.has(token)) hits += 1;
  return round(hits / smallest.size);
}
export function intEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}
export function floatEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseFloat(raw ?? '');
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

/** `queryById` that never throws: a document the collection has no vector for (or a store that is down) is skipped and said once. */
export async function neighbours(store: { queryById(id: string, limit?: number): Promise<Hits> }, id: string, label: string, logger?: Logger): Promise<Hits> {
  try { return await store.queryById(id, 6); } catch (error) {
    logger?.warn?.(`[${label}] vector lookup skipped for ${id}: ${error instanceof Error ? error.message : String(error)}`);
    return { ids: [], documents: [], distances: [], metadatas: [] };
  }
}
