// The worker as the loader runs it: `init` starts the timer (only when switched on), `destroy` stops it and aborts what it was
// waiting for, never two sweeps at once, and GET /api/memory/worker answers the status. Time is the sweep interval, shortened to its floor.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import * as plugin from '../index.ts';
import { clearConsolidationQueueForTests, listQueuedConsolidationPlans } from '../mt-queue.ts';
import { isWorkerRunning, startWorker, stopWorker } from '../mt-worker.ts';
import { fakeHost } from './fake-host.ts';
import { addDoc, coreTables } from './core-tables.ts';
import { ADOPT_SQL, ctx, read } from './helpers.ts';

let raw: Database;
beforeEach(() => { clearConsolidationQueueForTests(); raw = new Database(':memory:'); raw.exec(ADOPT_SQL.split('--> statement-breakpoint').join('')); coreTables(raw); });
afterEach(() => { stopWorker(); raw.close(); });
const NOW = Date.now();
const store = (asked: string[] = []) => ({ queryById: async (id: string) => { asked.push(id); const p = id === 'old-doc' ? 'new-doc' : 'old-doc'; return { ids: [p], documents: [''], distances: [0.02], metadatas: [{}] }; } }) as any;
const vector = (asked?: string[]) => ({ models: { bge: { collection: 'c', model: 'm' } }, store: () => store(asked) });
const pair = () => { addDoc(raw, 'old-doc', NOW - 86_400_000); addDoc(raw, 'new-doc', NOW); };

describe('init and destroy', () => {
  test('init does nothing while the worker is off: no timer, no vector call', async () => {
    const asked: string[] = [];
    await plugin.init({ host: fakeHost(raw, { vector: vector(asked) }), config: {} } as any);
    expect(isWorkerRunning()).toBe(false);
    expect(asked).toEqual([]);
  });

  test('init starts a timer when the plugin config switches the worker on, and destroy stops it', async () => {
    await plugin.init({ host: fakeHost(raw, { vector: vector() }), config: { worker: true } } as any);
    expect(isWorkerRunning()).toBe(true);
    await plugin.init({ host: fakeHost(raw, { vector: vector() }), config: { worker: true } } as any); // a second init does not start a second timer
    await plugin.destroy();
    expect(isWorkerRunning()).toBe(false);
    await plugin.destroy(); // and destroying twice is fine
  });

  test('the env switches it on too; without host.db it refuses to start, naming the member', () => {
    expect(startWorker(fakeHost(raw, { vector: vector() }), {}, { ORACLE_CONSOLIDATION_WORKER: '1' })).toBe(true);
    stopWorker();
    expect(() => startWorker(fakeHost(null, {}), {}, { ORACLE_CONSOLIDATION_LLM: '1' })).toThrow('host.db');
  });

  test('a tick runs a sweep, a second tick while it runs does not start another, and the suggestion reaches the queue the review routes read', async () => {
    pair();
    const asked: string[] = [];
    const env = { ORACLE_CONSOLIDATION_WORKER: '1', ORACLE_CONSOLIDATION_WORKER_INTERVAL_MS: '60000' };
    const realSet = globalThis.setInterval;
    let tick: (() => void) | undefined;
    (globalThis as any).setInterval = (fn: () => void) => { tick = fn; return 0 as any; };
    try {
      const host = fakeHost(raw, { vector: vector(asked) });
      startWorker(host, { llm: false }, env);
    } finally { globalThis.setInterval = realSet; }
    tick!(); tick!(); // the second call finds a sweep running and does not start another
    await Bun.sleep(30);
    expect(listQueuedConsolidationPlans('tenant-a').map((p) => `${p.oldId}->${p.newId}`)).toEqual(['old-doc->new-doc']);
    expect(asked.sort()).toEqual(['new-doc', 'old-doc']); // one sweep: each document asked once, not twice
  });

  test('destroy aborts the signal handed to host.llm.ask', async () => {
    pair();
    let signal: AbortSignal | undefined;
    const realSet = globalThis.setInterval;
    let tick: (() => void) | undefined;
    (globalThis as any).setInterval = (fn: () => void) => { tick = fn; return 0 as any; };
    try {
      startWorker(fakeHost(raw, { vector: vector(), llm: { available: true, ask: (_p, o) => { signal = o?.signal; return new Promise(() => {}); } } }), {}, { ORACLE_CONSOLIDATION_LLM: '1', ORACLE_CONSOLIDATION_SIMILARITY_THRESHOLD: '0.999' });
    } finally { globalThis.setInterval = realSet; }
    tick!();
    await Bun.sleep(30);
    expect(signal?.aborted).toBe(false);
    stopWorker();
    expect(signal?.aborted).toBe(true);
  });
});

describe('GET /api/memory/worker', () => {
  test('answers the status: off, why, and the queue size', async () => {
    const r = await read(await plugin.worker(ctx(raw, '/api/memory/worker')));
    expect(r.status).toBe(200);
    expect(r.body.worker).toMatchObject({ enabled: false, running: false, queueSize: 0, llm: { enabled: false } });
    expect(r.body.worker.disabledReason).toContain('ORACLE_CONSOLIDATION_WORKER=1');
  });
});
