// What arra's loader (src/plugins/unified-loader.ts) needs from this plugin, and what it does with it: every handler plugin.json
// names is an export of index.ts; the db block is accepted and the table adopted in place (rows stay); the 14 paths answer
// through the loader's own route mount with the context the loader builds. Skips without an arra checkout.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as plugin from '../index.ts';
import { manifest } from './harness.ts';
import { SKIP, core, installInto, CORE } from './core.ts';

describe('plugin.json against index.ts', () => {
  test('every handler an apiRoute names is an exported function, and nothing else is exported', () => {
    const names = [...new Set(manifest.apiRoutes.map((r: any) => r.handler))].sort();
    expect(names).toEqual(['approve', 'closeout', 'fanout', 'morningTape', 'pending', 'recall', 'reject', 'save', 'search', 'stats', 'tiers']);
    expect(Object.keys(plugin).sort()).toEqual(names as string[]);
    expect('default' in plugin).toBe(false);
  });

  test('the 14 routes are core\'s 14 (routes.gen.ts), method and path', () => {
    const specs = manifest.apiRoutes.map((r: any) => `${r.methods.join(',')} ${r.path}`).sort();
    expect(specs).toEqual([
      'GET /api/memory/consolidation/pending', 'GET /api/memory/consolidation/suggestions', 'GET /api/memory/fanout', 'GET /api/memory/morning-tape',
      'GET /api/memory/recall', 'GET /api/memory/search', 'GET /api/memory/stats', 'GET /api/memory/tiers',
      'POST /api/memory/closeout', 'POST /api/memory/consolidation/:id/approve', 'POST /api/memory/consolidation/:id/reject',
      'POST /api/memory/consolidation/suggestions/:id/approve', 'POST /api/memory/consolidation/suggestions/:id/reject', 'POST /api/memory/save',
    ].sort());
  });

  test('name, tier, the adopted table, no MCP tool, no page, no menu (the pages and the Tiers row stay in core in phase A)', () => {
    expect(manifest).toMatchObject({ name: 'memory-tiers', tier: 'standard', entry: './index.ts' });
    expect(manifest.db).toEqual({ migrations: './migrations', tables: ['oracle_memories'], adopts: ['oracle_memories'] });
    for (const k of ['mcpTools', 'pages', 'ui', 'menu', 'cliSubcommands', 'lifecycle']) expect(manifest[k]).toBeUndefined();
  });
});

describe.skipIf(SKIP)('through arra\'s loader', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mt-loader-'));
  const saved = process.env.ORACLE_DB_PATH;
  let app: { handle: (r: Request) => Response | Promise<Response> };
  let sqlite: any;
  let statuses: any[];
  beforeAll(async () => {
    process.env.ORACLE_DB_PATH = join(dir, 'oracle.db');
    sqlite = (await core('src/db/index.ts')).sqlite;
    const now = Date.now();
    sqlite.prepare('INSERT INTO oracle_memories (id, content, tags, created_at, updated_at) VALUES (?,?,?,?,?)').run('mem_before', 'a row that was there first', '[]', now, now);
    const { loadUnifiedPlugins } = await core('src/plugins/unified-loader.ts');
    const { createUnifiedPluginRouteMount, createUnifiedRuntimeRef } = await core('src/plugins/runtime-routes.ts');
    const { Elysia } = await import(join(CORE!, 'node_modules/elysia'));
    const runtime = await loadUnifiedPlugins({ dirs: [installInto(join(dir, 'plugins'))], db: { sqlite, migrate: true }, warn: () => {} });
    await runtime.init();
    statuses = runtime.pluginStatuses();
    app = new Elysia().use(createUnifiedPluginRouteMount(createUnifiedRuntimeRef(runtime)));
  });
  afterAll(() => { if (saved === undefined) delete process.env.ORACLE_DB_PATH; else process.env.ORACLE_DB_PATH = saved; rmSync(dir, { recursive: true, force: true }); });

  const ask = async (path: string, init: RequestInit = {}) => {
    const res = await app.handle(new Request(`http://local${path}`, { headers: { 'content-type': 'application/json' }, ...init }));
    return { status: res.status, body: await res.json() as any };
  };

  test('the plugin loads ok, adopts oracle_memories in place (the row stays) and owns it afterwards', () => {
    expect(statuses).toEqual([{ name: 'memory-tiers', status: 'ok' }]);
    expect(sqlite.prepare('SELECT table_name, plugin FROM plugin_tables WHERE table_name = ?').all('oracle_memories')).toEqual([{ table_name: 'oracle_memories', plugin: 'memory-tiers' }]);
    expect(sqlite.prepare('SELECT id FROM oracle_memories').all()).toEqual([{ id: 'mem_before' }]);
  });

  test('POST save then GET recall, tiers, stats and morning-tape answer through the loader (params, query, body arrive)', async () => {
    const saved = await ask('/api/memory/save', { method: 'POST', body: JSON.stringify({ content: 'loader round trip', tags: ['x'] }) });
    expect(saved.status).toBe(200);
    expect(saved.body.memory.content).toBe('loader round trip');
    expect(saved.body.vector.indexed).toBe(false); // phase A: no vector port, said plainly
    const recall = await ask('/api/memory/recall?q=round%20trip');
    expect(recall.body.items.map((i: any) => i.content)).toEqual(['loader round trip']);
    expect((await ask('/api/memory/tiers')).body.total).toBe(2);
    expect((await ask('/api/memory/stats')).body.total).toBe(2);
    expect((await ask('/api/memory/morning-tape?limit=2')).body.memoryCount).toBe(2);
  });

  test('routes that need a missing host port say so (503), never an empty 200; the review routes answer', async () => {
    expect((await ask('/api/memory/search?q=x')).status).toBe(503);
    const fan = await ask('/api/memory/fanout?q=x');
    expect(fan.status).toBe(503);
    expect(fan.body.error).toContain('host.vector');
    expect((await ask('/api/memory/consolidation/pending')).body.total).toBe(0);
    const approve = await ask('/api/memory/consolidation/a-%3Eb/approve', { method: 'POST', body: '{}' });
    expect(approve.status).toBe(404); // unknown suggestion: not found comes before the port is needed
  });
});
