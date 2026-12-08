// Which of the two pages a path asks for: one bundle serves /memory and /memory/consolidation (plugin.json names it twice).
/** True for /memory/consolidation under any base path (`/arra/memory/consolidation/`). */
export const isConsolidation = (pathname: string): boolean => /\/memory\/consolidation\/?$/.test(pathname);
