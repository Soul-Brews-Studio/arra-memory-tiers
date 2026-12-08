// The small search helpers the memory routes use, ported from arra core's src/search (all pure, or read-only SQL on
// oracle_documents): as-of parsing and the response fields, the candidate pool size, vector distance scores, the bi-temporal
// filter over documents, and the supersede status of a result. oracle_entity_links and the acronym table are NOT here:
// they are search's and come through the host port (mt-host.ts entitySignals).
import type { Database } from 'bun:sqlite';

// core: src/routes/search/asof.ts. These are strings core's other endpoints answer with; they name routes, not code.
export const AS_OF_SUPPORTED_ENDPOINTS = [
  '/api/search', '/api/list', '/api/vector/search', '/api/ask', '/api/memory/fanout', '/api/memory/recall', '/api/memory/search',
] as const;

export function asOfResponse(asOfMs: number | undefined): Record<string, unknown> {
  return asOfMs ? { asOf: new Date(asOfMs).toISOString(), asOfSupportedEndpoints: [...AS_OF_SUPPORTED_ENDPOINTS] } : {};
}

export type AsOfParseResult = { ok: true; value?: number } | { ok: false; error: string };

export function parseAsOf(raw: string | undefined): AsOfParseResult {
  const value = raw?.trim();
  if (!value) return { ok: true };
  const ms = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  if (!Number.isSafeInteger(ms) || ms <= 0) return { ok: false, error: 'Invalid asOf timestamp' };
  return { ok: true, value: ms };
}

// core: src/search/retrieve-depth.ts
const DEFAULT_RETRIEVE_DEPTH = 100;
const MAX_RETRIEVE_DEPTH = 500;

function boundedDepth(raw: number): number {
  if (!Number.isSafeInteger(raw) || raw < 1) return DEFAULT_RETRIEVE_DEPTH;
  return Math.min(raw, MAX_RETRIEVE_DEPTH);
}

export function candidatePoolSize(limit: number, env: Record<string, string | undefined> = process.env): number {
  const requested = Number.isSafeInteger(limit) && limit > 0 ? limit : 1;
  return Math.max(requested, boundedDepth(Number(env.ORACLE_RETRIEVE_DEPTH ?? env.ORACLE_SEARCH_RETRIEVE_DEPTH)));
}

// core: src/vector/scoring.ts. LanceDB cosine distance is 0..2; the similarity is bounded 0..1.
export const safeVectorDistance = (value: unknown): number => {
  const distance = Number(value ?? 0);
  return Number.isFinite(distance) && distance >= 0 ? distance : 0;
};
export const scoreFromVectorDistance = (value: unknown): number => {
  const distance = safeVectorDistance(value);
  return Number.isFinite(distance) ? Math.max(0, Math.min(1, 1 - distance / 2)) : 0;
};

// core: src/search/timestamp.ts
export function isoTimestamp(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const ms = typeof value === 'number' ? value : /^\d+$/.test(value.trim()) ? Number(value.trim()) : value.trim() ? Date.parse(value.trim()) : NaN;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// core: src/search/bitemporal.ts (the SQL constants fanout filters with)
const timestampSql = (expr: string) => `CASE
    WHEN typeof(${expr}) = 'text' AND ${expr} GLOB '*[^0-9]*'
      THEN CAST(strftime('%s', ${expr}) AS INTEGER) * 1000
    ELSE CAST(${expr} AS INTEGER)
  END`;
const validStart = timestampSql('COALESCE(d.valid_time, d.updated_at, d.created_at, d.indexed_at)');
const validUntil = timestampSql('COALESCE(s.valid_time, d.superseded_at)');
const BI_TEMPORAL_JOIN = `
LEFT JOIN oracle_documents s
  ON d.superseded_by = s.id AND s.tenant_id = d.tenant_id`;
const BI_TEMPORAL_WHERE = `
${validStart} <= ?
AND (
  d.superseded_by IS NULL
  OR COALESCE(s.valid_time, d.superseded_at) IS NULL
  OR ${validUntil} > ?
)`;

type TemporalRow = { id: string; valid_time: number | string | null; valid_until: number | string | null };
type Candidate = { id: string; valid_time?: string | null; valid_until?: string | null };

/** core: filterFanoutCandidates. Keeps the documents of the tenant that were valid at `asOfMs`; stamps their valid_time/valid_until. */
export function filterCandidates<T extends Candidate>(db: Database, results: T[], asOfMs: number | undefined, tenant: string | undefined): T[] {
  if ((!tenant && !asOfMs) || results.length === 0) return results;
  const ids = [...new Set(results.map((item) => item.id).filter(Boolean))];
  if (ids.length === 0) return [];
  const rows = db.prepare(`
    SELECT d.id, d.valid_time, COALESCE(s.valid_time, d.superseded_at) as valid_until
    FROM oracle_documents d
    ${BI_TEMPORAL_JOIN}
    WHERE d.id IN (${ids.map(() => '?').join(',')}) ${tenant ? 'AND d.tenant_id = ?' : ''} ${asOfMs ? `AND ${BI_TEMPORAL_WHERE}` : ''}
  `).all(...ids, ...(tenant ? [tenant] : []), ...(asOfMs ? [asOfMs, asOfMs] : [])) as TemporalRow[];
  const allowed = new Map(rows.map((row) => [row.id, row]));
  return results.filter((item) => {
    const row = allowed.get(item.id);
    if (!row) return false;
    if (asOfMs) { item.valid_time = isoTimestamp(row.valid_time); item.valid_until = isoTimestamp(row.valid_until); }
    return true;
  });
}

// core: src/search/supersede-status.ts
type Rec = Record<string, unknown>;
export type SupersedeStatus = { by: string; at: string | null; reason: string | null };

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
function statusFor(by: unknown, at: unknown, reason: unknown): SupersedeStatus | null {
  const target = text(by);
  return target ? { by: target, at: isoTimestamp(at as number | string | null | undefined), reason: text(reason) } : null;
}

export function normalizeSupersedeStatus(result: Rec): SupersedeStatus | null {
  const existing = result.superseded;
  if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
    const record = existing as Rec;
    const status = statusFor(record.by, record.at, record.reason);
    if (status) return status;
  }
  return statusFor(result.superseded_by ?? result.supersededBy, result.superseded_at ?? result.supersededAt, result.superseded_reason ?? result.supersededReason);
}

function setSupersedeStatus(result: Rec, status: SupersedeStatus | null): void {
  result.superseded = status;
  if (!status) return;
  result.superseded_by = status.by;
  result.superseded_at = status.at;
  result.superseded_reason = status.reason;
}

export function supersedeWarnings(results: Rec[], label = 'result'): string[] {
  return results.flatMap((result, index) => {
    const status = normalizeSupersedeStatus(result);
    return status ? [`${label}[${index + 1}] superseded by ${status.by}${status.reason ? `: ${status.reason}` : ''}`] : [];
  });
}

export function attachSupersedeStatus(db: Database, results: Rec[], tenant: string | undefined): void {
  const ids = [...new Set(results.map((r) => r.id).filter((id): id is string => typeof id === 'string' && id.length > 0))];
  for (const result of results) setSupersedeStatus(result, normalizeSupersedeStatus(result));
  if (ids.length === 0) return;
  let rows: Array<{ id: string; supersededBy: string; supersededAt: number | string | null; supersededReason: string | null }>;
  try {
    rows = db.prepare(`SELECT id, superseded_by AS supersededBy, superseded_at AS supersededAt, superseded_reason AS supersededReason
      FROM oracle_documents WHERE id IN (${ids.map(() => '?').join(',')}) AND superseded_by IS NOT NULL ${tenant ? 'AND tenant_id = ?' : ''}`)
      .all(...ids, ...(tenant ? [tenant] : [])) as typeof rows;
  } catch (error) {
    console.warn('[SupersedeStatus] lookup failed:', error instanceof Error ? error.message : String(error));
    return;
  }
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const result of results) {
    if (typeof result.id !== 'string') continue;
    const row = byId.get(result.id);
    if (row) setSupersedeStatus(result, statusFor(row.supersededBy, row.supersededAt, row.supersededReason));
  }
}
