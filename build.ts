/**
 * Builds the Memory tiers pages: `bun build.ts` writes memory.page.mjs (the React page bundled with the Studio's modules left
 * external, as docs/design/plugin-sdk.md page type B asks) and memory.page.css (the Tailwind utilities the page's sources
 * use, with the Studio's colour tokens). Both are committed: an install clones the repo and runs no build.
 * Needs `bun install` once (devDependencies: tailwindcss and its compiler, react for the types).
 */
import { compile } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = import.meta.dir;
/**
 * The utility prefix: every utility in page/ is written `mem:flex`, `mem:sm:flex-row`, and the sheet defines only those classes (and
 * `--mem-*` theme variables). The Studio has its own `.flex`, `.lg\:hidden` ...; an unprefixed `.flex` here, linked after the Studio's
 * CSS, overrode the Studio's `lg:hidden` on its header's phone cluster and drew a second "live" pill and a "Menu" button on the page.
 */
export const PREFIX = 'mem';
/** Left to the host: the Studio's import map hands these its own copies (frontend/src/plugins/host-modules.ts). */
const EXTERNAL = ['react', 'react-dom/client', 'react/jsx-runtime', 'react-router-dom', '@arra/ui'];

/** The Studio's tokens (frontend/src/index.css @theme) this page's utilities refer to. The Studio defines them too: same values, no conflict. */
const THEME = `
@theme {
  --color-bg-secondary: #0f0f1a;
  --color-bg-card: #0f0f14;
  --color-border: rgba(255, 255, 255, 0.08);
  --color-accent: #64b5f6;
  --color-success: #4ade80;
  --color-warning: #fbbf24;
  --color-text-primary: #e0e0e0;
  --color-text-secondary: #a8a8a8;
  --color-text-muted: #8c8c8c;
}`;

export async function buildCss(): Promise<string> {
  const source = `@layer theme, base, components, utilities;\n@import "tailwindcss/theme.css" layer(theme) prefix(${PREFIX});\n@import "tailwindcss/utilities.css" layer(utilities) prefix(${PREFIX});\n${THEME}`;
  const compiler = await compile(source, { base: root, onDependency: () => {} });
  const scanner = new Scanner({ sources: [{ base: join(root, 'page'), pattern: '**/*.tsx', negated: false }] });
  return compiler.build(scanner.scan());
}

/** Writes the two files into `outDir` (the repo root by default; the bundle test builds into a temp dir and compares). */
export async function build(outDir: string = root): Promise<void> {
  const built = await Bun.build({
    entrypoints: [join(root, 'page', 'entry.tsx')], target: 'browser', format: 'esm', external: EXTERNAL, minify: true,
    jsx: { runtime: 'automatic', development: false },
  });
  if (!built.success) throw new Error(built.logs.map(String).join('\n'));
  writeFileSync(join(outDir, 'memory.page.mjs'), await built.outputs[0]!.text());
  writeFileSync(join(outDir, 'memory.page.css'), `/* memory.page.css: built by build.ts from page/*.tsx. Do not edit. */\n${await buildCss()}`);
}

if (import.meta.main) { await build(); console.log('built memory.page.mjs and memory.page.css'); }
