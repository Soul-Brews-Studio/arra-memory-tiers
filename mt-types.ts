// The shapes the memory store, ranking and routes share. Copied from arra core's routes/memory/store.ts (types only).
import type { MemoryTier } from './mt-salience.ts';

export type { MemoryTier };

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
