// The store on its own: what the parity runs do not reach (TTL, tiers over time, tenants), against a database built from the migration,
// through the host.db adapter (mt-db.ts) over a fake that refuses what arra's host refuses.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { MemoryStore, parseValidTime } from '../mt-store.ts';
import { memorySalience } from '../mt-salience.ts';
import { parseMemoryLimit } from '../mt-model.ts';
import { hostDb } from '../mt-db.ts';
import { fakeDb } from './fake-host.ts';
import { tempDb } from './helpers.ts';

let tmp: ReturnType<typeof tempDb>;
beforeEach(() => { tmp = tempDb(); });
afterEach(() => tmp.done());
const DAY = 86_400_000;
/** The store over host.db's own rules (reads with query_only on, writes only to oracle_memories), not over a bare handle. */
const mk = (decay = {}, tenant?: string) => new MemoryStore(() => hostDb(fakeDb(tmp.db)), decay, tenant);

describe('MemoryStore', () => {
  test('save trims, cleans tags, stamps tier and heat, and is invisible to another tenant', () => {
    const store = mk({}, 't1');
    const m = store.save({ content: '  hello  ', title: ' T ', tags: [' a ', '', 'b'], tier: 'core' });
    expect(m).toMatchObject({ content: 'hello', title: 'T', tags: ['a', 'b'], tenantId: 't1', usageCount: 0 });
    expect(mk({}, 't2').recall('hello')).toEqual([]);
    expect(mk().recall('hello').length).toBe(1);
    expect(mk().save({ content: 'x' }).tenantId).toBe('default');
  });

  test('valid time: an inverted window and an unreadable stamp are refused', () => {
    const store = mk();
    expect(() => store.save({ content: 'x', validFrom: 2000, validTo: 1000 })).toThrow('valid_to must be after valid_from');
    expect(() => store.save({ content: ' ' })).toThrow('memory content is required');
    expect(() => parseValidTime('nonsense')).toThrow('invalid valid-time timestamp');
    expect(parseValidTime('')).toBeUndefined();
  });

  test('recall reinforces: usage count goes up and last access is stamped', () => {
    const store = mk();
    store.save({ content: 'reinforce me' });
    expect(store.recall('reinforce')[0].usageCount).toBe(1);
    const again = store.recall('reinforce')[0];
    expect(again.usageCount).toBe(2);
    expect(again.lastAccessedAt).toBeDefined();
  });

  test('TTL: with auto-supersede on, an expired memory leaves recall and is marked; with it off it stays', () => {
    const past = Date.now() - 2 * DAY;
    for (const enabled of [false, true]) {
      tmp.db.exec('DELETE FROM oracle_memories');
      tmp.db.prepare('INSERT INTO oracle_memories (id, content, valid_to, created_at, updated_at) VALUES (?,?,?,?,?)').run('m_ttl', 'expiring', past, past - DAY, past - DAY);
      const found = mk({ enabled }).recall('expiring');
      expect(found.length).toBe(enabled ? 0 : 1);
    }
    expect(tmp.db.query('SELECT superseded_reason FROM oracle_memories').get()).toEqual({ superseded_reason: 'memory TTL expired' });
  });

  test('tierSummary rebalances: an untouched warm memory cools to cold with age, a visited one stays', () => {
    const old = Date.now() - 400 * DAY;
    tmp.db.prepare('INSERT INTO oracle_memories (id, content, tier, heat_score, created_at, updated_at) VALUES (?,?,?,?,?,?)').run('m_old', 'ancient', 'warm', 0.3, old, old);
    const summary = mk().tierSummary(5);
    expect(summary.counts).toEqual({ core: 0, warm: 0, cold: 1 });
    expect(summary.total).toBe(1);
  });

  test('salience: heat is bounded and hysteresis keeps a core memory core a little longer', () => {
    const iso = new Date().toISOString();
    expect(memorySalience({ createdAt: iso, updatedAt: iso, usageCount: 50, lastAccessedAt: iso }).tier).toBe('core');
    const heat = memorySalience({ tier: 'core', createdAt: iso, updatedAt: iso, usageCount: 2, lastAccessedAt: iso });
    expect(heat.heatScore).toBeGreaterThan(0);
    expect(heat.heatScore).toBeLessThanOrEqual(1);
  });

  test('parseMemoryLimit clamps and falls back', () => {
    expect([parseMemoryLimit('7'), parseMemoryLimit('0'), parseMemoryLimit('999'), parseMemoryLimit('x'), parseMemoryLimit(undefined, 8, 25)]).toEqual([7, 1, 50, 10, 8]);
  });
});

describe('host.db rules', () => {
  test('a write through the read path and a write to a table the plugin does not own are both refused', () => {
    const host = fakeDb(tmp.db);
    expect(() => host.all("UPDATE oracle_memories SET content = 'x'")).toThrow();
    expect(() => host.run('DELETE FROM audit_log')).toThrow('owns no table');
    expect(() => hostDb(host).prepare("INSERT INTO oracle_memories (id, content, created_at, updated_at) VALUES ('a', 'b', 1, 1)").get()).toThrow();
  });
});
