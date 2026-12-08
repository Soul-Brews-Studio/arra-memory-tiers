// A `ctx.host` for tests, built over a bun:sqlite database, with the rules of arra's own members that matter to this plugin:
// host.db reads run with query_only on (a write through all()/get() fails, as it does in arra), a write may touch only the tables
// the plugin owns (oracle_memories), `transaction` is synchronous, and host.audit writes `who` = plugin:memory-tiers.
// What arra's real host gives that a test cannot build from a bare database (the embedder, entity links, supersede) is a field of `Fakes`.
import { Database } from 'bun:sqlite';
import type { HostDb, HostEntitySignal, HostVector, HostVectorStore, PluginHost } from '../plugin-sdk.d.ts';
import type { Db } from '../mt-db.ts';

export const OWNED = ['oracle_memories'];
const WRITE = /\b(?:insert\s+(?:or\s+\w+\s+)?into|update|delete\s+from|replace\s+into)\s+["`]?(\w+)/gi;

function assertOwned(sql: string): void {
  for (const match of sql.matchAll(WRITE)) {
    if (!OWNED.includes(match[1])) throw new Error(`plugin memory-tiers owns no table "${match[1]}": a write to it is refused`);
  }
}

export function fakeDb(db: Database, writes = true): HostDb {
  const read = <T>(sql: string, fn: () => T): T => {
    db.exec('PRAGMA query_only = ON');
    try { return fn(); } finally { db.exec('PRAGMA query_only = OFF'); }
  };
  const host: HostDb = {
    all: <T>(sql: string, params: unknown[] = []) => read(sql, () => db.query(sql).all(...(params as any[])) as T[]),
    get: <T>(sql: string, params: unknown[] = []) => read(sql, () => (db.query(sql).get(...(params as any[])) ?? null) as T | null),
    run: (sql, params = []) => {
      if (!writes) throw new Error('plugin memory-tiers cannot write');
      assertOwned(sql);
      return db.query(sql).run(...(params as any[])) as any;
    },
    transaction: <T>(fn: (inner: HostDb) => T): T => {
      db.exec('BEGIN');
      try {
        const out = fn(host);
        if (out instanceof Promise) throw new Error('host.db.transaction is synchronous: the callback must not await');
        db.exec('COMMIT');
        return out;
      } catch (error) { try { db.exec('ROLLBACK'); } catch { /* already */ } throw error; }
    },
  };
  return host;
}

/** The `prepare(sql).get/all/run` shape of mt-db.ts straight over a bun database: for unit tests of the store that need no host. */
export function bunDb(db: Database): Db {
  const statement = (sql: string) => ({ all: (...p: any[]) => db.query(sql).all(...p), get: (...p: any[]) => db.query(sql).get(...p) ?? null, run: (...p: any[]) => db.query(sql).run(...p) });
  return { prepare: statement, query: statement, transaction: (fn) => db.transaction(fn)() };
}

export type Fakes = {
  tenant?: string;
  /** host.vector as a test wants it; omitted = the plugin did not ask for it. */
  vector?: { models: Record<string, { collection: string; model: string }>; store: (key: string) => HostVectorStore };
  entities?: (ids: string[], query: string, opts?: { tenant?: string | null }) => Promise<Map<string, HostEntitySignal>> | Map<string, HostEntitySignal>;
  supersede?: (id: string, by: string, reason?: string) => Promise<unknown>;
  bumpUsage?: (ids: string[]) => Promise<number>;
  /** host.audit: true = write the row into audit_log as arra does. */
  audit?: boolean;
  /** host.llm: `available` and what ask answers. */
  llm?: { available: boolean; ask?: (prompt: any, opts?: { signal?: AbortSignal }) => Promise<unknown> };
  readOnlyDb?: boolean;
  /** host.health: the function the plugin contributed lands in `health.fn`. */
  health?: { fn?: () => unknown };
};

export function fakeHost(db: Database | null, o: Fakes = {}): PluginHost {
  const tenant = o.tenant;
  const host: PluginHost = {
    sdk: { version: '0.2.2', has: () => true },
    plugin: { name: 'memory-tiers', version: '0.2.0', dir: '/tmp/memory-tiers', dataDir: '/tmp/memory-tiers/data' },
    config: { get: () => ({}) },
    log: { info() {}, warn() {}, error() {} },
    tenant: {
      id: () => tenant ?? 'default', current: () => tenant,
      where: (alias = 'd') => (tenant ? { clause: `AND ${alias}.tenant_id = ?`, params: [tenant] } : { clause: '', params: [] }),
      dataPath: (path) => path,
    },
  };
  if (db) host.db = fakeDb(db, !o.readOnlyDb);
  if (o.vector) {
    const v = o.vector;
    host.vector = {
      models: async () => v.models,
      search: async (q, opts) => v.store(opts?.model ?? Object.keys(v.models)[0]).query(q, opts?.limit, opts?.where),
      embed: async () => [],
      connect: async (model) => v.store(model ?? 'bge-m3'),
    } satisfies HostVector;
  }
  if (o.health) { const h = o.health; host.health = { contribute: (fn) => { h.fn = fn; return () => { if (h.fn === fn) h.fn = undefined; }; } }; }
  if (o.llm) host.llm = { available: () => o.llm!.available, ask: async (prompt, opts) => o.llm!.ask!(prompt, opts) };
  if (o.entities) host.entities = { signals: async (ids, q, opts) => o.entities!(ids, q, opts), boost: async (h) => h };
  if (o.supersede || o.bumpUsage) {
    host.documents = {
      ...(o.supersede ? { supersede: o.supersede } : {}),
      ...(o.bumpUsage ? { bumpUsage: o.bumpUsage } : {}),
    };
  }
  if (o.audit && db) {
    host.audit = {
      write: async (event) => {
        const what = typeof event.what === 'string' ? event.what : JSON.stringify(event.what);
        const row = db.query('INSERT INTO audit_log (who, what, "when", request_id) VALUES (?, ?, ?, ?) RETURNING id').get('plugin:memory-tiers', what, Date.now(), event.requestId ?? null) as { id: number };
        return { id: row.id };
      },
    };
  }
  return host;
}
