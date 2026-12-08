// The sleep-time passes, ported from arra core's tests/workers/sleep-consolidation.test.ts: the same cases, on a bun database that has
// core's tables, with host.vector's queryById and host.llm standing where core's store and ask client were. Nothing here writes a document.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { clearConsolidationQueueForTests, listQueuedConsolidationPlans } from '../mt-queue.ts';
import { runSleepSweep, sleepStatus } from '../mt-sleep.ts';
import type { SleepVector } from '../mt-sleep-shared.ts';
import { bunDb } from './fake-host.ts';
import { addDoc, coreTables } from './core-tables.ts';
import { ADOPT_SQL } from './helpers.ts';

const now = Date.parse('2026-07-05T00:00:00.000Z');
const DAY = 86_400_000;
let raw: Database;
const db = () => bunDb(raw);
beforeEach(() => { clearConsolidationQueueForTests(); raw = new Database(':memory:'); raw.exec(ADOPT_SQL.split('--> statement-breakpoint').join('')); coreTables(raw); });
afterEach(() => raw.close());

const partner = (id: string) => (id.startsWith('old') ? id.replace(/^old/, 'new') : id.startsWith('new') ? id.replace(/^new/, 'old') : undefined);
const vectorAt = (distance: number, asked: string[] = []): SleepVector => ({
  models: async () => ({ bge: { collection: 'oracle_docs_bge', model: 'bge-m3' } }),
  connect: async () => ({ queryById: async (id) => { asked.push(id); const p = partner(id); return { ids: p ? [p] : [], documents: [''], distances: [distance], metadatas: [{}] }; } }),
});
const pair = () => { addDoc(raw, 'old-doc', now - DAY); addDoc(raw, 'new-doc', now); };
const superseded = (id: string) => (raw.query('SELECT superseded_by AS s FROM oracle_documents WHERE id = ?').get(id) as any).s;

describe('sleep-time consolidation', () => {
  test('stays disabled by default and does not query vectors or the model', async () => {
    pair();
    const asked: string[] = [];
    let llm = false;
    const result = await runSleepSweep(db(), { env: {}, vector: vectorAt(0.02, asked), ask: async () => { llm = true; return {}; } });
    expect(result).toMatchObject({ enabled: false, scanned: 0, planned: 0, suggestionsEmitted: 0, deleted: 0 });
    expect(asked).toEqual([]);
    expect(llm).toBe(false);
    expect(listQueuedConsolidationPlans('tenant-a')).toEqual([]);
  });

  test('queues a near-duplicate vector suggestion without mutating docs (queryById of host.vector)', async () => {
    pair();
    const asked: string[] = [];
    const result = await runSleepSweep(db(), { env: { ORACLE_CONSOLIDATION_WORKER: '1', ORACLE_CONSOLIDATION_SIMILARITY_THRESHOLD: '0.95' }, now, vector: vectorAt(0.02, asked) });
    const queued = listQueuedConsolidationPlans('tenant-a');
    expect(result).toMatchObject({ enabled: true, scanned: 2, planned: 1, suggestionsEmitted: 1, deleted: 0 });
    expect(asked.sort()).toEqual(['new-doc', 'old-doc']);
    expect(queued[0]).toMatchObject({ oldId: 'old-doc', newId: 'new-doc', tenantId: 'tenant-a', cosine: 0.99 });
    expect(queued[0].reason).toContain('sleep-time vector duplicate');
    expect(superseded('old-doc')).toBeNull();
    expect(sleepStatus({ ORACLE_CONSOLIDATION_WORKER: '1' }).suggestionsEmitted).toBeGreaterThanOrEqual(1);
  });

  test('the plugin config switches the vector pass on as the env does', async () => {
    pair();
    const result = await runSleepSweep(db(), { env: {}, config: { worker: true }, now, vector: vectorAt(0.02) });
    expect(result).toMatchObject({ enabled: true, planned: 1 });
  });

  test('honors strict similarity threshold before queuing suggestions', async () => {
    pair();
    const result = await runSleepSweep(db(), { env: { ORACLE_CONSOLIDATION_WORKER: '1', ORACLE_CONSOLIDATION_SIMILARITY_THRESHOLD: '0.995' }, now, vector: vectorAt(0.02) });
    expect(result).toMatchObject({ enabled: true, scanned: 2, planned: 0, suggestionsEmitted: 0 });
    expect(listQueuedConsolidationPlans('tenant-a')).toEqual([]);
  });

  test('a document the store has no vector for is skipped, not fatal', async () => {
    pair();
    const warnings: string[] = [];
    const vector: SleepVector = { models: async () => ({ bge: {} }), connect: async () => ({ queryById: async (id) => { throw new Error(`no vector for ${id}`); } }) };
    const result = await runSleepSweep(db(), { env: { ORACLE_CONSOLIDATION_WORKER: '1' }, now, vector, logger: { warn: (m) => warnings.push(m) } });
    expect(result).toMatchObject({ planned: 0, scanned: 2 });
    expect(warnings.length).toBe(2);
  });

  test('queues an opt-in LLM SUPERSEDE suggestion without mutating docs', async () => {
    pair();
    const result = await runSleepSweep(db(), {
      env: { ORACLE_CONSOLIDATION_LLM: '1', ORACLE_CONSOLIDATION_SIMILARITY_THRESHOLD: '0.95' }, now, vector: vectorAt(0.2),
      ask: async () => ({ action: 'SUPERSEDE', oldId: 'old-doc', newId: 'new-doc', reason: 'new-doc corrects the older consolidation note', model: 'mock-llm' }),
    });
    const queued = listQueuedConsolidationPlans('tenant-a');
    expect(result).toMatchObject({ enabled: true, scanned: 2, planned: 1, suggestionsEmitted: 1, deleted: 0 });
    expect(result.llm).toMatchObject({ enabled: true, pairs: 1, planned: 1, suggestionsEmitted: 1 });
    expect(queued[0]).toMatchObject({ oldId: 'old-doc', newId: 'new-doc', source: 'sleep-time-llm', model: 'mock-llm' });
    expect(queued[0].reason).toContain('new-doc corrects');
    expect(superseded('old-doc')).toBeNull();
  });

  test('LLM NOOP decisions, and ids outside the pair, do not enqueue suggestions', async () => {
    pair();
    const noop = await runSleepSweep(db(), { env: { ORACLE_CONSOLIDATION_LLM: '1' }, now, vector: vectorAt(0.2), ask: async () => ({ action: 'NOOP', reason: 'related but not superseding' }) });
    expect(noop.llm).toMatchObject({ enabled: true, pairs: 1, planned: 0, suggestionsEmitted: 0 });
    const stranger = await runSleepSweep(db(), { env: { ORACLE_CONSOLIDATION_LLM: '1' }, now, vector: vectorAt(0.2), ask: async () => '```json\n{"action":"SUPERSEDE","oldId":"x","newId":"new-doc"}\n```' });
    expect(stranger.llm).toMatchObject({ pairs: 1, planned: 0 });
    expect(listQueuedConsolidationPlans('tenant-a')).toEqual([]);
  });

  test('a fenced JSON answer is read, and the LLM pass respects the per-sweep cap', async () => {
    [['old-a', 'new-a'], ['old-b', 'new-b'], ['old-c', 'new-c']].forEach(([o, n], i) => { addDoc(raw, o, now - DAY - i); addDoc(raw, n, now - i); });
    let calls = 0;
    const result = await runSleepSweep(db(), {
      env: { ORACLE_CONSOLIDATION_LLM: '1', ORACLE_CONSOLIDATION_LLM_CAP: '1' }, now, vector: vectorAt(0.2),
      ask: async (prompt) => {
        calls += 1;
        const ids = prompt.sources.map((s) => s.id);
        return `\`\`\`json\n${JSON.stringify({ action: 'SUPERSEDE', oldId: ids.find((i) => i.startsWith('old')), newId: ids.find((i) => i.startsWith('new')), reason: 'capped mock', model: 'mock-llm' })}\n\`\`\``;
      },
    });
    expect(calls).toBe(1);
    expect(result.llm).toMatchObject({ enabled: true, pairs: 1, planned: 1, suggestionsEmitted: 1 });
    expect(listQueuedConsolidationPlans('tenant-a')).toHaveLength(1);
  });

  test('LLM switched on while the server has no LLM: it says so (result and status), it does not force one on', async () => {
    pair();
    const warnings: string[] = [];
    const result = await runSleepSweep(db(), { env: { ORACLE_CONSOLIDATION_LLM: '1' }, now, vector: vectorAt(0.2), logger: { warn: (m) => warnings.push(m) } });
    expect(result.llm).toMatchObject({ enabled: true, pairs: 0, planned: 0 });
    expect(result.llm?.error).toContain('ORACLE_ASK_LLM=1');
    expect(warnings[0]).toContain('host.llm is not configured');
  });
});
