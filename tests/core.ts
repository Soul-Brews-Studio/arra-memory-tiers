// Finds an arra checkout for the tests that run this plugin through core's real loader, host and route mount (and, to record the
// golden files, core's own memory routes while it still has them): ARRA_CORE_DIR, else a sibling folder arra-oracle-v3. Without one
// those tests skip (a clone of this repo alone is fine).
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const root = join(import.meta.dir, '..');
const candidates = [process.env.ARRA_CORE_DIR, join(root, '..', 'arra-oracle-v3')].filter(Boolean) as string[];
export const CORE = candidates.find((d) => existsSync(join(d, 'src/plugins/sdk/host.ts')) && existsSync(join(d, 'node_modules')));
export const SKIP = !CORE;

/** The plugin as `just install` would copy it into <base>/memory-tiers (no tests, no .git). Returns <base>. */
export function installInto(base: string): string {
  const dest = join(base, 'memory-tiers');
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(root, dest, { recursive: true, filter: (src) => !/\/(\.git|node_modules|tests)(\/|$)/.test(src) });
  return base;
}

/** import() a file of the arra checkout by absolute path (its own tsconfig paths and node_modules apply). */
export const core = <T = any>(file: string): Promise<T> => import(join(CORE!, file));
