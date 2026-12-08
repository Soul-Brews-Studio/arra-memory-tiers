// arra's own loader, host (SDK members), route mount (the #3152 guard and headers) and tenant wrapper, around this plugin installed
// the way `just install` installs it, on a throwaway database. Nothing of the plugin is faked here; only what a test machine cannot
// have is: the embedding backend (core's setHostVectorBackend hook). Needs an arra checkout (tests/core.ts).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CORE, core, installInto } from './core.ts';
import { FakeStore, MODELS, type VectorResult } from './harness.ts';

export async function startRealApp(canned: Record<string, VectorResult> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mt-real-'));
  const saved = { db: process.env.ORACLE_DB_PATH, data: process.env.ORACLE_DATA_DIR };
  process.env.ORACLE_DB_PATH = join(dir, 'oracle.db');
  process.env.ORACLE_DATA_DIR = dir;
  const sqlite = (await core('src/db/index.ts')).sqlite;
  const store = new FakeStore(canned);
  (await core('src/plugins/sdk/vector.ts')).setHostVectorBackend({
    models: () => MODELS, store: async () => store, embedder: () => ({ embed: async () => [] }),
  });
  const { loadUnifiedPlugins } = await core('src/plugins/unified-loader.ts');
  const { createUnifiedPluginRouteMount, createUnifiedRuntimeRef } = await core('src/plugins/runtime-routes.ts');
  const { createTenantFetch } = await core('src/middleware/tenant.ts');
  const { Elysia } = await import(join(CORE!, 'node_modules/elysia'));
  const runtime = await loadUnifiedPlugins({ dirs: [installInto(join(dir, 'plugins'))], db: { sqlite, migrate: true }, warn: () => {} });
  await runtime.init();
  const app = new Elysia().use(createUnifiedPluginRouteMount(createUnifiedRuntimeRef(runtime)));
  const fetch = createTenantFetch((request: Request) => app.handle(request));
  const ask = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(new Request(`http://local${path}`, { headers: { 'content-type': 'application/json' }, ...init }));
    const text = await response.text();
    let body: any; try { body = JSON.parse(text); } catch { body = text; }
    return { status: response.status, body, headers: response.headers };
  };
  return {
    sqlite, ask, store, runtime, statuses: runtime.pluginStatuses(), dir,
    stop: async () => {
      await runtime.stop();
      (await core('src/plugins/sdk/vector.ts')).setHostVectorBackend(null);
      for (const [k, v] of [['ORACLE_DB_PATH', saved.db], ['ORACLE_DATA_DIR', saved.data]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
