// The background worker: `init` starts the sleep-time sweeps on a timer, `destroy` stops them, and `worker` (GET /api/memory/worker)
// answers their status. Core ran the same sweeps as an extension job (src/extensions/memory-consolidation) and put the status in
// /api/health; a plugin has no health hook, so the status is a route. The suggestion queue (mt-queue.ts) lives in this module graph,
// the same one the review routes read, so a suggestion queued here is listed there. Off unless ORACLE_CONSOLIDATION_WORKER=1 or
// ORACLE_CONSOLIDATION_LLM=1 (or the plugin config `worker` / `llm`), exactly as before. The queue is process memory: a reload empties it.
import type { PluginHost } from './plugin-sdk.d.ts';
import { hostDb } from './mt-db.ts';
import { guarded, type Ctx } from './mt-handlers.ts';
import { standard } from './mt-respond.ts';
import { flagsFrom, type Ask, type Env, type Logger } from './mt-sleep-shared.ts';
import { runSleepSweep, setRunning, sleepStatus, type SleepOptions } from './mt-sleep.ts';

type Running = { timer: ReturnType<typeof setInterval>; abort: AbortController; busy: Promise<unknown> | null };
let running: Running | null = null;
let lastConfig: Record<string, unknown> = {};

/** The options one sweep gets from `host`: its database (read only here), vector store, and an ask that stops with the worker. */
export function sweepOptions(host: PluginHost, config: Record<string, unknown>, env: Env, signal: AbortSignal): SleepOptions {
  const log = host.log;
  const logger: Logger = { warn: (m) => log.warn(m), error: (m) => log.error(m) };
  const ask: Ask | undefined = host.llm?.available() ? (prompt) => host.llm!.ask(prompt, { signal }) : undefined;
  const vector = host.vector ? { models: () => host.vector!.models(), connect: (key: string) => host.vector!.connect(key) } : undefined;
  return { env, config, vector, ask, logger };
}

/** Start the timer when the worker is switched on; a second call is a no-op. Returns whether it is running. */
export function startWorker(host: PluginHost, config: Record<string, unknown> = {}, env: Env = process.env): boolean {
  lastConfig = config;
  const flags = flagsFrom(env, config);
  if (running) return true;
  if (!flags.enabled) return false;
  if (!host.db) throw new Error('host.db is not available to the memory-tiers plugin: add it to "host.needs" in plugin.json');
  const db = hostDb(host.db);
  const abort = new AbortController();
  const run = (): Promise<unknown> => {
    const state = running;
    if (!state) return Promise.resolve();
    // never two sweeps at once: a slow one is not stacked on itself
    return state.busy ??= runSleepSweep(db, sweepOptions(host, config, env, abort.signal))
      .catch((error) => host.log.error(`[sleep-consolidation] ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => { state.busy = null; });
  };
  running = { timer: setInterval(() => { void run(); }, flags.intervalMs), abort, busy: null };
  setRunning(true);
  host.log.info('sleep consolidation worker started', { intervalMs: flags.intervalMs, vector: flags.vector, llm: flags.llm });
  return true;
}

export function stopWorker(): void {
  if (!running) return;
  clearInterval(running.timer);
  running.abort.abort(new Error('memory-tiers worker stopped'));
  running = null;
  setRunning(false);
}

export const isWorkerRunning = (): boolean => running !== null;

export async function init(ctx: { host: PluginHost; config: Record<string, unknown> }): Promise<void> { startWorker(ctx.host, ctx.config); }
export async function destroy(): Promise<void> { stopWorker(); }

/** GET /api/memory/worker: the status the core health block `memory.consolidationWorker` used to carry. */
export const worker = (ctx: Ctx & { config?: Record<string, unknown> }) =>
  guarded(ctx, () => standard({ success: true, worker: { ...sleepStatus(process.env, ctx.config ?? lastConfig), running: isWorkerRunning() } }));
