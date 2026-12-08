// The core tables the sleep passes read (oracle_documents, oracle_fts, ...), built from the DDL recorded with the golden files, so a
// test database has the columns arra really has. `addDoc` writes one live document with its FTS text, as core's indexer would.
import type { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './core.ts';

export function coreTables(db: Database): void {
  const { snaps } = JSON.parse(readFileSync(join(root, 'tests/golden/parity-review.json'), 'utf8'));
  for (const ddl of snaps.ddl as string[]) if (!/\baudit_log\b/.test(ddl.slice(0, 60))) db.exec(ddl);
}

export const CONTENT = 'Oracle memory consolidation uses vector similarity, human approval, supersede-not-delete, and no LLM.';

export function addDoc(db: Database, id: string, updatedAt: number, tenantId = 'tenant-a', content = CONTENT): void {
  const cols = db.query("PRAGMA table_info('oracle_documents')").all() as Array<{ name: string; notnull: number; dflt_value: unknown }>;
  const values: Record<string, unknown> = {
    id, tenant_id: tenantId, type: 'memory', source_file: `docs/${id}.md`, concepts: '["memory","consolidation"]', created_at: updatedAt - 1000,
    updated_at: updatedAt, indexed_at: updatedAt, usage_count: id.startsWith('new') ? 4 : 0,
  };
  for (const c of cols) if (c.notnull && c.dflt_value === null && !(c.name in values)) values[c.name] = c.name.endsWith('_at') ? updatedAt : '';
  const keys = Object.keys(values);
  db.prepare(`INSERT INTO oracle_documents (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...Object.values(values) as any[]);
  db.prepare('INSERT INTO oracle_fts (id, content, concepts) VALUES (?, ?, ?)').run(id, content, 'memory consolidation');
}
