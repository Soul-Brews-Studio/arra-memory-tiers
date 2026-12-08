import type { ReactNode } from 'react';
import {
  confidenceContext, confidenceTier, docPreview, isLlmSource, percent, sourceLabel,
  type ConsolidationDoc, type ConsolidationSuggestion,
} from './consolidationModel';
import { Chip, StatTile, labelClass, panelClass, type Tone } from './ui';

const tierTones: Record<ReturnType<typeof confidenceTier>, Tone> = { high: 'good', medium: 'warn', low: 'muted' };

function DocBlock({ label, doc }: { label: string; doc: ConsolidationDoc }) {
  return (
    <div className="mem:min-w-0 mem:rounded-lg mem:border mem:border-white/[0.06] mem:bg-white/[0.02] mem:px-4 mem:py-3">
      <div className={labelClass}>{label}</div>
      <h3 className="mem:mt-1.5 mem:break-words mem:font-mono mem:text-sm mem:font-bold mem:text-white">{doc.title}</h3>
      <p className="mem:mt-1.5 mem:line-clamp-3 mem:text-xs mem:text-white/50">{docPreview(doc)}</p>
      <p className="mem:mt-2 mem:break-all mem:font-mono mem:text-[10px] mem:text-white/30">{doc.id}</p>
    </div>
  );
}

/** One pending supersede suggestion: original vs. suggested doc, why, and the review actions. */
export function SuggestionCard({ item, actions }: { item: ConsolidationSuggestion; actions: ReactNode }) {
  return (
    <article className={`${panelClass} mem:px-5 mem:py-4`}>
      <div className="mem:flex mem:flex-col mem:gap-3 mem:lg:flex-row mem:lg:items-start mem:lg:justify-between">
        <div className="mem:min-w-0">
          <div className="mem:flex mem:flex-wrap mem:items-center mem:gap-1.5">
            <Chip tone={tierTones[confidenceTier(item.confidence)]}>{percent(item.confidence)} confidence</Chip>
            <Chip tone={isLlmSource(item) ? 'accent' : 'muted'}>{sourceLabel(item)}</Chip>
          </div>
          <p className="mem:mt-2 mem:text-[11px] mem:font-mono mem:text-white/40">{confidenceContext(item)}</p>
          <div className="mem:mt-2.5">
            <div className={labelClass}>Review reason</div>
            <p className="mem:mt-1 mem:max-w-3xl mem:text-xs mem:text-white/60">{item.reason}</p>
          </div>
        </div>
        <div className="mem:flex mem:shrink-0 mem:flex-wrap mem:gap-2">{actions}</div>
      </div>
      <div className="mem:mt-4 mem:grid mem:gap-3 mem:lg:grid-cols-[1fr_auto_1fr] mem:lg:items-stretch">
        <DocBlock label="Original doc" doc={item.original} />
        <div className="mem:flex mem:items-center mem:justify-center mem:text-[11px] mem:font-mono mem:text-white/35" aria-hidden="true">superseded by →</div>
        <DocBlock label="Suggested supersede" doc={item.suggested} />
      </div>
    </article>
  );
}

export function QueueSummary({ pending, high, avg }: { pending: number; high: number; avg: number }) {
  return (
    <section className="mem:grid mem:grid-cols-3 mem:gap-3" aria-label="Queue summary">
      <StatTile label="Pending" value={pending} tone="accent" />
      <StatTile label="High confidence" value={high} detail="≥ 85%" tone="good" />
      <StatTile label="Average confidence" value={percent(avg)} />
    </section>
  );
}
