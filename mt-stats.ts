// GET /api/memory/stats: memory health and consolidation metrics, computed over the tenant's rows (core: routes/memory/stats.ts).
import type { Database } from 'bun:sqlite';
import { memoryConfidence } from './mt-confidence.ts';
import { COLS, tagsFrom } from './mt-store.ts';
import type { MemoryRecord } from './mt-types.ts';

type Row = {
  id: string; tenantId: string; content: string; title: string | null; tags: string; source: string | null; validFrom: number | null;
  validTo: number | null; supersededBy: string | null; supersededAt: number | null; supersededReason: string | null; tier: string;
  heatScore: number; usageCount: number; lastAccessedAt: number | null; createdAt: number; updatedAt: number;
};
type Buckets = Record<'cold' | 'warm' | 'hot', number>;
type Histogram = Record<'low' | 'medium' | 'high', number>;

export function memoryStats(db: Database, tenant: string | undefined, now = new Date()) {
  const rows = (tenant
    ? db.prepare(`SELECT ${COLS} FROM oracle_memories WHERE tenant_id = ?`).all(tenant)
    : db.prepare(`SELECT ${COLS} FROM oracle_memories`).all()) as Row[];
  const confidence: Histogram = { low: 0, medium: 0, high: 0 };
  const heat: Buckets = { cold: 0, warm: 0, hot: 0 };
  for (const memory of rows.map(memoryFromRow)) {
    confidence[memoryConfidence(memory, { now }).label] += 1;
    heat[heatBucket(memory, now)] += 1;
  }
  const superseded = rows.filter((row) => row.supersededAt !== null || row.supersededBy !== null).length;
  const validTime = rows.filter((row) => row.validFrom !== null || row.validTo !== null).length;
  return {
    total: rows.length,
    active: rows.length - superseded,
    superseded,
    heat_distribution: heat,
    confidence_histogram: confidence,
    supersede_chain: chainStats(rows),
    valid_time_coverage: { count: validTime, percent: rows.length ? round(validTime / rows.length) : 0 },
  };
}

function chainStats(rows: Row[]) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  let maxDepth = 0;
  let linked = 0;
  for (const row of rows) {
    if (!row.supersededBy) continue;
    linked += 1;
    let depth = 1;
    const seen = new Set([row.id]);
    let next = byId.get(row.supersededBy);
    while (next?.supersededBy && !seen.has(next.id)) {
      seen.add(next.id);
      depth += 1;
      next = byId.get(next.supersededBy);
    }
    maxDepth = Math.max(maxDepth, depth);
  }
  return { linked, max_depth: maxDepth };
}

function heatBucket(memory: MemoryRecord, now: Date): keyof Buckets {
  const usage = Math.max(0, Number(memory.usageCount ?? 0));
  const touched = Date.parse(memory.lastAccessedAt ?? memory.updatedAt);
  const ageDays = Number.isFinite(touched) ? Math.max(0, (now.getTime() - touched) / 86_400_000) : Number.POSITIVE_INFINITY;
  if (usage >= 10 || ageDays <= 7) return 'hot';
  if (usage >= 2 || ageDays <= 30) return 'warm';
  return 'cold';
}

const iso = (value: number | null): string | undefined => (value ? new Date(value).toISOString() : undefined);

/** Stats reads the rows its own way (no validUntil, a tier that is not core or cold is warm): kept as core has it. */
function memoryFromRow(row: Row): MemoryRecord {
  return {
    id: row.id, tenantId: row.tenantId, content: row.content, title: row.title ?? undefined, tags: tagsFrom(row.tags),
    source: row.source ?? undefined, tier: row.tier === 'core' || row.tier === 'cold' ? row.tier : 'warm',
    heatScore: Number(row.heatScore ?? 0), usageCount: Math.max(0, Number(row.usageCount ?? 0)),
    lastAccessedAt: iso(row.lastAccessedAt), validFrom: iso(row.validFrom), validTo: iso(row.validTo),
    supersededBy: row.supersededBy ?? undefined, supersededAt: iso(row.supersededAt), supersededReason: row.supersededReason ?? undefined,
    createdAt: new Date(row.createdAt).toISOString(), updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

const round = (value: number): number => Math.round(value * 1000) / 1000;
