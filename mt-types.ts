// The shapes the memory store, ranking and routes share. Copied from arra core's routes/memory/store.ts (types only).
import type { MemoryTier } from './mt-salience.ts';

export type { MemoryTier };

/** The tenant a write belongs to: the request's (host.tenant.current()), else 'default' (what host.tenant.id() gives). */
export const DEFAULT_TENANT_ID = 'default';
export const activeTenant = (tenant: string | undefined): string => tenant ?? DEFAULT_TENANT_ID;

export type MemoryInput = {
  content: string;
  title?: string;
  tags?: string[];
  source?: string;
  tier?: MemoryTier;
  validFrom?: string | number;
  validTo?: string | number | null;
  validUntil?: string | number;
};

export type MemoryRecord = MemoryInput & {
  id: string;
  tenantId?: string;
  createdAt: string;
  updatedAt: string;
  tier?: MemoryTier;
  heatScore?: number;
  usageCount?: number;
  lastAccessedAt?: string;
  validFrom?: string;
  validTo?: string;
  validUntil?: string;
  supersededBy?: string;
  supersededAt?: string;
  supersededReason?: string;
};

export type MemoryTierSummary = {
  counts: Record<MemoryTier, number>;
  total: number;
  items: Record<MemoryTier, MemoryRecord[]>;
};
