// What the memory routes accept: the checks arra core gets from its Elysia/TypeBox schemas (routes/memory/model.ts), written by
// hand because a plugin has no TypeBox. The refusal is the same 422 with the same status, error and code; the `details.message`
// text is a short sentence here and Elysia's JSON dump there (the one known difference, see README Notes).
import type { MemoryInput } from './mt-types.ts';

export type MemoryCloseoutInput = { summary: string; title?: string; next?: string; blockers?: string[]; artifacts?: string[]; tags?: string[] };
type Rec = Record<string, unknown>;
type Check<T> = { ok: true; value: T } | { ok: false; message: string };

const isObject = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const optional = (o: Rec, key: string, test: (v: unknown) => boolean, what: string): string | null =>
  o[key] === undefined || test(o[key]) ? null : `${key} must be ${what}`;
const isString = (v: unknown) => typeof v === 'string';
const isNumber = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const isStringList = (v: unknown) => Array.isArray(v) && v.every(isString);
const first = (...problems: Array<string | null>) => problems.find((p) => p !== null) ?? null;

function check<T>(body: unknown, required: string, problems: (o: Rec) => Array<string | null>): Check<T> {
  if (!isObject(body)) return { ok: false, message: 'body must be an object' };
  if (typeof body[required] !== 'string') return { ok: false, message: `${required} must be a string` };
  const problem = first(...problems(body));
  return problem ? { ok: false, message: problem } : { ok: true, value: body as T };
}

export const checkSaveBody = (body: unknown): Check<MemoryInput> => check(body, 'content', (o) => [
  optional(o, 'title', isString, 'a string'), optional(o, 'tags', isStringList, 'an array of strings'),
  optional(o, 'source', isString, 'a string'), optional(o, 'tier', (v) => v === 'core' || v === 'warm' || v === 'cold', "'core', 'warm' or 'cold'"),
  optional(o, 'validFrom', (v) => isString(v) || isNumber(v), 'a string or a number'),
  optional(o, 'validTo', (v) => v === null || isString(v) || isNumber(v), 'a string, a number or null'),
  optional(o, 'validUntil', (v) => isString(v) || isNumber(v), 'a string or a number'),
]);

export const checkCloseoutBody = (body: unknown): Check<MemoryCloseoutInput> => check(body, 'summary', (o) => [
  optional(o, 'title', isString, 'a string'), optional(o, 'next', isString, 'a string'), optional(o, 'blockers', isStringList, 'an array of strings'),
  optional(o, 'artifacts', isStringList, 'an array of strings'), optional(o, 'tags', isStringList, 'an array of strings'),
]);

/** A query value the way Elysia's `t.Optional(t.String())` takes it: a string or nothing (a repeated parameter is refused). */
export function checkQuery(query: unknown, keys: string[]): string | null {
  const q = isObject(query) ? query : {};
  const bad = keys.find((k) => q[k] !== undefined && typeof q[k] !== 'string');
  return bad ? `${bad} must be a string` : null;
}

export function parseMemoryLimit(raw: unknown, fallback = 10, max = 50): number {
  const value = typeof raw === 'number' ? String(raw) : String(raw ?? fallback).trim();
  if (!/^\d+$/.test(value)) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(1, Math.trunc(parsed)));
}
