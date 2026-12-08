// Parity of the store routes: core's own answer (recorded in tests/golden/parity-memory.json) and the plugin's, same status and same
// body bytes, on the same rows. A request the tenant headers make invalid is answered by the host before a handler runs.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { makeHarness } from './harness.ts';
import { seedMemories } from './seed.ts';

describe('core memory store routes vs plugin', () => {
  let h: Awaited<ReturnType<typeof makeHarness>>;
  beforeAll(async () => { h = await makeHarness('parity-memory', seedMemories); });
  afterAll(() => h?.stop());

  const same = async (path: string, init?: Parameters<typeof h.both>[1]) => {
    const r = await h.both(path, init);
    expect(r.plugin.status).toBe(r.core.status);
    expect(r.plugin.text).toBe(r.core.text);
    expect(r.plugin.type).toBe(r.core.type);
    let body: any; try { body = JSON.parse(r.core.text); } catch {}
    return { ...r, body };
  };

  test('GET /api/memory/stats on the untouched rows: heat buckets, the usage thresholds (10 is hot, 2 is warm) and the chain', async () => {
    const r = await same('/api/memory/stats');
    expect(r.body.heat_distribution).toEqual({ cold: 2, warm: 1, hot: 7 });
    expect(r.body).toMatchObject({ total: 10, active: 8, superseded: 2, supersede_chain: { linked: 2, max_depth: 2 } });
  });

  test('GET /api/memory/recall: keyword, empty, cold, and a limit', async () => {
    const r = await same('/api/memory/recall?q=deploy');
    expect(r.body.items.length).toBeGreaterThan(1);
    await same('/api/memory/recall');
    await same('/api/memory/recall?includeCold=true&limit=3');
    await same('/api/memory/recall?q=fact&includeCold=1');
    await same('/api/memory/recall?limit=abc');
  });

  test('GET /api/memory/recall?asOf=: valid-time window, and a bad timestamp is 400', async () => {
    await same('/api/memory/recall?q=november&asOf=2026-11-15T00:00:00Z');
    await same('/api/memory/recall?q=november&asOf=2026-12-05T00:00:00Z');
    const bad = await same('/api/memory/recall?asOf=nope');
    expect(bad.core.status).toBe(400);
  });

  test('POST /api/memory/save: a memory, its vector state, and the 400 for an empty one', async () => {
    const ok = await same('/api/memory/save', { method: 'POST', body: { content: ' Ship it on friday ', title: 'Ship', tags: [' a ', '', 'b'], source: 's', tier: 'core' } });
    expect(ok.body.success).toBe(true);
    expect(ok.body.vector).toEqual({ indexed: true });
    await same('/api/memory/save', { method: 'POST', body: { content: 'timed', validFrom: '2026-01-01T00:00:00Z', validUntil: 1790000000000 } });
    const empty = await same('/api/memory/save', { method: 'POST', body: { content: '   ' } });
    expect(empty.core.status).toBe(400);
    await same('/api/memory/save', { method: 'POST', body: { content: 'x', validFrom: 2000, validTo: 1000 } });
  });

  test('POST /api/memory/save refuses a body the schema refuses: 422 with core\'s status, error and code', async () => {
    for (const body of [{}, { content: 5 }, { content: 'x', tags: 'a' }, { content: 'x', tier: 'hot' }, '[]']) {
      const r = await h.both('/api/memory/save', { method: 'POST', body: body as any });
      expect(r.core.status).toBe(422);
      expect(r.plugin.status).toBe(422);
      const [c, p] = [JSON.parse(r.core.text), JSON.parse(r.plugin.text)];
      expect({ ...p, details: undefined }).toEqual({ ...c, details: undefined });
    }
  });

  test('POST /api/memory/closeout: formatted memory and the 400 for an empty summary', async () => {
    const ok = await same('/api/memory/closeout', { method: 'POST', body: { summary: 'Done', next: 'Ship', blockers: ['a', ' '], artifacts: ['x'], tags: ['t', 'closeout'] } });
    expect(ok.body.memory.source).toBe('challenge-2-closeout');
    const empty = await same('/api/memory/closeout', { method: 'POST', body: { summary: ' ' } });
    expect(empty.core.status).toBe(400);
  });

  test('GET /api/memory/tiers, /stats and /morning-tape (json and markdown)', async () => {
    const tiers = await same('/api/memory/tiers?limit=2');
    expect(tiers.body.counts.core).toBeGreaterThan(0);
    await same('/api/memory/tiers');
    const stats = await same('/api/memory/stats');
    expect(stats.body.supersede_chain.max_depth).toBe(2);
    await same('/api/memory/morning-tape');
    const md = await same('/api/memory/morning-tape?format=md&limit=3');
    expect(md.core.type).toBe('text/markdown');
  });

  test('tenants: the header narrows reads, writes land in that tenant, a bad header is 400', async () => {
    const t1 = { 'X-Oracle-Tenant': 't1' };
    const rec = await same('/api/memory/recall?q=deploy', { headers: t1 });
    expect(rec.body.items.map((i: any) => i.id)).toEqual(['mem_t1a']);
    const saved = await same('/api/memory/save', { method: 'POST', headers: t1, body: { content: 'tenant write' } });
    expect(saved.body.memory.tenantId).toBe('t1');
    await same('/api/memory/stats', { headers: t1 });
    await same('/api/memory/tiers', { headers: t1 });
    const bad = await same('/api/memory/stats', { headers: { 'X-Oracle-Tenant': 'not valid!' } });
    expect(bad.core.status).toBe(400);
    await same('/api/memory/stats', { headers: { 'X-Oracle-Tenant': 'a', 'X-Org-Id': 'b' } });
  });

  test('the two databases are still equal after all of it (same writes, same counters): B against the rows core left in A', () => {
    const dump = (db: any) => db.query('SELECT * FROM oracle_memories ORDER BY content, created_at').all().map((r: any) => ({ ...r, id: r.id.replace(/(mem_[0-9a-z]+_)[0-9a-f]{8}/, '$1X') }));
    expect(dump(h.dbB)).toEqual(h.snap('memories', dump));
  });
});
