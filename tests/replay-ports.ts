// The answers of arra's real code, as recorded with the golden file, for the ports a test cannot build from a bare database.
// Entity signals and a supersede are looked up by their arguments; a supersede also does to database B what core did to A
// (the same two statements as src/tools/supersede.ts), and the replay then compares B with the rows recorded from A.
import type { Database } from 'bun:sqlite';
import type { Fakes } from './fake-host.ts';

export type Ports = {
  entities: Array<{ key: string; result: Array<[string, { score: number; matches: string[] }]> }>;
  supersede: Array<{ key: string; payload: Record<string, any>; isError: boolean }>;
  bump: string[][];
};
export type Entry = {
  req: { method: string; path: string; headers: Record<string, string>; body: unknown };
  tenant: string | null;
  /** core's tenant wrapper refused the headers (400) before any handler ran: the host's answer, not the plugin's. */
  refused: boolean;
  core: { status: number; text: string; type: string | null };
  ports: Ports | Record<string, never>;
};
export type Tape = { calls: Entry[]; snaps: Record<string, unknown> };

export function replayPorts(entry: Entry, db: Database): Fakes {
  const ports = entry.ports as Ports;
  const tenant = entry.tenant ?? null;
  return {
    entities: async (ids, query) => {
      const hit = ports.entities.find((e) => e.key === JSON.stringify([ids, query, tenant]));
      if (!hit) throw new Error(`entity signals asked for something the golden file has no answer for: ${JSON.stringify([ids, query, tenant])}`);
      return new Map(hit.result);
    },
    supersede: async (oldId, newId, reason) => {
      const hit = ports.supersede.find((e) => e.key === JSON.stringify([oldId, newId, reason ?? null, tenant]));
      if (!hit) throw new Error(`supersede called with something the golden file has no answer for: ${JSON.stringify([oldId, newId, reason ?? null, tenant])}`);
      if (hit.isError) throw new Error(JSON.stringify(hit.payload, null, 2));
      if (!hit.payload.unchanged) {
        const old = db.query('SELECT id, type, source_file AS sourceFile, project FROM oracle_documents WHERE id = ?').get(oldId) as any;
        const next = db.query('SELECT source_file AS sourceFile FROM oracle_documents WHERE id = ?').get(newId) as any;
        const now = Date.parse(hit.payload.superseded_at);
        db.query('UPDATE oracle_documents SET superseded_by = ?, superseded_at = ?, superseded_reason = ? WHERE id = ?').run(newId, now, reason ?? null, oldId);
        db.query('INSERT INTO supersede_log (old_path, old_id, old_type, new_path, new_id, reason, superseded_at, superseded_by, project) VALUES (?,?,?,?,?,?,?,?,?)')
          .run(old.sourceFile, oldId, old.type, next.sourceFile, newId, reason ?? null, now, 'mcp', old.project);
      }
      return hit.payload;
    },
    bumpUsage: async (ids) => ids.length,
  };
}
