// The committed page bundle is what build.ts makes from page/ now (nobody edited the .mjs by hand, nobody forgot to rebuild),
// and it leaves the Studio's modules external: a bundle that inlines its own React breaks hooks silently on the Studio.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from '../build.ts';
import { root } from './core.ts';

const manifest = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));

describe('the Memory pages bundle', () => {
  test('memory.page.mjs and .css are exactly what build.ts makes (run `bun build.ts` after editing page/)', async () => {
    const out = mkdtempSync(join(tmpdir(), 'arra-memory-tiers-build-'));
    try {
      await build(out);
      for (const file of ['memory.page.mjs', 'memory.page.css']) expect(readFileSync(join(root, file), 'utf8')).toBe(readFileSync(join(out, file), 'utf8'));
    } finally { rmSync(out, { recursive: true, force: true }); }
  });

  test('React, the router and the shared UI are imported from the host, never inlined', () => {
    const code = readFileSync(join(root, 'memory.page.mjs'), 'utf8');
    const imports = [...code.matchAll(/import\{[^}]*\}from"([^"]+)"/g)].map((m) => m[1]);
    expect([...new Set(imports)].sort()).toEqual(['@arra/ui', 'react', 'react-router-dom', 'react/jsx-runtime']);   // nothing else is imported
    expect(code).not.toContain('__SECRET_INTERNALS');                       // a copy of React inlined would carry this
    for (const text of ['Consolidation review queue', 'Memory health', 'memory/recall']) expect(code).toContain(text);
  });

  test('the stylesheet holds the utilities the pages use, in Tailwind\'s layers, and no reset', () => {
    const css = readFileSync(join(root, 'memory.page.css'), 'utf8');
    for (const rule of ['.border-white\\/\\[0\\.08\\]', '.text-emerald-300', '.bg-red-400\\/10', '.font-mono']) expect(css).toContain(rule);
    expect(css).toContain('@layer utilities');
    expect(css).not.toContain('@layer base');
  });

  test('plugin.json names both pages, the one bundle and its CSS, and the Tiers tab at the old path and label', () => {
    expect(manifest.pages).toEqual([
      { path: '/memory', bundle: 'memory.page.mjs', css: 'memory.page.css' },
      { path: '/memory/consolidation', bundle: 'memory.page.mjs', css: 'memory.page.css' },
    ]);
    expect(manifest.menu).toEqual([{ section: 'memory', label: 'Tiers', path: '/memory', order: 60 }]);
  });
});
