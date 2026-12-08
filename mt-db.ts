// mt-db.ts: the database of memory-tiers is `ctx.host.db` (arra's own connection), seen through the small `prepare(sql).get/all/run`
// shape the store and the review were written against. Reads go through host.db.all / get (which arra runs with query_only on),
// writes through host.db.run (which arra checks against the tables the plugin owns: oracle_memories). Nothing else opens a file.
import type { HostDb, PluginHost } from './plugin-sdk.d.ts';
import { portMissing } from './mt-host.ts';

export interface Stmt<T = any> {
  all(...params: any[]): T[];
  get(...params: any[]): T | null;
  /** A write: a statement that changes rows must end here, never in all() or get(). */
  run(...params: any[]): { changes: number };
}
export interface Db {
  prepare<T = any, P extends unknown[] = any[]>(sql: string): Stmt<T>;
  query<T = any, P extends unknown[] = any[]>(sql: string): Stmt<T>;
  /** Synchronous: the callback must not await. */
  transaction<T>(fn: () => T): T;
}

export function hostDb(db: HostDb): Db {
  const statement = (sql: string): Stmt => ({
    all: (...params) => db.all(sql, params),
    get: (...params) => db.get(sql, params),
    run: (...params) => db.run(sql, params),
  });
  return { prepare: statement, query: statement, transaction: (fn) => db.transaction(() => fn()) };
}

/** The database of one request: `ctx.host.db`, or a 503 naming the member when plugin.json does not ask for it. */
export function dbOf(host: PluginHost | undefined): Db {
  if (!host?.db) throw portMissing('host.db');
  return hostDb(host.db);
}
