// memory-tiers: the memory store and its consolidation review, server side. Fourteen routes under /api/memory/ (and /worker), one handler each
// (plugin.json maps path to handler). Everything arra owns reaches a handler through `ctx.host` (plugin.json `host.needs`); the
// sleep-time workers start in `init` and stop in `destroy` (mt-worker.ts); GET /api/memory/worker answers their status. The pages
// (/memory, /memory/consolidation) are not in this plugin yet (PHASE-B.md).
import { createMemoryHandlers } from './mt-handlers.ts';
import { createReviewHandlers } from './mt-review.ts';
import { destroy as destroyWorker, init as initWorker, worker as workerStatus } from './mt-worker.ts';

const memory = createMemoryHandlers();
const review = createReviewHandlers();

export const save = memory.save;
export const closeout = memory.closeout;
export const recall = memory.recall;
export const search = memory.search;
export const fanout = memory.fanout;
export const stats = memory.stats;
export const tiers = memory.tiers;
export const morningTape = memory.morningTape;
export const pending = review.pending;
export const approve = review.approve;
export const reject = review.reject;
export const init = initWorker;
export const destroy = destroyWorker;
export const worker = workerStatus;
