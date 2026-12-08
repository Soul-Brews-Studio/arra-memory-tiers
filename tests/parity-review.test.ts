// Parity of the consolidation review: the list, approve (a real supersede through the host port) and reject (audit only),
// on the same documents. Both sides write their own audit_log and their own oracle_documents; the two are compared at the end.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { SKIP } from './core.ts';
import { makeHarness } from './harness.ts';
import { seedDocuments, seedMemories } from './seed.ts';

describe.skipIf(SKIP)('core consolidation review vs plugin', () => {
  let h: Awaited<ReturnType<typeof makeHarness>>;
  beforeAll(async () => { h = await makeHarness((db) => { seedMemories(db); seedDocuments(db); }); });
  afterAll(() => h?.stop());

  const same = async (path: string, init?: Parameters<typeof h.both>[1]) => {
    const r = await h.both(path, init);
    expect(r.plugin.status).toBe(r.core.status);
    expect(r.plugin.text).toBe(r.core.text);
    return { ...r, body: JSON.parse(r.core.text) };
  };
  const enc = encodeURIComponent;
  const audit = (db: any) => db.query('SELECT who, what, "when", request_id FROM audit_log ORDER BY id').all();

  test('GET pending and suggestions: the same list, previews from the FTS text, tenant scoped', async () => {
    const r = await same('/api/memory/consolidation/pending');
    expect(r.body.total).toBe(1);
    expect(r.body.suggestions[0]).toMatchObject({ oldId: 'doc_a', newId: 'doc_b', source: 'similarity-sweep' });
    expect(r.body.suggestions[0].original.content).toContain('Oracle consolidation');
    const alias = await same('/api/memory/consolidation/suggestions?limit=5');
    expect(alias.body.total).toBe(1);
    const t1 = await same('/api/memory/consolidation/pending', { headers: { 'X-Oracle-Tenant': 't1' } });
    expect(t1.body.suggestions[0].oldId).toBe('doc_t1a');
    await same('/api/memory/consolidation/pending?limit=zz');
  });

  test('reject: audit row written (actor from the header), the suggestion leaves the list, an unknown id is 404', async () => {
    const r = await same(`/api/memory/consolidation/${enc('doc_t1a->doc_t1b')}/reject`, { method: 'POST', headers: { 'X-Oracle-Tenant': 't1', 'x-actor': 'alice' }, body: { reason: ' dup of nothing ' } });
    expect(r.body.audit).toMatchObject({ type: 'memory_consolidation.reject', who: 'alice', reason: 'dup of nothing', tenantId: 't1' });
    const after = await same('/api/memory/consolidation/pending', { headers: { 'X-Oracle-Tenant': 't1' } });
    expect(after.body.total).toBe(0);
    const missing = await same(`/api/memory/consolidation/suggestions/${enc('nope->nada')}/reject`, { method: 'POST', body: {} });
    expect(missing.core.status).toBe(404);
  });

  test('approve without the supersede port answers 503 and changes nothing (no audit row, no superseded document)', async () => {
    const { approve } = await import('../index.ts');
    const { ctx, read } = await import('./helpers.ts');
    const { setHost } = await import('../mt-host.ts');
    const before = [audit(h.dbB).length, h.dbB.query('SELECT count(*) AS n FROM oracle_documents WHERE superseded_by IS NOT NULL').get()];
    setHost(null);
    process.env.ORACLE_DB_PATH = h.pathB;
    const r = await read(await approve(ctx(`/api/memory/consolidation/${enc('doc_a->doc_b')}/approve`, { method: 'POST', body: {}, params: { id: 'doc_a->doc_b' } })));
    process.env.ORACLE_DB_PATH = h.pathA;
    setHost(h.host);
    expect(r.status).toBe(503);
    expect(r.body.details.message).toContain('host.supersede');
    expect([audit(h.dbB).length, h.dbB.query('SELECT count(*) AS n FROM oracle_documents WHERE superseded_by IS NOT NULL').get()]).toEqual(before);
  });

  test('approve: supersedes through the port, answers with the audit, and the document is superseded on both sides', async () => {
    const r = await same(`/api/memory/consolidation/suggestions/${enc('doc_a->doc_b')}/approve`, { method: 'POST', headers: { authorization: 'Bearer x' }, body: { reason: 'confirmed' } });
    expect(r.body.success).toBe(true);
    expect(r.body.result).toMatchObject({ old_id: 'doc_a', new_id: 'doc_b', reason: 'confirmed' });
    expect(r.body.audit.who).toBe('api');
    const q = (db: any) => db.query('SELECT id, superseded_by, superseded_reason FROM oracle_documents ORDER BY id').all();
    expect(q(h.dbB)).toEqual(q(h.dbA));
    expect(q(h.dbA).find((d: any) => d.id === 'doc_a').superseded_by).toBe('doc_b');
    const log = (db: any) => db.query('SELECT old_id, new_id, reason FROM supersede_log').all();
    expect(log(h.dbB)).toEqual(log(h.dbA));
    const again = await same(`/api/memory/consolidation/${enc('doc_a->doc_b')}/approve`, { method: 'POST', body: {} });
    expect(again.core.status).toBe(404);
  });

  test('the audit_log rows are the same on both sides, and a bad body or id does not throw', async () => {
    expect(audit(h.dbB)).toEqual(audit(h.dbA));
    expect(audit(h.dbA).length).toBe(2);
    await same(`/api/memory/consolidation/${enc('doc_x->doc_y')}/approve`, { method: 'POST' });
    await same('/api/memory/consolidation/%E0%A4%A/reject', { method: 'POST', body: {} });
  });
});
