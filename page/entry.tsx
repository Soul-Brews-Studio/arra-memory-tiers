// The bundle's entry (build.ts makes memory.page.mjs from it): the Studio renders `Page` in its own React tree with props
// { host, options, params }. react, react-router-dom and @arra/ui are the Studio's own copies (docs/design/plugin-sdk.md).
// plugin.json names this one bundle for both /memory/heat and /memory/heat/consolidation; the path tells which of the two to draw.
import { useLocation } from 'react-router-dom';
import { MemoryConsolidation } from './MemoryConsolidation';
import { MemoryDashboard } from './MemoryDashboard';
import { isConsolidation } from './route';
import type { PageProps } from './types';

function Page(props: PageProps) {
  const { pathname } = useLocation();
  return isConsolidation(pathname) ? <MemoryConsolidation host={props.host} /> : <MemoryDashboard {...props} />;
}

export default { name: 'memory-tiers', Page };
