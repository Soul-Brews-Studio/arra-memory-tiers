// The migration is core's table, not a new one: same columns, same indexes, rows kept on a second run.
import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SKIP, core } from './core.ts';
import { ADOPT_SQL } from './helpers.ts';

const apply = (db: Database) => db.exec(ADOPT_SQL.split('--> statement-breakpoint').join(''));
const shape = (db: Database) => ({
  columns: db.query("PRAGMA table_info('oracle_memories')").all().map((c: any) => [c.name, c.type, c.notnull, c.dflt_value, c.pk]).sort(),
  indexes: db.query("PRAGMA index_list('oracle_memories')").all().filter((i: any) => i.origin === 'c')
    .map((i: any) => [i.name, db.query(`PRAGMA index_info('${i.name}')`).all().map((c: any) => c.name)]).sort(),
});

describe('migrations/0000_adopt.sql', () => {
  test('is IF NOT EXISTS all through: a second run changes nothing and keeps the rows', () => {
    const db = new Database(':memory:');
    apply(db);
    db.prepare('INSERT INTO oracle_memories (id, content, created_at, updated_at) VALUES (?,?,?,?)').run('m1', 'kept', 1, 1);
    const before = shape(db);
    apply(db);
    expect(shape(db)).toEqual(before);
    expect(db.query('SELECT id FROM oracle_memories').all()).toEqual([{ id: 'm1' }]);
  });

  test('17 columns and 8 indexes, and no statement outside oracle_memories (the plugin owns that table only)', () => {
    const db = new Database(':memory:');
    apply(db);
    const s = shape(db);
    expect(s.columns.length).toBe(17);
    expect(s.indexes.length).toBe(8);
    expect(ADOPT_SQL.replace(/^--.*$/gm, '')).not.toMatch(/oracle_entity_links|oracle_documents|drop\s+table|rename\s+to/i);
  });

  test.skipIf(SKIP)('gives the same table as arra\'s own migrations 0021..0037 (columns, types, defaults, indexes)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mt-schema-'));
    const saved = process.env.ORACLE_DB_PATH;
    process.env.ORACLE_DB_PATH = join(dir, 'core.db');
    try {
      const coreDb: Database = (await core('src/db/index.ts')).sqlite;
      const mine = new Database(':memory:');
      apply(mine);
      expect(shape(mine)).toEqual(shape(coreDb));
    } finally {
      if (saved === undefined) delete process.env.ORACLE_DB_PATH; else process.env.ORACLE_DB_PATH = saved;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
