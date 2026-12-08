// A throwaway database built from the plugin's own migration, and a handler called the way the loader calls it.
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { root } from './core.ts';
import { fakeHost, type Fakes } from './fake-host.ts';

export const ADOPT_SQL = readFileSync(join(root, 'migrations/0000_adopt.sql'), 'utf8');

/** A database with oracle_memories from migrations/0000_adopt.sql (and a bare audit_log), in a temp folder. */
export function tempDb(): { db: Database; path: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'mt-test-'));
  const path = join(dir, 'oracle.db');
  const db = new Database(path);
  db.exec(ADOPT_SQL.split('--> statement-breakpoint').join(''));
  db.exec('CREATE TABLE audit_log (id integer PRIMARY KEY AUTOINCREMENT NOT NULL, who text NOT NULL, what text NOT NULL, "when" integer NOT NULL, request_id text)');
  return { db, path, done: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

type Init = { method?: string; body?: unknown; headers?: Record<string, string>; params?: Record<string, string> };

/** ctx the way the loader builds it (unified-loader.ts apiRoute), with a fake `ctx.host` over `db`. The tenant is the X-Oracle-Tenant header, as core's wrapper resolves it. */
export function ctx(db: Database | null, path: string, init: Init = {}, fakes: Fakes = {}) {
  const url = new URL(`http://local${path}`);
  const headers = { 'content-type': 'application/json', ...(init.headers ?? {}) };
  const request = new Request(url.href, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  const tenant = fakes.tenant ?? request.headers.get('x-oracle-tenant') ?? undefined;
  return {
    source: 'api', plugin: 'memory-tiers', request, query: Object.fromEntries(url.searchParams), params: init.params ?? {}, body: init.body, config: {},
    host: fakeHost(db, { audit: true, ...fakes, tenant }),
  };
}

export const read = async (r: Response) => ({ status: r.status, body: JSON.parse(await r.text()) as any });
