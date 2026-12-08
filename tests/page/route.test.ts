import { describe, expect, test } from 'bun:test';
import { isConsolidation } from '../../page/route';

describe('which page a path asks for', () => {
  test('the review queue, under any base path and with a trailing slash', () => {
    for (const path of ['/memory/consolidation', '/memory/consolidation/', '/arra/memory/consolidation']) expect(isConsolidation(path)).toBe(true);
  });
  test('everything else is the dashboard', () => {
    for (const path of ['/memory', '/memory/', '/arra/memory', '/memory/consolidation/x', '/memory/consolidations']) expect(isConsolidation(path)).toBe(false);
  });
});
