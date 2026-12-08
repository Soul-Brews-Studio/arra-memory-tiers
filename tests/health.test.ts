// The worker's status in arra's /api/health (SDK 0.2.5 host.health): `init` contributes it, it is the GET /worker body plus a status
// word, it reads process memory only (no host call), and a host without host.health (an older arra) still starts the worker.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import * as plugin from '../index.ts';
import { clearConsolidationQueueForTests } from '../mt-queue.ts';
import { isWorkerRunning, stopWorker, workerHealth } from '../mt-worker.ts';
import { fakeHost } from './fake-host.ts';
import { coreTables } from './core-tables.ts';
import { ADOPT_SQL, ctx, read } from './helpers.ts';

let raw: Database;
beforeEach(() => { clearConsolidationQueueForTests(); raw = new Database(':memory:'); raw.exec(ADOPT_SQL.split('--> statement-breakpoint').join('')); coreTables(raw); });
afterEach(() => { stopWorker(); raw.close(); });
const contributed = async (config: Record<string, unknown>) => {
  const health: { fn?: () => unknown } = {};
  await plugin.init({ host: fakeHost(raw, { health }), config } as any);
  return health;
};

describe('init contributes the status', () => {
  test('one contribution per init, even while the worker is off; it says off and why', async () => {
    const health = await contributed({});
    expect(typeof health.fn).toBe('function');
    expect(await health.fn!()).toMatchObject({ status: 'ok', enabled: false, running: false, queueSize: 0, llm: { enabled: false } });
    expect(((await health.fn!()) as any).disabledReason).toContain('ORACLE_CONSOLIDATION_WORKER=1');
  });

  test('it is GET /api/memory/worker\'s body with a status word: the two never disagree', async () => {
    const health = await contributed({ worker: true });
    const route = (await read(await plugin.worker({ ...ctx(raw, '/api/memory/worker'), config: { worker: true } }))).body.worker;
    const { status, ...fromHealth } = JSON.parse(JSON.stringify(await health.fn!())) as Record<string, unknown>; // as /api/health serialises it
    expect(status).toBe('ok');
    expect(fromHealth).toEqual(route);
    expect(isWorkerRunning()).toBe(true);
    expect(fromHealth.running).toBe(true);
  });

  test('it follows the worker live: running while it runs, enabled-but-stopped is degraded, destroy leaves it off', async () => {
    const health = await contributed({ worker: true });
    expect(workerHealth()).toMatchObject({ status: 'ok', running: true });
    stopWorker(); // enabled in config, timer gone: something stopped it
    expect(await health.fn!()).toMatchObject({ status: 'degraded', enabled: true, running: false });
    await plugin.destroy();
    expect(isWorkerRunning()).toBe(false);
  });

  test('off by choice is ok; switched on but not running is degraded', () => {
    expect(workerHealth({}, {})).toMatchObject({ status: 'ok', enabled: false });
    expect(workerHealth({ worker: true }, {})).toMatchObject({ status: 'degraded', enabled: true, running: false });
  });

  test('a host without host.health (older arra) still starts the worker and does not throw', async () => {
    await plugin.init({ host: fakeHost(raw, {}), config: { worker: true } } as any);
    expect(isWorkerRunning()).toBe(true);
  });

  test('the contribution registers before the worker starts, so a worker that cannot start still reports itself', async () => {
    const health: { fn?: () => unknown } = {};
    await expect(plugin.init({ host: fakeHost(null, { health }), config: { worker: true } } as any)).rejects.toThrow('host.db');
    expect(await health.fn!()).toMatchObject({ status: 'degraded', enabled: true, running: false });
  });
});
