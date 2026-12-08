// The vector index on its own, over a fake store: what it writes for a memory, what it asks for, and the tenant filter on what comes back.
import { afterEach, describe, expect, test } from 'bun:test';
import { setHost } from '../mt-host.ts';
import { VectorMemoryIndex } from '../mt-vector.ts';
import { FakeStore } from './harness.ts';

afterEach(() => setHost(null));
const memory = { id: 'mem_1', tenantId: 't1', content: 'body', title: 'T', tags: ['a', 'b'], source: 's', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' };

describe('VectorMemoryIndex', () => {
  test('index writes one document: memory:<id>, title + content + tags, and the tenant in the metadata', async () => {
    const store = new FakeStore();
    expect(await new VectorMemoryIndex(async () => store).index(memory)).toEqual({ indexed: true });
    expect(store.added[0]).toMatchObject({ id: 'memory:mem_1', document: 'T\nbody\na\nb', metadata: { type: 'memory', memoryId: 'mem_1', tenant_id: 't1', tags: 'a,b', tier: 'warm' } });
  });

  test('search asks for type memory (and the tenant), and drops a hit of another tenant even when the store lets it through', async () => {
    const store = new FakeStore({ q: { ids: ['memory:a', 'memory:b', 'memory:c'], documents: ['', '', ''], distances: [0, 0.1, 0.2],
      metadatas: [{ memoryId: 'a', tenant_id: 't1' }, { memoryId: 'b', tenant_id: 't2' }, { memoryId: 'c' }] } });
    const index = new VectorMemoryIndex(async () => store);
    expect((await index.search('q', 5, 't1')).map((h) => h.memoryId)).toEqual(['a']);
    expect(store.asked[0].where).toEqual({ type: 'memory', tenant_id: 't1' });
    expect((await index.search('q', 5)).map((h) => h.memoryId)).toEqual(['a', 'b', 'c']);
    expect(store.asked[1].where).toEqual({ type: 'memory' });
    await expect(index.search('  ', 5)).rejects.toThrow('memory search query is required');
  });

  test('with no vector port (phase A standalone) index says so instead of failing the save, and search throws for the route to answer 503', async () => {
    setHost(null);
    const index = new VectorMemoryIndex();
    const result = await index.index(memory);
    expect(result).toMatchObject({ indexed: false });
    expect((result as any).error).toContain('host.vector');
    await expect(index.search('q', 3)).rejects.toThrow('host.vector');
  });
});
