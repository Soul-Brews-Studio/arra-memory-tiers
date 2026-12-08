// A stand-in for the Studio's `@arra/ui` under `bun test`: the same names, plain markup, enough for the copy assertions.
import type { ReactNode } from 'react';

export const arraUi = {
  PageShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  PageHeader: ({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) => (
    <header><h1>{title}</h1><p>{subtitle}</p>{actions}</header>
  ),
  EmptyState: ({ title, children }: { title: ReactNode; children?: ReactNode }) => <section><h2>{title}</h2>{children}</section>,
  AppLink: ({ to, className, children }: { to: string; className?: string; children?: ReactNode }) => <a href={to} className={className}>{children}</a>,
  UI: Object.fromEntries(['btn', 'btnPrimary', 'btnDanger', 'btnGhost', 'btnXs', 'input', 'select', 'textarea', 'badge', 'toggle', 'checkbox'].map((k) => [k, `ui-${k}`])),
};
