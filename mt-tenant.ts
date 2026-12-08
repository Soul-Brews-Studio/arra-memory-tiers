// mt-tenant.ts: which tenant a request is for, read the way arra's middleware reads it (src/middleware/tenant.ts): the explicit
// headers, an API key from ORACLE_TENANT_API_KEYS, then the token check from ORACLE_TENANT_TOKENS. `undefined` means no tenant:
// reads are not narrowed and writes use 'default'. Throws the same Error texts core answers with (status 400). Phase B replaces
// this file with the host's tenant id (ctx.host.tenant, #3133).
import { timingSafeEqual } from 'node:crypto';

export const TENANT_HEADER = 'X-Oracle-Tenant';
const TENANT_TOKEN_HEADER = 'X-Oracle-Tenant-Token';
const TENANT_ID_HEADERS = [TENANT_HEADER, 'X-Tenant-ID', 'X-Org-Id'] as const;
const TENANT_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const RESERVED = new Set(['constructor', 'prototype']);
export const DEFAULT_TENANT_ID = 'default';
type TokenMap = Record<string, string>;

const isValid = (id: string) => TENANT_PATTERN.test(id) && !RESERVED.has(id.toLowerCase());
const safeEqual = (a: string, b: string) => {
  const l = Buffer.from(a), r = Buffer.from(b);
  return l.length === r.length && timingSafeEqual(l, r);
};

function parseTokens(raw: string): TokenMap {
  const value = raw.trim();
  if (!value) return {};
  let entries: [string, unknown][];
  if (value.startsWith('{')) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('object expected');
      entries = Object.entries(parsed);
    } catch { throw new Error('invalid tenant token config'); }
  } else {
    entries = value.split(',').map((e) => { const [t, ...rest] = e.split('='); return [t.trim(), rest.join('=').trim()]; });
  }
  const map: TokenMap = {};
  for (const [rawTenant, rawToken] of entries) {
    const tenant = rawTenant.trim(), token = typeof rawToken === 'string' ? rawToken.trim() : '';
    if (!tenant && !token) continue;
    if (!tenant || !token || (tenant !== '*' && !isValid(tenant))) throw new Error('invalid tenant token config');
    map[tenant] = token;
  }
  return map;
}

function fromApiKey(headers: Headers): string | undefined {
  const bearer = (headers.get('authorization') ?? '').match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? '';
  const actual = headers.get('X-API-Key')?.trim() || bearer;
  if (!actual) return undefined;
  for (const [tenantId, expected] of Object.entries(parseTokens(process.env.ORACLE_TENANT_API_KEYS ?? ''))) {
    if (tenantId === '*') continue;
    if (expected && safeEqual(actual, expected)) {
      if (!isValid(tenantId)) throw new Error('invalid tenant id');
      return tenantId;
    }
  }
  return undefined;
}

function fromHeaders(headers: Headers): string | undefined {
  let resolved: string | undefined;
  for (const name of TENANT_ID_HEADERS) {
    const tenant = headers.get(name)?.trim();
    if (!tenant) continue;
    if (!isValid(tenant)) throw new Error('invalid tenant id');
    if (resolved && resolved !== tenant) throw new Error('conflicting tenant headers');
    resolved = tenant;
  }
  return resolved;
}

/** The tenant of a request, or undefined for none. Throws the same Error texts core answers with (status 400). */
export function tenantOf(headers: Headers): string | undefined {
  const explicit = fromHeaders(headers), key = fromApiKey(headers);
  if (explicit && key && explicit !== key) throw new Error('conflicting tenant credentials');
  const tenantId = explicit ?? key;
  if (!tenantId) return undefined;
  const tokens = parseTokens(process.env.ORACLE_TENANT_TOKENS ?? '');
  const expected = tokens[tenantId] ?? tokens['*'];
  if (!expected) return tenantId;
  const actual = headers.get(TENANT_TOKEN_HEADER)?.trim() ?? '';
  if (!actual) throw new Error('tenant token required');
  if (!safeEqual(actual, expected)) throw new Error('invalid tenant token');
  return tenantId;
}

/** The tenant a write belongs to: the request's, else 'default' (core's tenantIdForWrite). */
export const activeTenant = (tenant: string | undefined): string => tenant ?? DEFAULT_TENANT_ID;
