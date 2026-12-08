// memory-tiers: the memory store and its consolidation review, server side. Fourteen routes under /api/memory/, one handler each
// (plugin.json maps path to handler). Everything arra owns reaches a handler through `ctx.host` (plugin.json `host.needs`); the
// pages (/memory, /memory/consolidation) and the background workers are not in this plugin yet (PHASE-B.md).
import { createMemoryHandlers } from './mt-handlers.ts';
import { createReviewHandlers } from './mt-review.ts';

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
