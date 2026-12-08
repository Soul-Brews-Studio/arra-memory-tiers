// Parity harness: core's own memory routes (src/routes/memory, still in arra until phase B) and this plugin answer the same requests.
// Core is frozen to database A at import (its config reads ORACLE_DB_PATH once); the plugin reads the env per call, so it runs
// on B, a VACUUM INTO copy of A taken after seeding. Both then receive the same requests in the same order, so rows and
// counters stay equal. Time is frozen (setSystemTime). Ports (vector, entity links, supersede) are plugged with core's real
// code on each side's own database, so a difference can only come from the plugin's logic, not from the plumbing.
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setSystemTime } from 'bun:test';
import * as plugin from '../index.ts';
import { setHost } from '../mt-host.ts';
import { CORE, core, root } from './core.ts';

export const NOW = new Date('2026-12-08T04:30:00Z');
export const manifest = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
type Fetch = (r: Request) => Response | Promise<Response>;
export type VectorResult = { ids: string[]; documents: string[]; metadatas: Array<Record<string, unknown>>; distances: number[] };

/** A vector store that answers from a table of canned results (by query text), and remembers what was added and asked. */
export class FakeStore {
  added: any[] = [];
  asked: Array<{ q: string; limit: number; where?: unknown }> = [];
  constructor(private canned: Record<string, VectorResult> = {}) {}
  async addDocuments(docs: any[]) { this.added.push(...docs); }
  async query(q: string, limit: number, where?: unknown): Promise<VectorResult> {
    this.asked.push({ q, limit, where });
    return this.canned[q] ?? { ids: [], documents: [], metadatas: [], distances: [] };
  }
}

export const MODELS = { alpha: { collection: 'alpha_docs', model: 'alpha-embed' }, beta: { collection: 'beta_docs', model: 'beta-embed' } };

export function pathParams(pattern: string, pathname: string): Record<string, string> | null {
  const a = pattern.split('/'), b = pathname.split('/');
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) params[a[i].slice(1)] = (() => { try { return decodeURIComponent(b[i]); } catch { return null as any; } })(); // Elysia hands a route null for a parameter it cannot decode
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

export async function makeHarness(seed: (db: Database) => void, canned: { a?: Record<string, VectorResult>; b?: Record<string, VectorResult> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mt-parity-'));
  const pathA = join(dir, 'a.db'), pathB = join(dir, 'b.db');
  const saved = { db: process.env.ORACLE_DB_PATH, tenantKeys: process.env.ORACLE_TENANT_API_KEYS };
  process.env.ORACLE_DB_PATH = pathA;
  const idx = await core('src/db/index.ts');
  const dbA: Database = idx.sqlite;
  seed(dbA);
  dbA.exec(`VACUUM INTO '${pathB}'`);
  const dbB = new Database(pathB);
  const storeA = new FakeStore(canned.a), storeB = new FakeStore(canned.b ?? canned.a);

  const { createRoutes } = await core('src/routes/memory/routes.gen.ts');
  const { VectorMemoryIndex } = await core('src/routes/memory/vector.ts');
  const { Elysia } = await core('node_modules/elysia');
  const { createErrorMiddleware } = await core('src/middleware/errors.ts');
  const { createResponseFormatMiddleware } = await core('src/middleware/response-format.ts');
  const { createTenantFetch } = await core('src/middleware/tenant.ts');
  const coreReinforced: string[][] = [], pluginReinforced: string[][] = [];
  const routes = createRoutes({
    vectorIndex: new VectorMemoryIndex(async () => storeA), models: () => MODELS, connect: async () => storeA,
    reinforce: (ids: string[]) => { coreReinforced.push(ids); },
  });
  const app = new Elysia().use(createErrorMiddleware(() => {})).use(createResponseFormatMiddleware()).use(routes);
  const coreFetch: Fetch = createTenantFetch((r: Request) => app.handle(r));

  // The plugin's ports: core's real code, on database B.
  const { entitySignalsForCandidates } = await core('src/search/entity-ranking.ts');
  const { augmentQueryWithAcronyms } = await core('src/search/acronyms.ts');
  const { runSupersede } = await core('src/tools/supersede.ts');
  const { runWithTenant } = await core('src/middleware/tenant.ts');
  const schema = await core('src/db/schema.ts');
  const { drizzle } = await import(join(CORE!, 'node_modules/drizzle-orm/bun-sqlite'));
  const drizzleB = drizzle(dbB, { schema });
  const host = {
    vector: { models: () => MODELS as Record<string, unknown>, connect: async () => storeB },
    entitySignals: (ids: string[], q: string, tenant?: string) => runWithTenant(tenant, () => entitySignalsForCandidates(dbB, ids, augmentQueryWithAcronyms(q), tenant)),
    supersede: (req: any, tenant: string) => runWithTenant(tenant, () => runSupersede(drizzleB, req)),
    reinforce: (ids: string[]) => { pluginReinforced.push(ids); },
  };
  setHost(host);
  setSystemTime(NOW);

  /** The same request to core (wrapped as the server wraps it) and to the plugin handler plugin.json names (on database B). */
  async function both(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
    const make = () => new Request(`http://local${path}`, {
      method: init.method ?? 'GET', headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
      body: init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body),
    });
    const c = await coreFetch(make());
    const url = new URL(make().url);
    const route = manifest.apiRoutes.find((r: any) => r.methods.includes(init.method ?? 'GET') && pathParams(r.path, url.pathname));
    if (!route) throw new Error(`no plugin route for ${init.method ?? 'GET'} ${url.pathname}`);
    const request = make();
    process.env.ORACLE_DB_PATH = pathB;
    const p = await (plugin as any)[route.handler]({
      source: 'api', plugin: 'memory-tiers', request, query: Object.fromEntries(url.searchParams), params: pathParams(route.path, url.pathname),
      body: init.body === undefined ? undefined : typeof init.body === 'string' ? JSON.parse(init.body) : init.body, config: {},
    });
    process.env.ORACLE_DB_PATH = pathA;
    const norm = (t: string) => t.replace(/(mem_[0-9a-z]+_)[0-9a-f]{8}/g, '$1XXXXXXXX').replace(/"correlationId":"[^"]*"/g, '"correlationId":"C"');
    const ct = (r: Response) => r.headers.get('content-type')?.replace(/;\s*charset=utf-8/i, '');
    return {
      core: { status: c.status, text: norm(await c.text()), type: ct(c) },
      plugin: { status: p.status, text: norm(await p.text()), type: ct(p) },
    };
  }

  const stop = () => {
    setSystemTime();
    setHost(null);
    dbB.close();
    for (const [k, v] of [['ORACLE_DB_PATH', saved.db], ['ORACLE_TENANT_API_KEYS', saved.tenantKeys]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(dir, { recursive: true, force: true });
  };
  return { both, dbA, dbB, storeA, storeB, host, coreReinforced, pluginReinforced, stop, pathA, pathB };
}
