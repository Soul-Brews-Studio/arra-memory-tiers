// Types for what the Studio lends a page bundle (frontend/shared-ui/src/plugin-ui.ts): exactly these names, no more.
// A stub for `tsc` here; the real module is the Studio's, mapped by its import map at run time.
declare module '@arra/ui' {
  import type { ReactNode } from 'react';
  export function PageShell(props: { children: ReactNode; width?: 'reading' | 'wide' | 'form' | 'full'; className?: string }): ReactNode;
  export function PageHeader(props: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }): ReactNode;
  export function EmptyState(props: { title: ReactNode; children?: ReactNode }): ReactNode;
  export function AppLink(props: { to: string; className?: string; children?: ReactNode }): ReactNode;
  export function Segmented(props: { label: string; items: Array<{ key: string; label: string }>; value: string; onChange: (key: string) => void }): ReactNode;
  export function PillRow(props: { label: string; children: ReactNode }): ReactNode;
  export function pillClass(selected: boolean): string;
  export const UI: Record<'btn' | 'btnPrimary' | 'btnDanger' | 'btnGhost' | 'btnXs' | 'input' | 'select' | 'textarea' | 'badge' | 'toggle' | 'checkbox', string>;
}

// The two router hooks the page uses (the Studio lends react-router-dom as a short list: docs/design/plugin-sdk.md).
declare module 'react-router-dom' {
  export function useLocation(): { pathname: string; search: string; hash: string };
  export function useSearchParams(): [URLSearchParams, (next: URLSearchParams, options?: { replace?: boolean }) => void];
}
