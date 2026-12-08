// The key / token guard is core's now (#3152, src/plugins/route-guard.ts): a plugin route is answered in an onRequest hook, so the
// mount checks ARRA_API_KEY and ARRA_API_TOKEN before the handler is called. This plugin carries no guard of its own; these tests
// prove it on arra's real mount that all 14 routes still refuse without the key, the writes included, and that a refused write writes nothing.
// Skips without an arra checkout.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { SKIP } from './core.ts';
import { manifest } from './harness.ts';
import { startRealApp } from './real-app.ts';

describe.skipIf(SKIP)('the 14 routes behind arra\'s guard', () => {
  let app: Awaited<ReturnType<typeof startRealApp>>;
  beforeAll(async () => { app = await startRealApp(); });
  afterAll(() => app?.stop());
  afterEach(() => { delete process.env.ARRA_API_TOKEN; delete process.env.ARRA_API_KEY; });

  const call = (route: any, headers: Record<string, string> = {}) => app.ask(route.path.replace(':id', 'a-b'), {
    method: route.methods[0], headers: { 'content-type': 'application/json', ...headers }, body: route.methods[0] === 'POST' ? JSON.stringify({ content: 'x', summary: 'x' }) : undefined,
  });

  for (const route of manifest.apiRoutes) {
    test(`${route.methods[0]} ${route.path}: 401 without the token, 401 with a wrong one, not 401 with the right one`, async () => {
      process.env.ARRA_API_TOKEN = 'secret-token';
      const refused = await call(route);
      expect(refused.status).toBe(401);
      expect(refused.body).toMatchObject({ success: false, error: 'api_auth_required' });
      expect((await call(route, { authorization: 'Bearer nope' })).status).toBe(401);
      expect((await call(route, { authorization: 'Bearer secret-token' })).status).not.toBe(401);
    });
  }

  test('ARRA_API_KEY answers api_key_auth_required and is checked first', async () => {
    process.env.ARRA_API_KEY = 'k'; process.env.ARRA_API_TOKEN = 't';
    const r = await app.ask('/api/memory/stats');
    expect(r.status).toBe(401);
    expect(r.body).toMatchObject({ error: 'api_key_auth_required' });
  });

  test('a refused write writes nothing, and with neither set a write really writes', async () => {
    const count = (table: string) => app.sqlite.query(`SELECT count(*) AS n FROM ${table}`).get();
    const before = [count('oracle_memories'), count('audit_log')];
    process.env.ARRA_API_TOKEN = 't';
    await app.ask('/api/memory/save', { method: 'POST', body: JSON.stringify({ content: 'sneaky' }) });
    await app.ask('/api/memory/closeout', { method: 'POST', body: JSON.stringify({ summary: 'sneaky' }) });
    await app.ask('/api/memory/consolidation/a-b/reject', { method: 'POST', body: '{}' });
    expect([count('oracle_memories'), count('audit_log')]).toEqual(before);
    delete process.env.ARRA_API_TOKEN;
    expect((await app.ask('/api/memory/save', { method: 'POST', body: JSON.stringify({ content: 'open door' }) })).status).toBe(200);
    expect(app.sqlite.query("SELECT content FROM oracle_memories WHERE content = 'open door'").all()).toEqual([{ content: 'open door' }]);
  });
});
