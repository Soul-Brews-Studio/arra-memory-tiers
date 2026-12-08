// Memory vectors: each saved memory is one document of the shared bge-m3 collection (type 'memory'); search reads them back.
// The collection is core's (the plugin removes nothing from it); the connection comes from the host port.
import { getHost, portMissing, type VectorDocument, type VectorQueryResult, type VectorStore } from './mt-host.ts';
import { activeTenant, type MemoryRecord } from './mt-types.ts';

export type MemoryVectorHit = {
  memoryId: string; vectorId: string; document: string; metadata: Record<string, unknown>; distance: number; score: number;
};
export type MemoryVectorIndexResult = { indexed: true } | { indexed: false; error: string };

export interface MemoryVectorIndex {
  index(memory: MemoryRecord): Promise<MemoryVectorIndexResult>;
  search(query: string, limit: number, tenant?: string): Promise<MemoryVectorHit[]>;
}

async function resolveStore(): Promise<VectorStore> {
  const vector = getHost().vector;
  if (!vector) throw portMissing('host.vector');
  return vector.connect(); // core's own choice: the bge-m3 collection, else the first one configured
}

export class VectorMemoryIndex implements MemoryVectorIndex {
  constructor(private readonly resolve: () => Promise<VectorStore> = resolveStore) {}

  async index(memory: MemoryRecord): Promise<MemoryVectorIndexResult> {
    try {
      const store = await this.resolve();
      await store.addDocuments([memoryDocument(memory)]);
      return { indexed: true };
    } catch (error) {
      return { indexed: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async search(query: string, limit: number, tenant?: string): Promise<MemoryVectorHit[]> {
    const clean = query.trim();
    if (!clean) throw new Error('memory search query is required');
    const store = await this.resolve();
    const where: Record<string, string> = tenant ? { type: 'memory', tenant_id: tenant } : { type: 'memory' };
    return hitsFrom(await store.query(clean, limit, where)).filter((hit) => matchesTenant(hit, tenant));
  }
}

function memoryDocument(memory: MemoryRecord): VectorDocument {
  return {
    id: `memory:${memory.id}`,
    document: [memory.title, memory.content, ...(memory.tags ?? [])].filter(Boolean).join('\n'),
    metadata: {
      type: 'memory', memoryId: memory.id, tenant_id: memory.tenantId ?? activeTenant(undefined),
      title: memory.title ?? '', source: memory.source ?? '', tags: (memory.tags ?? []).join(','),
      createdAt: memory.createdAt, updatedAt: memory.updatedAt, tier: memory.tier ?? 'warm',
      heatScore: memory.heatScore ?? 0, usageCount: memory.usageCount ?? 0, lastAccessedAt: memory.lastAccessedAt ?? '',
      validFrom: memory.validFrom ?? '', validTo: memory.validTo ?? memory.validUntil ?? '',
    },
  };
}

function hitsFrom(result: VectorQueryResult): MemoryVectorHit[] {
  return result.ids.map((id, index) => {
    const metadata = (result.metadatas[index] ?? {}) as Record<string, unknown>;
    const distance = Number(result.distances[index] ?? 0);
    return {
      memoryId: String(metadata.memoryId ?? id.replace(/^memory:/, '')), vectorId: id,
      document: result.documents[index] ?? '', metadata, distance, score: Math.max(0, 1 - distance),
    };
  });
}

function matchesTenant(hit: MemoryVectorHit, tenant: string | undefined): boolean {
  if (!tenant) return true;
  return (hit.metadata.tenant_id ?? hit.metadata.tenantId ?? hit.metadata.tenant) === tenant;
}
