// Parity harness: what arra's own memory routes (src/routes/memory, until phase B removes them) answered, and what this plugin answers.
// Two modes, one test file. MT_RECORD=1 (needs an arra checkout: ARRA_CORE_DIR, default a sibling arra-oracle-v3) runs core's routes live
// on database A, plays every request to the plugin as well (on B, a VACUUM INTO copy of A taken after seeding, behind a fake `ctx.host`
// whose ports run core's real code: entity signals, supersede), and writes core's answers to tests/golden/<name>.json. Without it the
// answers are read back from that file, so parity survives the removal of core's copy. The tape is sequential: request n of a run is
// entry n of the file, and a request that differs from the recorded one fails with both printed. Time is frozen (setSystemTime).
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setSystemTime } from 'bun:test';
import * as plugin from '../index.ts';
import { setHost } from '../mt-host.ts';
import { CORE, core, root } from './core.ts';
import { fakeHost, type Fakes } from './fake-host.ts';
import { replayPorts, type Entry, type Ports, type Tape } from './replay-ports.ts';

export const NOW = new Date('2026-12-08T04:30:00Z');
export const manifest = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
export const RECORD = process.env.MT_RECORD === '1';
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
  async deleteDocuments() {}
}

/** The tables of core's the seeds write and the plugin reads; their DDL goes into the golden file. */
const CORE_TABLES = ['oracle_documents', 'oracle_fts', 'oracle_document_content', 'oracle_entity_links', 'supersede_log', 'audit_log'];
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

const norm = (t: string) => t.replace(/(mem_[0-9a-z]+_)[0-9a-f]{8}/g, '$1XXXXXXXX').replace(/"correlationId":"[^"]*"/g, '"correlationId":"C"');
const kind = (r: Response) => r.headers.get('content-type')?.replace(/;\s*charset=utf-8/i, '') ?? null;
type Init = { method?: string; body?: unknown; headers?: Record<string, string> };

export async function makeHarness(name: string, seed: (db: Database) => void, canned: Record<string, VectorResult> = {}) {
  const tapePath = join(root, 'tests/golden', `${name}.json`);
  if (!RECORD && !existsSync(tapePath)) throw new Error(`no golden file ${tapePath}: record it with MT_RECORD=1 and an arra checkout that still has src/routes/memory`);
  if (RECORD && !CORE) throw new Error('MT_RECORD=1 needs an arra checkout with src/routes/memory (ARRA_CORE_DIR)');
  const tape: Tape = RECORD ? { calls: [], snaps: {} } : JSON.parse(readFileSync(tapePath, 'utf8'));
  const dir = mkdtempSync(join(tmpdir(), 'mt-parity-'));
  const pathA = join(dir, 'a.db'), pathB = join(dir, 'b.db');
  const saved = process.env.ORACLE_DB_PATH;
  let dbA: Database | undefined, coreFetch: ((r: Request) => Response | Promise<Response>) | undefined, live: any;
  const storeA = new FakeStore(canned), storeB = new FakeStore(canned);
  const coreReinforced: string[][] = [], pluginReinforced: string[][] = [];
  let dbB: Database;

  if (RECORD) {
    process.env.ORACLE_DB_PATH = pathA;
    dbA = (await core('src/db/index.ts')).sqlite as Database;
    seed(dbA);
    tape.snaps.ddl = dbA.query(`SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND type IN ('table') AND name IN (${CORE_TABLES.map((t) => `'${t}'`).join(',')})`).all().map((r: any) => r.sql);
    dbA.exec(`VACUUM INTO '${pathB}'`);
    dbB = new Database(pathB);
    const { createRoutes } = await core('src/routes/memory/routes.gen.ts');
    const { VectorMemoryIndex } = await core('src/routes/memory/vector.ts');
    const { Elysia } = await core('node_modules/elysia');
    const { createErrorMiddleware } = await core('src/middleware/errors.ts');
    const { createResponseFormatMiddleware } = await core('src/middleware/response-format.ts');
    const { createTenantFetch, tenantIdFor, runWithTenant } = await core('src/middleware/tenant.ts');
    const routes = createRoutes({ vectorIndex: new VectorMemoryIndex(async () => storeA), models: () => MODELS, connect: async () => storeA, reinforce: (ids: string[]) => { coreReinforced.push(ids); } });
    const app = new Elysia().use(createErrorMiddleware(() => {})).use(createResponseFormatMiddleware()).use(routes);
    coreFetch = createTenantFetch((r: Request) => app.handle(r));
    const { entitySignalsForCandidates } = await core('src/search/entity-ranking.ts');
    const { augmentQueryWithAcronyms } = await core('src/search/acronyms.ts');
    const { runSupersede } = await core('src/tools/supersede.ts');
    const schema = await core('src/db/schema.ts');
    const { drizzle } = await import(join(CORE!, 'node_modules/drizzle-orm/bun-sqlite'));
    live = { tenantIdFor, runWithTenant, entitySignalsForCandidates, augmentQueryWithAcronyms, runSupersede, schema, drizzle };
  } else {
    // The tables of core's that the plugin reads are rebuilt from the DDL recorded with the answers, then seeded like database A was.
    dbB = new Database(pathB);
    for (const ddl of tape.snaps.ddl as string[]) dbB.exec(ddl);
    dbB.exec(readFileSync(join(root, 'migrations/0000_adopt.sql'), 'utf8').split('--> statement-breakpoint').join(''));
    seed(dbB);
  }
  setHost(null);
  setSystemTime(NOW);
  let n = 0;

  /** The same request to core (live or recorded) and to the plugin handler plugin.json names, on database B. */
  async function both(path: string, init: Init = {}) {
    const method = init.method ?? 'GET';
    const make = () => new Request(`http://local${path}`, { method, headers: { 'content-type': 'application/json', ...(init.headers ?? {}) }, body: init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body) });
    const req = { method, path, headers: init.headers ?? {}, body: init.body ?? null };
    const url = new URL(make().url);
    const route = manifest.apiRoutes.find((r: any) => r.methods.includes(method) && pathParams(r.path, url.pathname));
    if (!route) throw new Error(`no plugin route for ${method} ${url.pathname}`);
    let entry: Entry;
    if (RECORD) {
      const c = await coreFetch!(make());
      let tenant: string | null = null, refused = false;
      try { tenant = live.tenantIdFor(make()) ?? null; } catch { refused = true; }
      entry = { req, tenant, refused, core: { status: c.status, text: norm(await c.text()), type: kind(c) }, ports: { entities: [], supersede: [], bump: [] } };
      tape.calls.push(entry);
    } else {
      entry = tape.calls[n]!;
      if (!entry || JSON.stringify(entry.req) !== JSON.stringify(req)) throw new Error(`request ${n} differs from the golden file ${name}.json:\nrecorded ${JSON.stringify(entry?.req)}\nnow      ${JSON.stringify(req)}`);
    }
    n += 1;
    if (entry.refused) return { core: entry.core, plugin: entry.core, hostRefused: true }; // core's tenant wrapper answers this before any handler runs
    const fakes: Fakes = { tenant: entry.tenant ?? undefined, audit: true, vector: { models: MODELS, store: () => storeB as any }, ...(RECORD ? recordPorts(entry) : replayPorts(entry, dbB)),
      bumpUsage: async (ids) => { pluginReinforced.push(ids); return ids.length; } };
    const answer = await (plugin as any)[route.handler]({
      source: 'api', plugin: 'memory-tiers', request: make(), query: Object.fromEntries(url.searchParams), params: pathParams(route.path, url.pathname),
      body: init.body === undefined ? undefined : typeof init.body === 'string' ? JSON.parse(init.body) : init.body, config: {}, host: fakeHost(dbB, fakes),
    }) as Response;
    return { core: entry.core, plugin: { status: answer.status, text: norm(await answer.text()), type: kind(answer) }, hostRefused: false };
  }

  /** core's real code behind the fake host's ports, on database B; every call is written to the tape. */
  function recordPorts(entry: Entry): Fakes {
    const tenant = entry.tenant ?? undefined;
    const drizzleB = live.drizzle(dbB, { schema: live.schema });
    return {
      entities: async (ids, q) => {
        const result = live.runWithTenant(tenant, () => live.entitySignalsForCandidates(dbB, ids, live.augmentQueryWithAcronyms(q), tenant)) as Map<string, any>;
        (entry.ports as Ports).entities.push({ key: JSON.stringify([ids, q, tenant ?? null]), result: [...result] });
        return result;
      },
      supersede: async (oldId, newId, reason) => {
        const out = live.runWithTenant(tenant, () => live.runSupersede(drizzleB, { oldId, newId, reason }));
        (entry.ports as Ports).supersede.push({ key: JSON.stringify([oldId, newId, reason ?? null, tenant ?? null]), payload: out.payload, isError: !!out.isError });
        if (out.isError) throw new Error(JSON.stringify(out.payload, null, 2));
        return out.payload;
      },
    };
  }

  /** A value taken from database A / core's side: computed and recorded in a record run, read back from the file in a replay. */
  const snap = <T>(key: string, fn: (db: Database) => T): T => {
    if (RECORD) { tape.snaps[key] = JSON.parse(JSON.stringify(fn(dbA!) ?? null)); }
    return tape.snaps[key] as T;
  };

  const stop = () => {
    setSystemTime();
    setHost(null);
    if (RECORD) writeFileSync(tapePath, `{"calls": [\n${tape.calls.map((c) => JSON.stringify(c)).join(',\n')}\n],\n"snaps": ${JSON.stringify(tape.snaps)}\n}\n`);
    dbB.close();
    if (saved === undefined) delete process.env.ORACLE_DB_PATH; else process.env.ORACLE_DB_PATH = saved;
    rmSync(dir, { recursive: true, force: true });
  };
  return { both, snap, dbB, storeB, storeA, pluginReinforced, coreReinforced, stop, tape };
}
