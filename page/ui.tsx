// Small building blocks for the memory pages, in old Studio's flat dark vocabulary
// (rounded-xl, border-white/[0.08], bg-white/[0.03], font-mono labels, #64b5f6 accent).
import { useId, type ReactNode } from 'react';
import { UI } from '@arra/ui';

export type Tone = 'accent' | 'good' | 'warn' | 'bad' | 'muted';

const chipTones: Record<Tone, string> = {
  accent: 'mem:border-[#64b5f6]/30 mem:bg-[#64b5f6]/10 mem:text-[#64b5f6]',
  good: 'mem:border-emerald-400/30 mem:bg-emerald-400/10 mem:text-emerald-300',
  warn: 'mem:border-amber-400/30 mem:bg-amber-400/10 mem:text-amber-300',
  bad: 'mem:border-red-400/30 mem:bg-red-400/10 mem:text-red-300',
  muted: 'mem:border-white/[0.08] mem:bg-white/[0.03] mem:text-white/50',
};

const fillTones: Record<Tone, string> = {
  accent: 'mem:bg-[#64b5f6]',
  good: 'mem:bg-emerald-400',
  warn: 'mem:bg-amber-400',
  bad: 'mem:bg-red-400',
  muted: 'mem:bg-white/30',
};

export const panelClass = 'mem:rounded-xl mem:border mem:border-white/[0.08] mem:bg-white/[0.03]';
export const labelClass = 'mem:text-[10px] mem:font-mono mem:uppercase mem:tracking-wider mem:text-white/40';
export const inputClass = `${UI.input} mem:min-w-0 mem:font-mono`;
export const buttonClass = UI.btnPrimary;
export const ghostButtonClass = UI.btn;

export function Chip({ tone = 'muted', children, label }: { tone?: Tone; children: ReactNode; label?: string }) {
  return (
    <span aria-label={label} className={`mem:inline-flex mem:items-center mem:rounded mem:border mem:px-1.5 mem:py-0.5 mem:text-[10px] mem:font-mono ${chipTones[tone]}`}>
      {children}
    </span>
  );
}

export function StatTile({ label, value, detail, tone = 'muted' }: { label: string; value: ReactNode; detail?: ReactNode; tone?: Tone }) {
  const valueTone = tone === 'muted' ? 'mem:text-white' : chipTones[tone].split(' ').at(-1);
  return (
    <div className={`${panelClass} mem:min-w-0 mem:px-4 mem:py-3`}>
      <div className={labelClass}>{label}</div>
      <div className={`mem:mt-1 mem:text-2xl mem:font-mono mem:font-bold ${valueTone}`}>{value}</div>
      {detail ? <div className="mem:mt-0.5 mem:truncate mem:text-xs mem:font-mono mem:text-white/35">{detail}</div> : null}
    </div>
  );
}

export function clampPercent(percent: number): number {
  return Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
}

export function MeterBar({ label, valueText, percent, tone = 'accent', description }: {
  label: string; valueText: string; percent: number; tone?: Tone; description?: string;
}) {
  const labelId = useId();
  const bounded = clampPercent(percent);
  const rounded = Math.round(bounded);
  return (
    <div className="mem:grid mem:min-w-0 mem:gap-1.5">
      <div className="mem:flex mem:items-center mem:justify-between mem:gap-3 mem:text-xs mem:font-mono">
        <span id={labelId} className="mem:text-white/45">{label}</span>
        <span className="mem:text-white/80">{valueText}</span>
      </div>
      <div
        aria-labelledby={labelId}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={rounded}
        aria-valuetext={`${valueText} · ${rounded}%`}
        className="mem:h-1.5 mem:overflow-hidden mem:rounded-full mem:bg-white/[0.06]"
        role="meter"
      >
        <div className={`mem:h-full mem:rounded-full ${fillTones[tone]}`} style={{ width: `${Math.max(3, bounded).toFixed(0)}%` }} />
      </div>
      {description ? <p className="mem:text-[11px] mem:text-white/35">{description}</p> : null}
    </div>
  );
}

export function SectionTitle({ eyebrow, title, children }: { eyebrow: string; title: string; children?: ReactNode }) {
  return (
    <div className="mem:mb-3">
      <div className={labelClass}>{eyebrow}</div>
      <h2 className="mem:mt-1 mem:text-base mem:font-bold mem:text-white">{title}</h2>
      {children ? <p className="mem:mt-1 mem:text-xs mem:text-white/45">{children}</p> : null}
    </div>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return <p role="alert" className="mem:rounded-xl mem:border mem:border-red-400/30 mem:bg-red-400/10 mem:px-4 mem:py-3 mem:text-sm mem:font-mono mem:text-red-300">{children}</p>;
}
