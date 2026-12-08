// What memory-tiers takes from arra and does not own, as seven small ports, each built from one member of `ctx.host` (SDK 0.2.2,
// plugin-sdk.d.ts). The handlers talk to the ports, never to `ctx.host` directly, so a test can plug a fake into one port and
// a standalone run (no host) says plainly which port is missing: the route answers 503 naming it, never a guess.
//   vector        host.vector          connect() (bge-m3, else the first) for save and search, models() + connect(key) for fanout
//   entitySignals host.entities        signals(ids, query): the entity links search ranks with (the table stays core's)
//   supersede     host.documents       supersede(old, new, reason): oracle_documents and supersede_log are core's
//   reinforce     host.documents       bumpUsage(ids): what a search that returned a document adds to its usage count
//   audit         host.audit           write({what, requestId}): audit_log is core's append-only table
// The database is host.db (mt-db.ts) and the tenant is host.tenant (mt-handlers.ts); they are not ports.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { PluginHost } from './plugin-sdk.d.ts';

export type VectorQueryResult = {
  ids: string[]; documents: string[]; metadatas: Array<Record<string, unknown>>; distances: number[];
};
export type VectorDocument = { id: string; document: string; metadata: Record<string, string | number> };
export interface VectorStore {
  query(query: string, limit: number, where?: Record<string, string>): Promise<VectorQueryResult>;
  addDocuments(documents: VectorDocument[]): Promise<void>;
}
export type EntitySignal = { score: number; matches: string[] };
export type SupersedeResult = { payload: Record<string, unknown>; isError?: boolean };

export interface MemoryHost {
  /** `connect()` with no key is core's default: bge-m3, else the first configured collection. */
  vector: { models(): Promise<Record<string, unknown>>; connect(key?: string): Promise<VectorStore> } | null;
  /** `tenant` undefined = the request's own (none = every tenant), as core's fanout reads it. */
  entitySignals: ((ids: string[], query: string, tenant: string | undefined) => Promise<Map<string, EntitySignal>>) | null;
  /** Mark one document superseded by another (the tenant is the request's). A tool refusal is `{ isError: true }`, a missing document throws. */
  supersede: ((request: { oldId: string; newId: string; reason: string }) => Promise<SupersedeResult>) | null;
  reinforce: ((ids: string[]) => void | Promise<void>) | null;
  /** One audit_log row; `who` is `plugin:memory-tiers`, the actor goes inside `what`. */
  audit: ((what: Record<string, unknown>, requestId: string | null) => Promise<unknown>) | null;
}

export const standaloneHost: MemoryHost = { vector: null, entitySignals: null, supersede: null, reinforce: null, audit: null };

/** What a tool refusal looks like once the host has thrown it: the tool's JSON payload as the message. Anything else is a real error. */
function refusalPayload(error: unknown): Record<string, unknown> | null {
  if (!(error instanceof Error)) return null;
  try {
    const parsed = JSON.parse(error.message) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}

/** The ports of one request, from its `ctx.host`. A member the plugin did not ask for (`host.needs`) is a missing port. */
export function portsFrom(host: PluginHost): MemoryHost {
  const { vector, entities, documents, audit } = host;
  return {
    vector: vector ? { models: () => vector.models(), connect: (key) => vector.connect(key) as unknown as Promise<VectorStore> } : null,
    entitySignals: entities ? (ids, query, tenant) => entities.signals(ids, query, tenant === undefined ? undefined : { tenant }) : null,
    supersede: documents?.supersede ? async ({ oldId, newId, reason }) => {
      try { return { payload: await documents.supersede!(oldId, newId, reason) as Record<string, unknown> }; } catch (error) {
        const payload = refusalPayload(error);
        if (payload) return { payload, isError: true };
        throw error;
      }
    } : null,
    reinforce: documents?.bumpUsage ? async (ids) => { await documents.bumpUsage!(ids); } : null,
    audit: audit ? (what, requestId) => audit.write({ what, requestId }) : null,
  };
}

let current: MemoryHost = standaloneHost;
const scoped = new AsyncLocalStorage<MemoryHost>();
/** The ports of the request being answered; outside one, whatever `setHost` set (tests), else none. */
export const getHost = (): MemoryHost => scoped.getStore() ?? current;
/** Tests: plug fakes into some ports; `null` empties them. */
export const setHost = (host: Partial<MemoryHost> | null): void => { current = { ...standaloneHost, ...(host ?? {}) }; };
/** Run `fn` with the ports of `host` for everything it awaits. No `ctx.host` (a unit test) keeps the ports `setHost` set. */
export const withHost = <T>(host: PluginHost | undefined, fn: () => T): T => (host ? scoped.run(portsFrom(host), fn) : fn());

/** A route that needs a port the host does not give answers 503 with this message (never a guess, never an empty 200). */
export class PortMissingError extends Error {
  constructor(port: string) { super(`${port} is not available to the memory-tiers plugin: add it to "host.needs" in plugin.json`); this.name = 'PortMissingError'; }
}
export const portMissing = (port: string): Error => new PortMissingError(port);
