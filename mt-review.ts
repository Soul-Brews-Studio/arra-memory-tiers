// The consolidation review routes: the pending list (two URLs, one handler), approve and reject (two URLs each).
import { approve, pendingResponse, reject } from './mt-consolidation.ts';
import type { Db } from './mt-db.ts';
import { guarded, requestDb, type Ctx } from './mt-handlers.ts';
import { parseMemoryLimit, checkQuery } from './mt-model.ts';
import { invalid, standard } from './mt-respond.ts';

export function createReviewHandlers(database?: () => Db) {
  const answer = (a: { status: number; body: unknown }) => standard(a.body, a.status);
  return {
    pending: (ctx: Ctx) => guarded(ctx, async (tenant, request) => {
      const bad = checkQuery(ctx.query, ['limit']);
      if (bad) return invalid(bad, request);
      return answer(await pendingResponse(requestDb(ctx, database)(), tenant, parseMemoryLimit(ctx.query?.limit, 50, 1000)));
    }),
    approve: (ctx: Ctx) => guarded(ctx, async (tenant, request) => answer(await approve(requestDb(ctx, database)(), tenant, ctx.params?.id as string, ctx.body, request))),
    reject: (ctx: Ctx) => guarded(ctx, async (tenant, request) => answer(await reject(requestDb(ctx, database)(), tenant, ctx.params?.id as string, ctx.body, request))),
  };
}
