// The scoring function lives twice: in arra (src/search/memory-confidence.ts, kept for vector search and health) and here (the routes
// rank with it). Two copies of a 234-line function drift, so this runs both on a table of 40 inputs and demands equal output, and
// does the same for the rerank config over a table of env values. Skips without an arra checkout that has the core copy.
import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { memoryConfidence as mine, memoryUsageConfidenceConfig as myUsage } from '../mt-confidence.ts';
import { memoryConfidenceRerankConfig as myRerank, memoryFanoutConfidenceWeight as myWeight } from '../mt-rerank.ts';
import { CORE, core } from './core.ts';

const has = Boolean(CORE && existsSync(join(CORE, 'src/search/memory-confidence.ts')));
const NOW = new Date('2026-12-08T04:30:00Z');
const DAY = 86_400_000;
const iso = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * DAY).toISOString();

const inputs = Array.from({ length: 40 }, (_, i) => ({
  ...(i % 2 ? { source: `session://${i}` } : {}), ...(i % 3 === 0 ? { tags: ['a', 'b'] } : i % 3 === 1 ? { tags: [] as string[] } : {}),
  ...(i % 5 < 2 ? { title: `Title ${i}` } : {}), createdAt: iso(i * 17 + 1), updatedAt: iso(i * 9),
  usageCount: [0, 1, 2, 5, 10, 40, -3, 1.5][i % 8], ...(i % 4 ? { lastAccessedAt: iso(i * 3) } : {}),
}));
const options = (i: number) => [{}, { mode: 'semantic' as const, semanticScore: (i % 10) / 10 }, { mode: 'keyword' as const, usageWeight: [0, 0.05, 0.1, 0.5][i % 4] }][i % 3];

describe.skipIf(!has)('mt-confidence.ts and rerank against arra\'s copy', () => {
  test('memoryConfidence gives the same score, label, components and reasons on 40 inputs', async () => {
    const theirs = (await core('src/search/memory-confidence.ts')).memoryConfidence;
    inputs.forEach((input, i) => expect(mine(input as any, { ...options(i), now: NOW } as any)).toEqual(theirs(input, { ...options(i), now: NOW })));
  });

  test('the usage-weight config reads the same env the same way', async () => {
    const theirs = (await core('src/search/memory-confidence.ts')).memoryUsageConfidenceConfig;
    for (const value of [undefined, '', '0', '0.05', '0.1', '0.5', '-1', 'abc']) {
      const env = value === undefined ? {} : { ORACLE_MEMORY_USAGE_CONFIDENCE_WEIGHT: value };
      expect(myUsage(env)).toEqual(theirs(env));
    }
  });

  test('the fanout rerank config and weight read the same env the same way', async () => {
    const lib = await core('src/search/memory-rerank-config.ts');
    for (const env of [{}, { ORACLE_MEMORY_FANOUT_CONFIDENCE_WEIGHT: '0' }, { ORACLE_MEMORY_FANOUT_CONFIDENCE_WEIGHT: '0.4' }, { ORACLE_MEMORY_FANOUT_CONFIDENCE_WEIGHT: '7' },
      { ARRA_MEMORY_FANOUT_CONFIDENCE_WEIGHT: '0.1' }, { ORACLE_MEMORY_FANOUT_CONFIDENCE_WEIGHT: 'x', ARRA_MEMORY_FANOUT_CONFIDENCE_WEIGHT: '0.3' }]) {
      expect(myRerank(env)).toEqual(lib.memoryConfidenceRerankConfig(env));
      expect(myWeight(env)).toEqual(lib.memoryFanoutConfidenceWeight(env));
    }
  });
});
