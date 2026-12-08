// The rows both databases start with: memories of every tier and shape, a second tenant, documents with near-duplicates.
import type { Database } from 'bun:sqlite';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-08T04:30:00Z');

export function seedMemories(db: Database): void {
  const ins = db.prepare(`INSERT INTO oracle_memories (id, tenant_id, content, title, tags, source, valid_from, valid_to, superseded_by, superseded_at,
    superseded_reason, tier, heat_score, usage_count, last_accessed_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const row = (id: string, tenant: string, content: string, o: Partial<Record<string, any>> = {}) => ins.run(
    id, tenant, content, o.title ?? null, o.tags ?? '[]', o.source ?? null, o.from ?? null, o.to ?? null, o.by ?? null, o.at ?? null,
    o.reason ?? null, o.tier ?? 'warm', o.heat ?? 0, o.usage ?? 0, o.accessed ?? null, o.created ?? NOW - 3 * DAY, o.updated ?? NOW - 3 * DAY);
  row('mem_core1', 'default', 'Always read the morning tape before coding', { title: 'Wake rule', tags: '["wake","rule"]', source: 'session://a', tier: 'core', heat: 0.9, usage: 12, accessed: NOW - DAY, updated: NOW - 2 * DAY });
  row('mem_warm1', 'default', 'Deploy notes for the alpha channel', { title: 'Deploy', tags: '["deploy"]', tier: 'warm', heat: 0.4, usage: 3, accessed: NOW - 5 * DAY });
  row('mem_warm2', 'default', 'Unanchored scribble about deploy', { tier: 'warm', heat: 0.3, created: NOW - 90 * DAY, updated: NOW - 90 * DAY });
  row('mem_cold1', 'default', 'Old cold fact about retries', { tags: '["retries"]', tier: 'cold', heat: 0.05, created: NOW - 300 * DAY, updated: NOW - 300 * DAY });
  row('mem_valid1', 'default', 'Valid only during november', { title: 'November', from: Date.parse('2026-11-01T00:00:00Z'), to: Date.parse('2026-12-01T00:00:00Z'), source: 'plan', tier: 'warm', heat: 0.35 });
  row('mem_old1', 'default', 'Replaced fact about deploy', { by: 'mem_warm1', at: NOW - DAY, reason: 'newer', tier: 'warm', heat: 0.2 });
  row('mem_old2', 'default', 'Second link of the chain', { by: 'mem_old1', at: NOW - DAY, tier: 'cold', heat: 0.1 });
  row('mem_use10', 'default', 'Heavily used but long untouched', { tier: 'warm', heat: 0.3, usage: 10, created: NOW - 120 * DAY, updated: NOW - 120 * DAY, accessed: NOW - 120 * DAY });
  row('mem_use2', 'default', 'Used twice, long untouched', { tier: 'warm', heat: 0.3, usage: 2, created: NOW - 120 * DAY, updated: NOW - 120 * DAY, accessed: NOW - 120 * DAY });
  row('mem_t1a', 't1', 'Tenant one private deploy memory', { title: 'T1', tags: '["deploy"]', source: 'session://t1', tier: 'warm', heat: 0.5, usage: 2, accessed: NOW - 2 * DAY });
}

/** Documents for the consolidation scan: two near-duplicates of tenant default, one stranger, one duplicate in tenant t1. */
export function seedDocuments(db: Database): void {
  const text = (extra: string) => `Oracle consolidation duplicate detection compares tokens across documents carefully ${extra} sleep time review queue supersede`;
  const docs: Array<[string, string, string, string, number, string]> = [
    ['doc_a', 'default', 'learning', 'ψ/memory/learnings/a.md', NOW - 10 * DAY, text('alpha')],
    ['doc_b', 'default', 'learning', 'ψ/memory/learnings/b.md', NOW - 2 * DAY, text('alpha')],
    ['doc_c', 'default', 'learning', 'ψ/memory/learnings/c.md', NOW - DAY, 'Completely different words about gardening tomatoes watering schedule summer greenhouse'],
    ['doc_t1a', 't1', 'learning', 'ψ/t1/a.md', NOW - 9 * DAY, text('tenant')],
    ['doc_t1b', 't1', 'learning', 'ψ/t1/b.md', NOW - 3 * DAY, text('tenant')],
  ];
  const cols = db.query("PRAGMA table_info('oracle_documents')").all() as Array<{ name: string; notnull: number; dflt_value: unknown }>;
  const needed = cols.filter((c) => c.notnull && c.dflt_value === null).map((c) => c.name);
  for (const [id, tenant, type, file, at, content] of docs) {
    const values: Record<string, unknown> = { id, tenant_id: tenant, type, source_file: file, concepts: '["review","queue"]', created_at: at, updated_at: at, indexed_at: at, project: 'arra', created_by: 'tester' };
    for (const name of needed) if (!(name in values)) values[name] = name.endsWith('_at') ? at : '';
    const keys = Object.keys(values);
    db.prepare(`INSERT INTO oracle_documents (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...Object.values(values) as any[]);
    db.prepare('INSERT INTO oracle_fts (id, content, concepts) VALUES (?, ?, ?)').run(id, content, 'review queue');
  }
}

/** Entity links of two documents, for the entity signal of fanout (oracle_entity_links is search's table, not memory's). */
export function seedEntityLinks(db: Database): void {
  const now = NOW;
  for (const [doc, tenant] of [['doc_a', 'default'], ['doc_b', 'default'], ['doc_t1a', 't1']]) {
    for (const entity of ['consolidation', 'Supersede']) {
      const key = entity.toLowerCase();
      db.prepare('INSERT INTO oracle_entity_links (id, tenant_id, document_id, entity, entity_key, weight, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(`${tenant}:${doc}:${key}`, tenant, doc, entity, key, 1, now, now);
    }
  }
}

/** A vector answer for ids, with the metadata a memory or a document carries. */
export function hits(ids: string[], meta: (id: string, i: number) => Record<string, unknown>) {
  return { ids, documents: ids.map((id) => `${id} document text`), distances: ids.map((_, i) => i * 0.2), metadatas: ids.map((id, i) => meta(id, i)) };
}
