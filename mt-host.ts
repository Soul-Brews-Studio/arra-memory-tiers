// The ports memory-tiers needs from arra and does not own. Each one is a thing core does today by importing its own source
// (src/vector/factory.ts, src/search/entity-ranking.ts, src/tools/supersede.ts, src/server/logging.ts); a plugin repo imports
// none of them. Phase A: the default host has none of them (`standaloneHost`), so the routes that need one answer 503 with
// the name of the port, and the tests plug in core's real implementations to prove the plugin does the same with them.
// Phase B: build the host from ctx.host (#3133); PHASE-B.md lists which member is still missing there.
export type VectorQueryResult = {
  ids: string[]; documents: string[]; metadatas: Array<Record<string, unknown>>; distances: number[];
};
export type VectorDocument = { id: string; document: string; metadata: Record<string, unknown> };
export interface VectorStore {
  query(query: string, limit: number, where?: Record<string, string>): Promise<VectorQueryResult>;
  addDocuments(documents: VectorDocument[]): Promise<void>;
}
export type EntitySignal = { score: number; matches: string[] };
export type SupersedeResult = { payload: Record<string, unknown>; isError?: boolean };

export interface MemoryHost {
  /** The embedding collections and a connection to one (core: getEmbeddingModels, ensureVectorStoreConnected). */
  vector: { models(): Record<string, unknown>; connect(key: string, models?: Record<string, unknown>): Promise<VectorStore> } | null;
  /** Entity-link signals of the candidates for a query (core: entitySignalsForCandidates over oracle_entity_links, which is search's). */
  entitySignals: ((ids: string[], query: string, tenant: string | undefined) => Map<string, EntitySignal>) | null;
  /** Mark one document superseded by another and write supersede_log (core: runSupersede; those are core's tables). */
  supersede: ((request: { oldId: string; newId: string; reason: string }, tenant: string) => SupersedeResult) | null;
  /** Bump the usage count of documents a search returned (core: bumpDocumentUsage). */
  reinforce: ((ids: string[]) => void | Promise<void>) | null;
}

export const standaloneHost: MemoryHost = { vector: null, entitySignals: null, supersede: null, reinforce: null };

let current: MemoryHost = standaloneHost;
export const getHost = (): MemoryHost => current;
/** Phase B: called from init with the host's members. Tests: plug in fakes or core's own. */
export const setHost = (host: Partial<MemoryHost> | null): void => { current = { ...standaloneHost, ...(host ?? {}) }; };

/** A route that needs a port the host does not give yet answers 503 with this message (never a guess, never an empty 200). */
export class PortMissingError extends Error {
  constructor(port: string) { super(`${port} is not available to the memory-tiers plugin yet (host API, #3133)`); this.name = 'PortMissingError'; }
}
export const portMissing = (port: string): Error => new PortMissingError(port);
