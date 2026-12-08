// The key / token guard (copied from arra-federation/fed-guard.ts until #3152 gives plugins one): a plugin route is answered in an
// onRequest hook, before the hooks of the main app, so core's ARRA_API_KEY / ARRA_API_TOKEN check never runs for it.
// Every handler asks first, the writes included; the tenant headers are checked before the key, as core's chain does.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as plugin from '../index.ts';
import { manifest } from './harness.ts';
import { ctx, read, tempDb } from './helpers.ts';

const KEYS = ['ARRA_API_KEY', 'ARRA_API_TOKEN'];
let tmp: ReturnType<typeof tempDb>;
beforeEach(() => { tmp = tempDb(); for (const k of KEYS) delete process.env[k]; });
afterEach(() => { tmp.done(); for (const k of KEYS) delete process.env[k]; });

const call = (route: any, headers: Record<string, string> = {}) => (plugin as any)[route.handler](ctx(route.path.replace(':id', 'a-b'), {
  method: route.methods[0], headers, body: route.methods[0] === 'POST' ? { content: 'x', summary: 'x' } : undefined, params: { id: 'a-b' },
}));

describe('every one of the 14 routes refuses without the key or token', () => {
  for (const route of manifest.apiRoutes) {
    test(`${route.methods[0]} ${route.path}`, async () => {
      process.env.ARRA_API_TOKEN = 'secret-token';
      const refused = await read(await call(route));
      expect(refused.status).toBe(401);
      expect(refused.body).toMatchObject({ success: false, error: 'api_auth_required', code: 401 });
      const wrong = await read(await call(route, { authorization: 'Bearer nope' }));
      expect(wrong.status).toBe(401);
      const ok = await call(route, { authorization: 'Bearer secret-token' });
      expect(ok.status).not.toBe(401);
    });
  }
});

describe('the rules are core\'s', () => {
  test('ARRA_API_KEY answers api_key_auth_required, and is checked before ARRA_API_TOKEN', async () => {
    process.env.ARRA_API_KEY = 'k'; process.env.ARRA_API_TOKEN = 't';
    const r = await read(await (plugin as any).stats(ctx('/api/memory/stats')));
    expect(r.body).toMatchObject({ error: 'api_key_auth_required', details: { reason: 'missing' } });
    const wrong = await read(await (plugin as any).stats(ctx('/api/memory/stats', { headers: { authorization: 'Bearer z' } })));
    expect(wrong.body.details.reason).toBe('invalid');
  });

  test('with neither set everything passes, and a write really writes', async () => {
    const saved = await read(await (plugin as any).save(ctx('/api/memory/save', { method: 'POST', body: { content: 'open door' } })));
    expect(saved.status).toBe(200);
    expect(tmp.db.query('SELECT content FROM oracle_memories').all()).toEqual([{ content: 'open door' }]);
  });

  test('a refused write writes nothing', async () => {
    process.env.ARRA_API_TOKEN = 't';
    await (plugin as any).save(ctx('/api/memory/save', { method: 'POST', body: { content: 'sneaky' } }));
    await (plugin as any).closeout(ctx('/api/memory/closeout', { method: 'POST', body: { summary: 'sneaky' } }));
    await (plugin as any).reject(ctx('/api/memory/consolidation/a-b/reject', { method: 'POST', body: {}, params: { id: 'a-b' } }));
    expect(tmp.db.query('SELECT count(*) AS n FROM oracle_memories').get()).toEqual({ n: 0 });
    expect(tmp.db.query('SELECT count(*) AS n FROM audit_log').get()).toEqual({ n: 0 });
  });

  test('a bad tenant header is 400 before the key is looked at', async () => {
    process.env.ARRA_API_TOKEN = 't';
    const r = await read(await (plugin as any).stats(ctx('/api/memory/stats', { headers: { 'X-Oracle-Tenant': 'bad id!' } })));
    expect(r).toEqual({ status: 400, body: { success: false, error: 'invalid tenant id' } });
  });

  test('no request object at all is refused when a token is set (never a guess)', async () => {
    process.env.ARRA_API_TOKEN = 't';
    const r = await read(await (plugin as any).stats({ source: 'api' }));
    expect(r.status).toBe(401);
  });
});
