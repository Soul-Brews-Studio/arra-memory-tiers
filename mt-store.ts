// The memory store over oracle_memories, in plain SQL on host.db (arra core's routes/memory/store.ts runs the same statements
// through drizzle; a plugin has no drizzle). A store is bound to one tenant: `undefined` reads every tenant and writes 'default',
// exactly what currentTenantId() / tenantIdForWrite() give core when no tenant header came in.
import type { Db } from './mt-db.ts';
import { parseMemoryLimit } from './mt-model.ts';
import { memorySalience, normalizeMemoryTier, type MemoryTier } from './mt-salience.ts';
import { activeTenant, type MemoryInput, type MemoryRecord, type MemoryTierSummary } from './mt-types.ts';

export type { MemoryInput, MemoryRecord, MemoryTierSummary };
type RecallOptions = { includeCold?: boolean; now?: Date; asOf?: string | number };
export type MemoryDecayOptions = { enabled?: boolean; now?: () => number };
type Row = {
  id: string; tenantId: string; content: string; title: string | null; tags: string; source: string | null;
  validFrom: number | null; validTo: number | null; supersededBy: string | null; supersededAt: number | null; supersededReason: string | null;
  tier: string; heatScore: number; usageCount: number; lastAccessedAt: number | null; createdAt: number; updatedAt: number;
};
type Where = { sql: string; params: Array<string | number> };

/** The columns, named as the drizzle schema names them (src/db/schema.ts:78). */
export const COLS = `id, tenant_id AS tenantId, content, title, tags, source, valid_from AS validFrom, valid_to AS validTo,
  superseded_by AS supersededBy, superseded_at AS supersededAt, superseded_reason AS supersededReason, tier, heat_score AS heatScore,
  usage_count AS usageCount, last_accessed_at AS lastAccessedAt, created_at AS createdAt, updated_at AS updatedAt`;
const TIER_ORDER = `CASE tier WHEN 'core' THEN 0 WHEN 'warm' THEN 1 ELSE 2 END`;

export const decayFromEnv = (env = process.env): MemoryDecayOptions =>
  ({ enabled: env.MEMORY_TTL_AUTOSUPERSEDE === '1' || env.MEMORY_TTL_AUTOSUPERSEDE === 'true' });

export class MemoryStore {
  constructor(private readonly database: () => Db, private readonly decay: MemoryDecayOptions = decayFromEnv(), readonly tenant?: string) {}

  /** The same store, narrowed to one tenant (the request's). */
  forTenant(tenant: string | undefined): MemoryStore { return new MemoryStore(this.database, this.decay, tenant); }
  private get db(): Db { return this.database(); }

  save(input: MemoryInput): MemoryRecord {
    const content = input.content.trim();
    if (!content) throw new Error('memory content is required');
    const now = Date.now();
    const validFrom = parseValidTime(input.validFrom);
    const validTo = parseValidTime(input.validTo ?? input.validUntil);
    if (validFrom && validTo && validTo <= validFrom) throw new Error('valid_to must be after valid_from');
    const isoNow = new Date(now).toISOString();
    const salience = memorySalience({ tier: input.tier, createdAt: isoNow, updatedAt: isoNow, usageCount: 0 }, new Date(now));
    const id = `mem_${now.toString(36)}_${crypto.randomUUID().slice(0, 8)}`;
    this.db.prepare(`INSERT INTO oracle_memories (id, tenant_id, content, title, tags, source, valid_from, valid_to, tier, heat_score,
      usage_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`).run(
      id, activeTenant(this.tenant), content, input.title?.trim() || null,
      JSON.stringify(cleanTags(input.tags)), input.source?.trim() || null, validFrom ?? null, validTo ?? null,
      salience.tier, salience.heatScore, now, now);
    // host.db answers a read through all/get only (it runs them with query_only on), so the row is read back rather than RETURNING.
    const row = this.db.prepare(`SELECT ${COLS} FROM oracle_memories WHERE id = ?`).get(id) as Row;
    return memoryFromRow(row);
  }

  recall(query = '', limit = 10, options: RecallOptions | string | number = {}): MemoryRecord[] {
    this.supersedeExpired();
    const opts = normalizeOptions(options);
    const normalized = query.trim();
    const safeLimit = parseMemoryLimit(limit);
    const includeCold = opts.includeCold ?? Boolean(normalized);
    const where = combine(this.tenantWhere(), notSuperseded(), searchWhere(normalized), asOfWhere(parseValidTime(opts.asOf)),
      includeCold ? undefined : { sql: `tier != 'cold'`, params: [] });
    const rows = this.db.prepare(`SELECT ${COLS} FROM oracle_memories ${where.sql} ORDER BY ${TIER_ORDER}, heat_score DESC, updated_at DESC LIMIT ?`)
      .all(...where.params, safeLimit) as Row[];
    return this.reinforceRows(rows, opts.now);
  }

  getByIds(ids: string[], options: RecallOptions | string | number = {}): MemoryRecord[] {
    if (!ids.length) return [];
    this.supersedeExpired();
    const opts = normalizeOptions(options);
    const where = combine({ sql: `id IN (${ids.map(() => '?').join(',')})`, params: ids }, this.tenantWhere(), notSuperseded(), asOfWhere(parseValidTime(opts.asOf)));
    const rows = this.db.prepare(`SELECT ${COLS} FROM oracle_memories ${where.sql}`).all(...where.params) as Row[];
    const byId = new Map(this.reinforceRows(rows, opts.now).map((row) => [row.id, row]));
    return ids.map((id) => byId.get(id)).filter((row): row is MemoryRecord => Boolean(row));
  }

  tierSummary(limit = 5, options: RecallOptions = {}): MemoryTierSummary {
    this.supersedeExpired();
    this.rebalance(options.now);
    const items: Record<MemoryTier, MemoryRecord[]> = { core: [], warm: [], cold: [] };
    const counts = { core: 0, warm: 0, cold: 0 } as Record<MemoryTier, number>;
    for (const tier of ['core', 'warm', 'cold'] as MemoryTier[]) {
      const where = combine(this.tenantWhere(), notSuperseded(), { sql: 'tier = ?', params: [tier] });
      const rows = this.db.prepare(`SELECT ${COLS} FROM oracle_memories ${where.sql} ORDER BY heat_score DESC, updated_at DESC LIMIT ?`)
        .all(...where.params, parseMemoryLimit(limit, 5, 25)) as Row[];
      items[tier] = rows.map(memoryFromRow);
      counts[tier] = Number((this.db.prepare(`SELECT count(*) AS count FROM oracle_memories ${where.sql}`).get(...where.params) as { count: number }).count ?? 0);
    }
    return { counts, total: counts.core + counts.warm + counts.cold, items };
  }

  supersedeExpired(reason = 'memory TTL expired'): number {
    if (!this.decay.enabled) return 0;
    const now = this.now();
    const where = combine(this.tenantWhere(), notSuperseded(), { sql: 'valid_to < ?', params: [now] });
    return this.db.prepare(`UPDATE oracle_memories SET superseded_at = ?, superseded_reason = ? ${where.sql}`).run(now, reason, ...where.params).changes;
  }

  rebalance(now = new Date()): void {
    const where = combine(this.tenantWhere(), notSuperseded());
    const rows = this.db.prepare(`SELECT ${COLS} FROM oracle_memories ${where.sql}`).all(...where.params) as Row[];
    if (rows.length) this.db.transaction(() => { for (const row of rows) this.updateSalience(row, row.usageCount, row.lastAccessedAt, now); });
  }

  private now(): number { return this.decay.now?.() ?? Date.now(); }
  private tenantWhere(): Where | undefined { return this.tenant ? { sql: 'tenant_id = ?', params: [this.tenant] } : undefined; }

  private reinforceRows(rows: Row[], now = new Date(this.now())): MemoryRecord[] {
    if (!rows.length) return [];
    return this.db.transaction(() => rows.map((row) => this.updateSalience(row, row.usageCount + 1, now.getTime(), now)));
  }

  private updateSalience(row: Row, usageCount: number, lastAccessedAt: number | null, now: Date): MemoryRecord {
    const current = memoryFromRow({ ...row, usageCount, lastAccessedAt });
    const salience = memorySalience(current, now);
    this.db.prepare('UPDATE oracle_memories SET usage_count = ?, last_accessed_at = ?, tier = ?, heat_score = ? WHERE id = ?')
      .run(usageCount, lastAccessedAt, salience.tier, salience.heatScore, row.id);
    return { ...current, tier: salience.tier, heatScore: salience.heatScore, usageCount };
  }
}

const normalizeOptions = (options: RecallOptions | string | number): RecallOptions =>
  typeof options === 'string' || typeof options === 'number' ? { asOf: options } : options;

const notSuperseded = (): Where => ({ sql: 'superseded_at IS NULL', params: [] });

function asOfWhere(asOf: number | undefined): Where | undefined {
  if (!asOf) return undefined;
  return { sql: 'coalesce(valid_from, created_at) <= ? and (valid_to is null or valid_to > ?)', params: [asOf, asOf] };
}

function searchWhere(query: string): Where | undefined {
  if (!query) return undefined;
  const like = `%${query}%`;
  return { sql: '(content LIKE ? OR title LIKE ? OR tags LIKE ? OR source LIKE ?)', params: [like, like, like, like] };
}

function combine(...clauses: Array<Where | undefined>): Where {
  const present = clauses.filter((clause): clause is Where => Boolean(clause));
  return { sql: present.length ? `WHERE ${present.map((c) => c.sql).join(' AND ')}` : '', params: present.flatMap((c) => c.params) };
}

const cleanTags = (tags: string[] = []): string[] => tags.map((tag) => tag.trim()).filter(Boolean);

export function parseValidTime(value: string | number | null | undefined): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const ms = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isSafeInteger(ms) || ms <= 0) throw new Error('invalid valid-time timestamp');
  return ms;
}

export function tagsFrom(value: string): string[] {
  try { const parsed = JSON.parse(value); if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean); } catch {}
  return [];
}

const iso = (value: number | null): string | undefined => (value ? new Date(value).toISOString() : undefined);

function memoryFromRow(row: Row): MemoryRecord {
  return {
    id: row.id, tenantId: row.tenantId, content: row.content, title: row.title ?? undefined,
    tags: tagsFrom(row.tags), source: row.source ?? undefined, tier: normalizeMemoryTier(row.tier),
    heatScore: Number(row.heatScore ?? 0), usageCount: Math.max(0, Number(row.usageCount ?? 0)),
    lastAccessedAt: iso(row.lastAccessedAt), validFrom: iso(row.validFrom), validTo: iso(row.validTo), validUntil: iso(row.validTo),
    supersededBy: row.supersededBy ?? undefined, supersededAt: iso(row.supersededAt), supersededReason: row.supersededReason ?? undefined,
    createdAt: new Date(row.createdAt).toISOString(), updatedAt: new Date(row.updatedAt).toISOString(),
  };
}
