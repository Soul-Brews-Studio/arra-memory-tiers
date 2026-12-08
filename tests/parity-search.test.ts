// Parity of the two routes that read vectors: /search (semantic, over the memory documents) and /fanout (every collection,
// reciprocal-rank fused, re-ranked). The vector stores are canned fakes (one per side, same answers); everything else is real.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { makeHarness } from './harness.ts';
import { hits, seedDocuments, seedEntityLinks, seedMemories } from './seed.ts';

const memoryHits = hits(['memory:mem_warm1', 'memory:mem_core1', 'memory:mem_old1', 'memory:mem_t1a', 'memory:mem_gone', 'memory:mem_t1gone'],
  (id, i) => ({ type: 'memory', memoryId: id.replace('memory:', ''), tenant_id: id.includes('t1') ? 't1' : 'default', entityScore: i === 0 ? 0.5 : undefined }));
const docHits = (rev: boolean) => {
  const ids = rev ? ['doc_b', 'doc_a', 'doc_c', 'doc_t1a'] : ['doc_a', 'doc_b', 'doc_t1a', 'doc_c'];
  return hits(ids, (id, i) => ({
    type: 'learning', source_file: `ψ/${id}.md`, concepts: '["review","queue"]', title: `Title ${id}`, tags: i % 2 ? 'a,b' : '',
    source: i ? `session://${id}` : '', createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', usageCount: i,
    ...(id === 'doc_c' ? { superseded_by: 'doc_a', superseded_reason: 'dup' } : {}),
  }));
};
const canned = { 'deploy': memoryHits, 'consolidation duplicate': docHits(false), 'rev': docHits(true) };

describe('core memory search and fanout vs plugin', () => {
  let h: Awaited<ReturnType<typeof makeHarness>>;
  beforeAll(async () => { h = await makeHarness('parity-search', (db) => { seedMemories(db); seedDocuments(db); seedEntityLinks(db); }, canned as any); });
  afterAll(() => h?.stop());

  const same = async (path: string, init?: Parameters<typeof h.both>[1]) => {
    const r = await h.both(path, init);
    expect(r.plugin.status).toBe(r.core.status);
    expect(r.plugin.text).toBe(r.core.text);
    return { ...r, body: JSON.parse(r.core.text) };
  };

  test('GET /api/memory/search: ranked by valid time, confidence, heat and entity; a tenant drops what its rows do not have', async () => {
    const r = await same('/api/memory/search?q=deploy&limit=5');
    expect(r.body.results.map((x: any) => x.id)).toContain('mem_gone'); // a hit with no row is built from its metadata, as in core
    expect(r.body.results.length).toBeGreaterThan(1);
    expect(r.body.ranking.candidatePool).toBe(100);
    expect(h.storeB.asked.at(-1)).toEqual(h.snap('asked-search', () => h.storeA.asked.at(-1)));
  });

  test('GET /api/memory/search: tenant, asOf, a missing q, a bad asOf, and a store that fails (503)', async () => {
    const t1 = await same('/api/memory/search?q=deploy', { headers: { 'X-Oracle-Tenant': 't1' } });
    expect(t1.body.results.map((x: any) => x.id)).toEqual(['mem_t1a']);
    expect(h.storeB.asked.at(-1)!.where).toEqual({ type: 'memory', tenant_id: 't1' });
    await same('/api/memory/search?q=deploy&asOf=2026-11-15T00:00:00Z');
    expect((await same('/api/memory/search')).core.status).toBe(400);
    expect((await same('/api/memory/search?q=deploy&asOf=bad')).core.status).toBe(400);
    const [qa, qb] = [h.storeA.query, h.storeB.query];
    const down = async () => { throw new Error('vector down'); };
    Object.assign(h.storeA, { query: down });
    Object.assign(h.storeB, { query: down });
    const failed = await same('/api/memory/search?q=anything');
    expect(failed.core.status).toBe(503);
    expect(failed.body.error).toBe('vector down');
    Object.assign(h.storeA, { query: qa });
    Object.assign(h.storeB, { query: qb });
  });

  test('GET /api/memory/fanout: two collections fused, entity signal, supersede warnings, cost, and the same stores asked', async () => {
    const r = await same('/api/memory/fanout?q=consolidation%20duplicate&limit=4');
    expect(r.body.collections).toEqual(['alpha', 'beta']);
    expect(r.body.results.some((x: any) => x.entity_score > 0)).toBe(true);
    expect(r.body.warnings?.length).toBeGreaterThan(0);
    expect(r.body.results[0].matches.length).toBe(2);
    expect(h.storeB.asked.slice(-2)).toEqual(h.snap('asked-fanout', () => h.storeA.asked.slice(-2)));
    await same('/api/memory/fanout?q=rev&limit=3');
  });

  test('GET /api/memory/fanout: tenant filter and asOf over the documents table, plus the 400s', async () => {
    const t1 = await same('/api/memory/fanout?q=consolidation%20duplicate', { headers: { 'X-Oracle-Tenant': 't1' } });
    expect(t1.body.results.every((x: any) => x.id.startsWith('doc_t1'))).toBe(true);
    expect(h.storeB.asked.at(-1)!.where).toEqual({ tenant_id: 't1' });
    expect(h.snap('asked-t1', () => h.storeA.asked.at(-1))!.where).toEqual({ tenant_id: 't1' });
    const asOf = await same('/api/memory/fanout?q=consolidation%20duplicate&asOf=2026-12-07T00:00:00Z');
    expect(asOf.body.asOf).toBe('2026-12-07T00:00:00.000Z');
    expect((await same('/api/memory/fanout')).core.status).toBe(400);
    expect((await same('/api/memory/fanout?q=%3Cb%3E%3C/b%3E')).core.status).toBe(400);
    expect((await same('/api/memory/fanout?q=x&asOf=bad')).core.status).toBe(400);
  });

  test('fanout bumps the usage of what it returned, once, after the answer (the port is called with the same ids)', async () => {
    await same('/api/memory/fanout?q=consolidation%20duplicate&limit=2');
    await Bun.sleep(5);
    expect(h.pluginReinforced.length).toBeGreaterThan(0);
    expect(h.pluginReinforced).toEqual(h.snap('reinforced', () => h.coreReinforced));
  });
});
