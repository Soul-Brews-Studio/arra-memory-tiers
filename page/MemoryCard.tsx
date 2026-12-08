import {
  isBounded, memoryHeat, memoryPreview, memoryRank, percentText, rankTone,
  validTimeScore, validTimeWindow, type RankedMemory,
} from './memoryModel';
import { Chip, MeterBar, labelClass, panelClass, type Tone } from './ui';

const rankTones: Record<ReturnType<typeof rankTone>, Tone> = { good: 'good', fair: 'warn', poor: 'bad' };

/** One memory: preview, rank, provenance/heat/usage chips and its valid-time window. */
export function MemoryCard({ memory }: { memory: RankedMemory }) {
  const rank = memoryRank(memory);
  const validScore = validTimeScore(memory);
  const bounded = isBounded(memory);
  const usage = memory.confidence?.usageCount;
  return (
    <article className={`${panelClass} mem:min-w-0 mem:px-5 mem:py-4`}>
      <div className="mem:flex mem:flex-col mem:gap-3 mem:sm:flex-row mem:sm:items-start mem:sm:justify-between">
        <div className="mem:min-w-0">
          <h3 className="mem:break-words mem:font-mono mem:text-sm mem:font-bold mem:text-white">{memory.title || memory.id}</h3>
          <p className="mem:mt-1.5 mem:text-xs mem:leading-5 mem:text-white/55">{memoryPreview(memory.content)}</p>
        </div>
        <Chip tone={rankTones[rankTone(rank)]} label={`Memory rank ${percentText(rank)}`}>rank {percentText(rank)}</Chip>
      </div>

      <div className="mem:mt-3 mem:flex mem:flex-wrap mem:gap-1.5">
        <Chip tone={memory.source ? 'accent' : 'warn'}>{memory.source ? `source ${memory.source}` : 'no source'}</Chip>
        <Chip>confidence {percentText(memory.confidence?.score ?? 0)}{memory.confidence?.label ? ` · ${memory.confidence.label}` : ''}</Chip>
        <Chip>heat {percentText(memoryHeat(memory))}</Chip>
        {usage !== undefined ? <Chip>recalls {usage}</Chip> : null}
        {memory.supersededAt ? <Chip tone="warn">superseded{memory.supersededReason ? ` · ${memory.supersededReason}` : ''}</Chip> : null}
      </div>

      <section aria-label="Memory valid-time" className="mem:mt-3 mem:rounded-lg mem:border mem:border-white/[0.06] mem:px-3 mem:py-2.5">
        <div className="mem:flex mem:flex-wrap mem:items-center mem:justify-between mem:gap-2">
          <div>
            <div className={labelClass}>valid-time</div>
            <p className="mem:mt-0.5 mem:text-xs mem:font-mono mem:text-white/75">{validTimeWindow(memory)}</p>
          </div>
          <Chip tone={bounded ? 'warn' : 'accent'}>{bounded ? 'bounded' : 'open-ended'}</Chip>
        </div>
        <div className="mem:mt-2.5">
          <MeterBar label="Valid-time fit" percent={validScore * 100} valueText={percentText(validScore)} />
        </div>
      </section>

      {memory.tags?.length ? (
        <div className="mem:mt-3 mem:flex mem:flex-wrap mem:gap-1" aria-label="Memory tags">
          {memory.tags.map((tag) => <Chip key={tag}>{tag}</Chip>)}
        </div>
      ) : null}
    </article>
  );
}
