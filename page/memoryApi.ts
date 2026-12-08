// Memory tier client: recall, stats, health search and the consolidation review queue (this plugin's own /api/memory/* routes).
// `api` is host.api: it prefixes the server this Studio is connected to. Every payload goes through `unwrap()`, which prefers `data`
// when it is an object and falls back to the body (the server answers `{ success, data, ...flattened }`). The error texts are the
// ones the page had when it lived in arra's core: `/api/memory/x returned 503: offline`.
import { normalizeMemoryStats, type MemoryStatsResponse } from './memoryStats';
import type { MemoryRecallResponse, RankedMemory } from './memoryModel';
import { suggestionsFromPayload, type ConsolidationSuggestion } from './consolidationModel';

export type ApiUrl = (path: string) => string;
export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

const defaultFetch: Fetcher = (input, init) => fetch(input, init);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Envelope `{ success, data }` → data; a bare body stays as it is. */
export function unwrap(payload: unknown): unknown {
  const data = record(payload).data;
  return data && typeof data === 'object' ? data : payload;
}

function messageFor(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** GET/POST `/api${path}` on the connected server and return the unwrapped JSON, throwing a readable error. */
export async function requestJson(api: ApiUrl, path: string, init: RequestInit = {}, fetcher: Fetcher = defaultFetch): Promise<unknown> {
  const label = `/api${path.split('?')[0]}`;
  let response: Response;
  try {
    response = await fetcher(api(`/api${path}`), {
      ...init,
      headers: { accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers ?? {}) },
    });
  } catch (error) {
    throw new Error(`${label} is unreachable: ${messageFor(error)}`);
  }
  const text = await response.text();
  let payload: unknown = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`${label} returned invalid JSON`);
  }
  if (!response.ok) {
    const detail = record(payload).error;
    throw Object.assign(
      new Error(`${label} returned ${response.status}${typeof detail === 'string' && detail ? `: ${detail}` : ''}`),
      { status: response.status },
    );
  }
  return unwrap(payload);
}

export type RecallParams = { q?: string; asOf?: string; limit?: number };

export async function fetchMemoryRecall(api: ApiUrl, params: RecallParams = {}, fetcher?: Fetcher): Promise<MemoryRecallResponse> {
  const qs = new URLSearchParams({ limit: String(params.limit ?? 50) });
  if (params.q?.trim()) qs.set('q', params.q.trim());
  if (params.asOf?.trim()) qs.set('asOf', params.asOf.trim());
  const data = record(await requestJson(api, `/memory/recall?${qs}`, {}, fetcher));
  const total = Number(data.total);
  return {
    query: typeof data.query === 'string' ? data.query : undefined,
    asOf: typeof data.asOf === 'string' ? data.asOf : undefined,
    items: Array.isArray(data.items) ? data.items as RankedMemory[] : [],
    total: Number.isFinite(total) ? total : 0,
  };
}

export async function fetchMemoryStats(api: ApiUrl, fetcher?: Fetcher): Promise<MemoryStatsResponse> {
  return normalizeMemoryStats(await requestJson(api, '/memory/stats', {}, fetcher));
}

export type MemorySearchResponse = { results: Record<string, unknown>[]; total: number; query: string };

/** Memory search feeding the health panels. 503s when the vector store is not connected. */
export async function searchMemoryHealth(api: ApiUrl, query: string, limit = 20, fetcher?: Fetcher): Promise<MemorySearchResponse> {
  const qs = new URLSearchParams({ q: query, limit: String(limit) });
  const data = record(await requestJson(api, `/memory/search?${qs}`, {}, fetcher));
  const results = Array.isArray(data.results) ? data.results.map(record) : [];
  const total = Number(data.total);
  return { results, total: Number.isFinite(total) ? total : results.length, query: typeof data.query === 'string' ? data.query : query };
}

export async function listConsolidationSuggestions(api: ApiUrl, limit = 50, fetcher?: Fetcher): Promise<ConsolidationSuggestion[]> {
  return suggestionsFromPayload(await requestJson(api, `/memory/consolidation/suggestions?limit=${limit}`, {}, fetcher));
}

function suggestionPath(item: ConsolidationSuggestion, action: 'approve' | 'reject'): string {
  return `/memory/consolidation/suggestions/${encodeURIComponent(item.id)}/${action}`;
}

/**
 * Approve runs the supersede server-side and writes the audit row. It does NOT fall back to POST /api/supersede/document on 404:
 * a 404 means the suggestion is no longer pending (rejected or already applied elsewhere), and superseding anyway would override that.
 */
export async function approveSuggestion(api: ApiUrl, item: ConsolidationSuggestion, fetcher?: Fetcher): Promise<void> {
  const body = { oldId: item.original.id, newId: item.suggested.id, reason: item.reason };
  await requestJson(api, suggestionPath(item, 'approve'), { method: 'POST', body: JSON.stringify(body) }, fetcher);
}

export async function rejectSuggestion(api: ApiUrl, item: ConsolidationSuggestion, reason = 'rejected by reviewer', fetcher?: Fetcher): Promise<void> {
  await requestJson(api, suggestionPath(item, 'reject'), { method: 'POST', body: JSON.stringify({ reason }) }, fetcher);
}
