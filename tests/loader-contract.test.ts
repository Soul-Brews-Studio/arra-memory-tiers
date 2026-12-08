// What arra's loader needs from this plugin, and what it does with it: every handler plugin.json names is an export of index.ts; the db
// block is accepted and the table adopted in place (rows stay); the 14 paths answer through the loader's own route mount with the real
// `ctx.host` (host.db, tenant, vector, entities, audit, documents). Only the embedding backend is a test's. Skips without an arra checkout.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as plugin from '../index.ts';
import { SKIP, core } from './core.ts';
import { manifest } from './harness.ts';
import { hits, seedDocuments, seedMemories } from './seed.ts';
import { startRealApp } from './real-app.ts';

describe('plugin.json against index.ts', () => {
  test('every handler an apiRoute names is an exported function, and nothing else is exported', () => {
    const names = [...new Set(manifest.apiRoutes.map((r: any) => r.handler))].sort();
    expect(names).toEqual(['approve', 'closeout', 'fanout', 'morningTape', 'pending', 'recall', 'reject', 'save', 'search', 'stats', 'tiers', 'worker']);
    expect(Object.keys(plugin).sort()).toEqual([...names, 'destroy', 'init'].sort()); // the two lifecycle handlers are exports too
    expect(manifest.lifecycle).toEqual({ init: 'init', destroy: 'destroy' });
    expect('default' in plugin).toBe(false);
  });

  test('the routes are core\'s 14 (routes.gen.ts), method and path, plus GET /worker (the worker status core kept in /api/health)', () => {
    const specs = manifest.apiRoutes.map((r: any) => `${r.methods.join(',')} ${r.path}`).sort();
    expect(specs).toEqual([
      'GET /api/memory/consolidation/pending', 'GET /api/memory/consolidation/suggestions', 'GET /api/memory/fanout', 'GET /api/memory/morning-tape',
      'GET /api/memory/recall', 'GET /api/memory/search', 'GET /api/memory/stats', 'GET /api/memory/tiers',
      'POST /api/memory/closeout', 'POST /api/memory/consolidation/:id/approve', 'POST /api/memory/consolidation/:id/reject',
      'POST /api/memory/consolidation/suggestions/:id/approve', 'POST /api/memory/consolidation/suggestions/:id/reject', 'POST /api/memory/save',
      'GET /api/memory/worker',
    ].sort());
  });

  test('name, tier, the adopted table, the host block, the measured timeouts; no MCP tool, no page, no menu (the pages stay in core)', () => {
    expect(manifest).toMatchObject({ name: 'memory-tiers', tier: 'standard', entry: './index.ts', sdk: '^0.2.5' });
    expect(manifest.db).toEqual({ migrations: './migrations', tables: ['oracle_memories'], adopts: ['oracle_memories'] });
    expect(manifest.host).toEqual({ needs: ['db', 'tenant', 'vector', 'entities', 'audit', 'llm', 'documents.supersede', 'documents.bumpUsage', 'health'], write: ['db', 'vector'] });
    const timeouts = Object.fromEntries(manifest.apiRoutes.filter((r: any) => r.timeoutMs).map((r: any) => [r.path, r.timeoutMs]));
    expect(timeouts).toEqual({
      '/api/memory/fanout': 30000, '/api/memory/search': 15000, '/api/memory/consolidation/pending': 15000, '/api/memory/consolidation/suggestions': 15000,
      '/api/memory/consolidation/:id/approve': 15000, '/api/memory/consolidation/:id/reject': 15000,
      '/api/memory/consolidation/suggestions/:id/approve': 15000, '/api/memory/consolidation/suggestions/:id/reject': 15000,
    });
    expect(manifest.config).toEqual({ worker: false, llm: false });
    for (const k of ['mcpTools', 'pages', 'ui', 'menu', 'cliSubcommands']) expect(manifest[k]).toBeUndefined();
  });
});

describe.skipIf(SKIP)('through arra\'s loader and host', () => {
  const canned = {
    'round trip': hits(['memory:mem_before'], () => ({ type: 'memory', memoryId: 'mem_before', tenant_id: 'default' })),
    'consolidation duplicate': hits(['doc_a', 'doc_b'], () => ({ type: 'learning', source_file: 'x.md' })),
  };
  let app: Awaited<ReturnType<typeof startRealApp>>;
  beforeAll(async () => {
    app = await startRealApp(canned as any);
    seedMemories(app.sqlite);
    seedDocuments(app.sqlite);
  });
  afterAll(() => app?.stop());
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => app.ask(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });

  test('the plugin loads ok, adopts oracle_memories in place (the rows stay) and owns it afterwards', () => {
    expect(app.statuses).toEqual([{ name: 'memory-tiers', status: 'ok' }]);
    expect(app.sqlite.query('SELECT table_name, plugin FROM plugin_tables WHERE table_name = ?').all('oracle_memories')).toEqual([{ table_name: 'oracle_memories', plugin: 'memory-tiers' }]);
    expect(app.sqlite.query("SELECT count(*) AS n FROM oracle_memories WHERE id = 'mem_core1'").get()).toEqual({ n: 1 });
  });

  test('POST save writes through host.db and indexes through host.vector; recall, tiers, stats and morning-tape answer', async () => {
    const saved = await post('/api/memory/save', { content: 'loader round trip', tags: ['x'] });
    expect(saved.status).toBe(200);
    expect(saved.body.vector).toEqual({ indexed: true });
    expect(app.store.added.at(-1)).toMatchObject({ id: `memory:${saved.body.memory.id}`, metadata: { type: 'memory', tenant_id: 'default' } });
    expect((await app.ask('/api/memory/recall?q=round%20trip')).body.items.map((i: any) => i.content)).toEqual(['loader round trip']);
    expect((await app.ask('/api/memory/tiers')).body.total).toBeGreaterThan(5);
    expect((await app.ask('/api/memory/stats')).body.total).toBe(11);
    expect((await app.ask('/api/memory/morning-tape?limit=2')).body.memoryCount).toBe(2);
  });

  test('search and fanout answer 200 through host.vector: no 503 for a missing port, the vector store was asked', async () => {
    const search = await app.ask('/api/memory/search?q=round%20trip');
    expect(search.status).toBe(200);
    expect(app.store.asked.at(-1)).toMatchObject({ q: 'round trip', where: { type: 'memory' } });
    const fan = await app.ask('/api/memory/fanout?q=consolidation%20duplicate&limit=3');
    expect(fan.status).toBe(200);
    expect(fan.body.collections).toEqual(['alpha', 'beta']);
    expect(fan.body.results.length).toBeGreaterThan(0);
  });

  test('a tenant header narrows reads and lands writes in that tenant (core\'s tenant wrapper, host.tenant)', async () => {
    const t1 = { 'X-Oracle-Tenant': 't1' };
    expect((await app.ask('/api/memory/recall?q=deploy', { headers: t1 })).body.items.map((i: any) => i.id)).toEqual(['mem_t1a']);
    const saved = await post('/api/memory/save', { content: 'tenant write' }, t1);
    expect(saved.body.memory.tenantId).toBe('t1');
    expect(app.sqlite.query('SELECT tenant_id FROM oracle_memories WHERE id = ?').get(saved.body.memory.id)).toEqual({ tenant_id: 't1' });
    expect((await app.ask('/api/memory/stats', { headers: t1 })).body.total).toBe(2);
    const bad = await app.ask('/api/memory/stats', { headers: { 'X-Oracle-Tenant': 'not valid!' } });
    expect(bad).toMatchObject({ status: 400, body: { success: false, error: 'invalid tenant id' } });
  });

  test('approve supersedes through host.documents and audits through host.audit (who = plugin:memory-tiers); reject audits only', async () => {
    const id = encodeURIComponent('doc_a->doc_b');
    const approved = await post(`/api/memory/consolidation/${id}/approve`, { reason: 'confirmed' }, { 'x-actor': 'alice' });
    expect(approved.status).toBe(200);
    expect(approved.body.result).toMatchObject({ old_id: 'doc_a', new_id: 'doc_b', reason: 'confirmed' });
    expect(app.sqlite.query("SELECT superseded_by FROM oracle_documents WHERE id = 'doc_a'").get()).toEqual({ superseded_by: 'doc_b' });
    expect(app.sqlite.query("SELECT count(*) AS n FROM supersede_log WHERE old_id = 'doc_a'").get()).toEqual({ n: 1 });
    const row = app.sqlite.query("SELECT who, what FROM audit_log WHERE what LIKE '%memory_consolidation.approve%'").get() as any;
    expect(row.who).toBe('plugin:memory-tiers');
    expect(JSON.parse(row.what)).toMatchObject({ type: 'memory_consolidation.approve', who: 'alice', oldId: 'doc_a', newId: 'doc_b' });
    const rejected = await post(`/api/memory/consolidation/${encodeURIComponent('doc_t1a->doc_t1b')}/reject`, {}, { 'X-Oracle-Tenant': 't1' });
    expect(rejected.status).toBe(200);
    expect((await app.ask('/api/memory/consolidation/pending', { headers: { 'X-Oracle-Tenant': 't1' } })).body.total).toBe(0);
    expect((await post(`/api/memory/consolidation/${id}/approve`, {})).status).toBe(404);
  });

  test('init ran the lifecycle with the real host (worker off by default) and GET /worker answers the status', async () => {
    const r = await app.ask('/api/memory/worker');
    expect(r.status).toBe(200);
    expect(r.body.worker).toMatchObject({ enabled: false, running: false, queueSize: 0 });
  });

  test('the worker status is in arra\'s /api/health section for this plugin (host.health, SDK 0.2.5): the GET /worker body plus a status word', async () => {
    const { readPluginHealth } = await core('src/plugins/sdk/health.ts');
    const health = (await readPluginHealth())['memory-tiers'];
    expect(health).toMatchObject({ status: 'ok', enabled: false, running: false, queueSize: 0, llm: { enabled: false } });
    const { status, ...rest } = JSON.parse(JSON.stringify(health));
    expect(rest).toEqual((await app.ask('/api/memory/worker')).body.worker);
  });

  test('fanout bumps the usage of the documents it returned (host.documents.bumpUsage), after the answer', async () => {
    await Bun.sleep(50); // the earlier fanout's own bump lands after its answer
    const before = app.sqlite.query("SELECT usage_count AS n FROM oracle_documents WHERE id = 'doc_b'").get() as any;
    await app.ask('/api/memory/fanout?q=consolidation%20duplicate&limit=3');
    await Bun.sleep(50);
    const after = app.sqlite.query("SELECT usage_count AS n FROM oracle_documents WHERE id = 'doc_b'").get() as any;
    expect(after.n).toBe(before.n + 1);
  });
});
