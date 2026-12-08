// The committed page bundle is what build.ts makes from page/ now (nobody edited the .mjs by hand, nobody forgot to rebuild),
// and it leaves the Studio's modules external: a bundle that inlines its own React breaks hooks silently on the Studio.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, PREFIX } from '../build.ts';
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
    for (const rule of ['.mem\\:border-white\\/\\[0\\.08\\]', '.mem\\:text-emerald-300', '.mem\\:bg-red-400\\/10', '.mem\\:font-mono']) expect(css).toContain(rule);
    expect(css).toContain('@layer utilities');
    expect(css).not.toContain('@layer base');
  });

  // Regression: an unprefixed `.flex` in this sheet, linked after the Studio's CSS, beat the Studio's `lg:hidden` on its header's
  // phone cluster, so the page drew a second "live" pill and a "Menu" button over the header (`.hidden`, `.grid`, ... did the same).
  test('defines no class that is not prefixed, so it cannot override the Studio\'s own utilities', () => {
    const css = readFileSync(join(root, 'memory.page.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const classes = [...css.matchAll(/\.((?:\\.|[\w-])+)(?=[\s,{:.>+~[)]|$)/gm)].map((m) => m[1]!).filter((name) => /^[a-z]/i.test(name));
    expect(classes.length).toBeGreaterThan(20);
    expect(classes.filter((name) => !name.startsWith(`${PREFIX}\\:`))).toEqual([]);
    expect(css).not.toMatch(/\.(flex|hidden|grid|block|inline-flex|lg\\:hidden)\s*\{/);
  });

  test('every utility written in page/ carries the prefix (an unprefixed one would be silently unstyled)', () => {
    const bare: string[] = [];
    for (const file of readdirSync(join(root, 'page')).filter((f) => f.endsWith('.tsx'))) {
      const src = readFileSync(join(root, 'page', file), 'utf8');
      for (const m of src.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
        const text = (m[1] ?? m[2] ?? '').replace(/\$\{[^}]*\}/g, ' ');
        for (const token of text.split(/\s+/).filter(Boolean)) if (!token.startsWith(`${PREFIX}:`)) bare.push(`${file}: ${token}`);
      }
    }
    expect(bare).toEqual([]);
  });

  test('plugin.json names both pages under /memory/heat (core memory tiers own /memory, arra-oracle-v3#3165), one bundle, the Heat tab', () => {
    expect(manifest.pages).toEqual([
      { path: '/memory/heat', bundle: 'memory.page.mjs', css: 'memory.page.css' },
      { path: '/memory/heat/consolidation', bundle: 'memory.page.mjs', css: 'memory.page.css' },
    ]);
    expect(manifest.menu).toEqual([{ section: 'memory', label: 'Heat', path: '/memory/heat', order: 60 }]);
  });
});
