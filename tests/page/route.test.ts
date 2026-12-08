import { describe, expect, test } from 'bun:test';
import { isConsolidation } from '../../page/route';

// The pages live under /memory/heat since 2026-12-08 (arra core's memory tiers own /memory, arra-oracle-v3#3165).
describe('which page a path asks for', () => {
  test('the review queue, under any base path and with a trailing slash', () => {
    for (const path of ['/memory/heat/consolidation', '/memory/heat/consolidation/', '/arra/memory/heat/consolidation']) expect(isConsolidation(path)).toBe(true);
  });
  test('everything else is the dashboard', () => {
    for (const path of ['/memory/heat', '/memory/heat/', '/arra/memory/heat', '/memory/heat/consolidation/x', '/memory/heat/consolidations']) expect(isConsolidation(path)).toBe(false);
  });
  test('the old paths are not this plugin\'s any more', () => {
    expect(isConsolidation('/memory/consolidation')).toBe(false);
  });
});
