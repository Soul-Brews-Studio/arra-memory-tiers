// Which of the two pages a path asks for: one bundle serves /memory/heat and /memory/heat/consolidation (plugin.json names it twice).
// They sat at /memory until 2026-12-08, when arra core's memory tiers took /memory (arra-oracle-v3#3165).
/** True for /memory/heat/consolidation under any base path (`/arra/memory/heat/consolidation/`). */
export const isConsolidation = (pathname: string): boolean => /\/memory\/heat\/consolidation\/?$/.test(pathname);
