// Memory consolidation review: list the suggested supersessions, approve or reject one (core: routes/memory/consolidation.ts).
// A suggestion is a plan of the consolidation worker (mt-plan.ts) or one the background worker queued (mt-queue.ts, empty until
// that worker moves here: PHASE-B.md). Approving supersedes through the host port; both decisions are written to audit_log.
import type { Db } from './mt-db.ts';
import { getHost, portMissing, type MemoryHost } from './mt-host.ts';
import { FTS_BY_ID, planConsolidation, type ConsolidationPlan } from './mt-plan.ts';
import { listQueuedConsolidationPlans } from './mt-queue.ts';
import { activeTenant } from './mt-types.ts';

type DocPreview = { id: string; title: string; sourceFile: string; type: string; content: string };
type Suggestion = {
  id: string; oldId: string; newId: string; tenantId: string; confidence: number; score: number;
  reason: string; source: string; model?: string; original: DocPreview; suggested: DocPreview;
  metrics: { cosine: number; ftsOverlap: number; oldConfidence: number; newConfidence: number };
};
type DocRow = { id: string; type: string; sourceFile: string; content: string | null };
type AuditPayload = {
  type: `memory_consolidation.${'approve' | 'reject'}`; suggestionId: string; oldId: string;
  newId: string; tenantId: string; who: string; when: number; reason?: string;
};
export type Answer = { status: number; body: unknown };

const ACTOR_HEADERS = ['x-oracle-actor', 'x-actor', 'x-user', 'x-user-id'];

export async function pendingResponse(db: Db, tenant: string | undefined, limit: number): Promise<Answer> {
  const tenantId = activeTenant(tenant);
  const suggestions = pendingSuggestions(db, limit, tenantId);
  return { status: 200, body: { success: true, total: suggestions.length, tenant: { id: tenantId, scope: 'tenant_id' }, suggestions, items: suggestions } };
}

export async function approve(db: Db, tenant: string | undefined, rawId: string, body: unknown, request: Request, host: MemoryHost = getHost()): Promise<Answer> {
  const tenantId = activeTenant(tenant);
  const suggestion = suggestionFor(db, rawId, tenantId);
  if (!suggestion) return notFound(rawId);
  if (!host.supersede) throw portMissing('host.documents.supersede');
  if (!host.audit) throw portMissing('host.audit'); // before the supersede: a decision that cannot be recorded is not taken
  const result = await host.supersede({ oldId: suggestion.oldId, newId: suggestion.newId, reason: reasonFrom(body) ?? suggestion.reason });
  if (result.isError) return { status: 400, body: result.payload };
  const audit = await writeAudit(host, 'approve', suggestion, request, reasonFrom(body));
  return { status: 200, body: { success: true, suggestion, result: result.payload, audit } };
}

export async function reject(db: Db, tenant: string | undefined, rawId: string, body: unknown, request: Request, host: MemoryHost = getHost()): Promise<Answer> {
  const tenantId = activeTenant(tenant);
  const suggestion = suggestionFor(db, rawId, tenantId);
  if (!suggestion) return notFound(rawId);
  if (!host.audit) throw portMissing('host.audit');
  const audit = await writeAudit(host, 'reject', suggestion, request, reasonFrom(body));
  return { status: 200, body: { success: true, suggestion, audit } };
}

function suggestionFor(db: Db, rawId: string, tenantId: string): Suggestion | undefined {
  const id = safeDecode(rawId);
  const limit = idsFromSuggestionId(id) ? 1000 : 250;
  return pendingSuggestions(db, limit, tenantId).find((item) => item.id === id || item.id === rawId);
}

function pendingSuggestions(db: Db, limit: number, tenantId: string): Suggestion[] {
  const { plans: swept } = planConsolidation(db, { limit, tenantId });
  const rejected = rejectedSuggestionIds(db, tenantId);
  const plans = mergePlans(listQueuedConsolidationPlans(tenantId, limit), swept);
  const docs = docsFor(db, plans, tenantId);
  return plans.map((plan) => suggestionFromPlan(plan, docs)).filter((item) => !rejected.has(item.id));
}

function mergePlans(...groups: ConsolidationPlan[][]): ConsolidationPlan[] {
  const byId = new Map<string, ConsolidationPlan>();
  for (const plan of groups.flat()) {
    const id = suggestionId(plan.oldId, plan.newId);
    if (!byId.has(id)) byId.set(id, plan);
  }
  return [...byId.values()];
}

function suggestionFromPlan(plan: ConsolidationPlan, docs: Map<string, DocPreview>): Suggestion {
  const original = docs.get(plan.oldId) ?? fallbackDoc(plan.oldId);
  const suggested = docs.get(plan.newId) ?? fallbackDoc(plan.newId);
  const confidence = round((plan.cosine * 0.6) + (plan.ftsOverlap * 0.4));
  const model = modelFromPlan(plan);
  return {
    id: suggestionId(plan.oldId, plan.newId), oldId: plan.oldId, newId: plan.newId,
    tenantId: plan.tenantId, confidence, score: confidence, reason: plan.reason, source: sourceFromPlan(plan),
    ...(model ? { model } : {}), original, suggested,
    metrics: { cosine: plan.cosine, ftsOverlap: plan.ftsOverlap, oldConfidence: plan.oldConfidence, newConfidence: plan.newConfidence },
  };
}

function docsFor(db: Db, plans: ConsolidationPlan[], tenantId: string): Map<string, DocPreview> {
  const ids = [...new Set(plans.flatMap((plan) => [plan.oldId, plan.newId]))];
  if (!ids.length) return new Map();
  const fts = db.query<{ name: string }, [string]>('SELECT name FROM sqlite_master WHERE name = ? LIMIT 1').get('oracle_fts');
  const content = fts ? "coalesce(f.content, '')" : "''";
  const join = fts ? `LEFT JOIN ${FTS_BY_ID} f ON f.id = d.id` : '';
  const rows = db.query<DocRow, (string | number)[]>(`
    SELECT d.id, d.type, d.source_file AS sourceFile, ${content} AS content
    FROM oracle_documents d ${join}
    WHERE d.tenant_id = ? AND d.id IN (${ids.map(() => '?').join(',')})`).all(tenantId, ...ids);
  return new Map(rows.map((row) => [row.id, docPreview(row)]));
}

const docPreview = (row: DocRow): DocPreview =>
  ({ id: row.id, title: titleFrom(row.sourceFile, row.id), sourceFile: row.sourceFile, type: row.type, content: preview(row.content ?? '') });
const fallbackDoc = (id: string): DocPreview => ({ id, title: id, sourceFile: '', type: '', content: '' });

/** audit_log is core's append-only table: the row goes through host.audit (`who` = plugin:memory-tiers; the actor is inside `what`). */
async function writeAudit(host: MemoryHost, action: 'approve' | 'reject', suggestion: Suggestion, request: Request, reason?: string) {
  const when = Date.now();
  const payload: AuditPayload = {
    type: `memory_consolidation.${action}`, suggestionId: suggestion.id, oldId: suggestion.oldId, newId: suggestion.newId,
    tenantId: suggestion.tenantId, who: actorFrom(request), when, ...(reason ? { reason } : {}),
  };
  await host.audit!(payload, request.headers.get('x-request-id'));
  rejectedCache.clear();
  return { ...payload, at: new Date(when).toISOString() };
}

// The rejected ids are read from audit_log by a LIKE over the whole table on every suggestion call; kept a minute per tenant,
// and a new rejection drops the copy (core: the same cache, written after the 2026-12-08 audit_log cleanup).
const REJECTED_TTL_MS = 60_000;
const rejectedCache = new Map<string, { at: number; ids: Set<string> }>();
export const clearRejectedCache = (): void => rejectedCache.clear();

function rejectedSuggestionIds(db: Db, tenantId: string): Set<string> {
  const hit = rejectedCache.get(tenantId);
  if (hit && Date.now() - hit.at < REJECTED_TTL_MS) return hit.ids;
  try {
    const rows = db.query<{ what: string }, [string]>('SELECT what FROM audit_log WHERE what LIKE ?').all('%"type":"memory_consolidation.reject"%');
    const ids = new Set(rows.flatMap((row) => {
      const parsed = parseAudit(row.what);
      return parsed?.tenantId === tenantId ? [parsed.suggestionId] : [];
    }));
    rejectedCache.set(tenantId, { at: Date.now(), ids });
    return ids;
  } catch { return new Set(); }
}

function parseAudit(value: string): AuditPayload | null {
  try {
    const parsed = JSON.parse(value) as Partial<AuditPayload>;
    return parsed.type === 'memory_consolidation.reject' && typeof parsed.suggestionId === 'string' ? parsed as AuditPayload : null;
  } catch { return null; }
}

function actorFrom(request: Request): string {
  for (const header of ACTOR_HEADERS) {
    const actor = request.headers.get(header)?.trim();
    if (actor) return actor.slice(0, 120);
  }
  return request.headers.has('authorization') ? 'api' : 'anonymous';
}

function reasonFrom(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const value = (body as Record<string, unknown>).reason;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

const notFound = (id: string): Answer => ({ status: 404, body: { success: false, error: `Pending consolidation suggestion not found: ${safeDecode(id)}` } });
function titleFrom(sourceFile: string, fallback: string): string {
  const leaf = sourceFile.split('/').filter(Boolean).at(-1)?.replace(/\.md$/i, '');
  return leaf || fallback;
}
function preview(value: string): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length > 280 ? `${clean.slice(0, 277)}…` : clean;
}
const suggestionId = (oldId: string, newId: string): string => `${oldId}->${newId}`;
const modelFromPlan = (plan: ConsolidationPlan): string | undefined => (plan as Record<string, unknown>).model as string | undefined ?? plan.reason.match(/model=([^,)]+)/)?.[1];
const sourceFromPlan = (plan: ConsolidationPlan): string => (plan as Record<string, unknown>).source as string | undefined ?? (plan.reason.toLowerCase().includes('llm') ? 'sleep-time-llm' : 'similarity-sweep');
const round = (value: number): number => Number(value.toFixed(4));
function safeDecode(value: string): string { try { return decodeURIComponent(value); } catch { return value; } }
function idsFromSuggestionId(id: string): [string, string] | null {
  const index = id.indexOf('->');
  return index > 0 ? [id.slice(0, index), id.slice(index + 2)] : null;
}
