import {
  confidenceValue, heatBand, heatLabel, heatValue, lastRecalledLabel, memorySignalFor,
  supersedeEdge, titleOf, validWindow, type SupersedeEdge,
} from './memorySignals';
import { Chip, MeterBar, SectionTitle, panelClass, type Tone } from './ui';

const bandTones: Record<ReturnType<typeof heatBand>, Tone> = { hot: 'good', warm: 'accent', cold: 'bad', pending: 'warn' };
const cellTones: Record<Tone, string> = {
  good: 'mem:border-emerald-400/30 mem:bg-emerald-400/10 mem:text-emerald-300',
  accent: 'mem:border-[#64b5f6]/30 mem:bg-[#64b5f6]/10 mem:text-[#64b5f6]',
  bad: 'mem:border-red-400/30 mem:bg-red-400/10 mem:text-red-300',
  warn: 'mem:border-amber-400/30 mem:bg-amber-400/10 mem:text-amber-300',
  muted: 'mem:border-white/[0.08] mem:bg-white/[0.03] mem:text-white/50',
};

function keyOf(result: unknown, i: number): string {
  const id = (result as { id?: unknown })?.id;
  return typeof id === 'string' ? id : `${titleOf(result)}-${i}`;
}

function HeatHeatmap({ results }: { results: unknown[] }) {
  return (
    <section aria-labelledby="memory-heatmap-title" className={`${panelClass} mem:px-5 mem:py-4`}>
      <SectionTitle eyebrow="heat heatmap" title="Recall heat by memory" />
      <div className="mem:grid mem:min-w-0 mem:gap-2 mem:sm:grid-cols-2 mem:xl:grid-cols-4" role="list" aria-label="Memory heatmap cells">
        {results.map((result, i) => {
          const heat = heatValue(result);
          return (
            <article key={keyOf(result, i)} role="listitem" aria-label={`${titleOf(result)} heat ${heatLabel(heat)}`}
              className={`mem:min-w-0 mem:rounded-lg mem:border mem:px-3 mem:py-2.5 ${cellTones[bandTones[heatBand(heat)]]}`}>
              <p className="mem:truncate mem:font-mono mem:text-xs mem:font-bold">{titleOf(result)}</p>
              <p className="mem:mt-1.5 mem:font-mono mem:text-xl mem:font-bold">{heatLabel(heat)}</p>
              <p className="mem:mt-0.5 mem:text-[10px] mem:font-mono mem:opacity-70">last recalled {lastRecalledLabel(memorySignalFor(result).lastRecalled)}</p>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function ConfidenceBars({ results }: { results: unknown[] }) {
  return (
    <section aria-labelledby="memory-confidence-title" className={`${panelClass} mem:px-5 mem:py-4`}>
      <SectionTitle eyebrow="confidence" title="Confidence bars" />
      <div className="mem:grid mem:gap-3">
        {results.map((result, i) => {
          const confidence = confidenceValue(result);
          const heat = heatValue(result) ?? 0;
          return (
            <article key={keyOf(result, i)} className="mem:grid mem:min-w-0 mem:gap-2" aria-label={`${titleOf(result)} confidence and heat`}>
              <h3 className="mem:truncate mem:font-mono mem:text-xs mem:font-bold mem:text-white/80">{titleOf(result)}</h3>
              <div className="mem:grid mem:min-w-0 mem:gap-3 mem:sm:grid-cols-2">
                <MeterBar label="Confidence" percent={confidence * 100} valueText={`${Math.round(confidence * 100)}%`} tone={confidence >= 0.75 ? 'good' : confidence >= 0.45 ? 'warn' : 'bad'} />
                <MeterBar label="Heat" percent={heat * 100} valueText={heatLabel(heat)} tone={heat >= 0.75 ? 'good' : heat >= 0.4 ? 'accent' : 'warn'} />
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function ValidTimeTimeline({ results }: { results: unknown[] }) {
  const windows = results.map((result) => validWindow(result));
  return (
    <section aria-labelledby="memory-valid-time-title" className={`${panelClass} mem:px-5 mem:py-4`}>
      <SectionTitle eyebrow="valid-time" title="Valid-time timeline" />
      <ol className="mem:grid mem:gap-2" aria-label="Valid-time memory windows">
        {windows.map((item, i) => (
          <li key={`${item.title}-${i}`} className="mem:flex mem:min-w-0 mem:items-center mem:justify-between mem:gap-3 mem:rounded-lg mem:border mem:border-white/[0.06] mem:px-3 mem:py-2">
            <div className="mem:min-w-0">
              <p className="mem:truncate mem:font-mono mem:text-xs mem:font-bold mem:text-white/80">{item.title}</p>
              <p className="mem:mt-0.5 mem:text-[11px] mem:font-mono mem:text-white/40">{item.start ?? 'unknown start'} → {item.end ?? 'open-ended'}</p>
            </div>
            <Chip tone={item.active ? 'good' : 'warn'}>{item.active ? 'valid now' : 'outside window'}</Chip>
          </li>
        ))}
      </ol>
    </section>
  );
}

function SupersedeChain({ results }: { results: unknown[] }) {
  const edges = results.map(supersedeEdge).filter((edge): edge is SupersedeEdge => Boolean(edge));
  return (
    <section aria-labelledby="memory-supersede-title" className={`${panelClass} mem:px-5 mem:py-4`}>
      <SectionTitle eyebrow="supersede chain" title="Supersede-chain viewer" />
      <div className="mem:grid mem:gap-2" role="list" aria-label="Supersede chains">
        {edges.length ? edges.map((edge) => (
          <article key={`${edge.from}:${edge.to}`} role="listitem" className="mem:min-w-0 mem:rounded-lg mem:border mem:border-amber-400/30 mem:bg-amber-400/10 mem:px-3 mem:py-2 mem:text-amber-300">
            <p className="mem:break-all mem:font-mono mem:text-xs mem:font-bold">{edge.from} → {edge.to}</p>
            <p className="mem:mt-1 mem:text-[11px] mem:font-mono mem:opacity-80">{edge.at ? `superseded ${edge.at}` : 'supersede time pending'}{edge.reason ? ` · ${edge.reason}` : ''}</p>
          </article>
        )) : <p className="mem:text-xs mem:font-mono mem:text-white/35" role="status">No supersede links in these results.</p>}
      </div>
    </section>
  );
}

/** Per-result visualisations for a memory search. Renders nothing until there are results. */
export function MemoryInsights({ results }: { results: unknown[] }) {
  if (!results.length) return null;
  return (
    <div className="mem:grid mem:min-w-0 mem:gap-4">
      <HeatHeatmap results={results} />
      <div className="mem:grid mem:min-w-0 mem:gap-4 mem:xl:grid-cols-2">
        <ConfidenceBars results={results} />
        <ValidTimeTimeline results={results} />
      </div>
      <SupersedeChain results={results} />
    </div>
  );
}
