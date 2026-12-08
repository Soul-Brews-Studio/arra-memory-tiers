import { useEffect, useMemo, useState } from 'react';
import { AppLink as Link, EmptyState, PageHeader, PageShell, UI } from '@arra/ui';
import type { PageProps } from './types';
import { approveSuggestion, listConsolidationSuggestions, rejectSuggestion, type ApiUrl } from './memoryApi';
import { queueSummary, type ConsolidationSuggestion } from './consolidationModel';
import { QueueSummary, SuggestionCard } from './SuggestionCard';
import { ErrorNote, ghostButtonClass } from './ui';

type LoadState = 'loading' | 'ready' | 'error';
type ReviewAction = 'approve' | 'reject';

export type QueueClient = {
  list: () => Promise<ConsolidationSuggestion[]>;
  approve: (item: ConsolidationSuggestion) => Promise<void>;
  reject: (item: ConsolidationSuggestion) => Promise<void>;
};

export const consolidationQueueClient = (api: ApiUrl): QueueClient => ({
  list: () => listConsolidationSuggestions(api, 50),
  approve: (item) => approveSuggestion(api, item),
  reject: (item) => rejectSuggestion(api, item),
});

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * /memory/heat/consolidation — human review of supersede suggestions from the consolidation worker.
 * Approve runs the supersede server-side and writes an audit row; reject is audited and hidden from the queue.
 */
export function MemoryConsolidation({ host, client, initialSuggestions }: {
  host: PageProps['host']; client?: QueueClient; initialSuggestions?: ConsolidationSuggestion[];
}) {
  const live = useMemo(() => client ?? consolidationQueueClient(host.api), [client, host]);
  const [state, setState] = useState<LoadState>(initialSuggestions ? 'ready' : 'loading');
  const [items, setItems] = useState<ConsolidationSuggestion[]>(initialSuggestions ?? []);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<Record<string, ReviewAction>>({});

  useEffect(() => {
    if (initialSuggestions) return;
    let active = true;
    setState('loading');
    live.list()
      .then((next) => { if (active) { setItems(next); setState('ready'); } })
      .catch((err) => { if (active) { setError(message(err)); setState('error'); } });
    return () => { active = false; };
  }, [live, initialSuggestions]);

  const summary = useMemo(() => queueSummary(items), [items]);

  async function review(item: ConsolidationSuggestion, action: ReviewAction) {
    setBusy((current) => ({ ...current, [item.id]: action }));
    setError('');
    try {
      if (action === 'approve') await live.approve(item);
      else await live.reject(item);
      setItems((current) => current.filter((candidate) => candidate.id !== item.id));
      setNotice(`${action === 'approve' ? 'Approved' : 'Rejected'} ${item.original.id} → ${item.suggested.id}.`);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(({ [item.id]: _done, ...rest }) => rest);
    }
  }

  return (
    <PageShell width="wide">
      <PageHeader
        title="Consolidation review queue"
        subtitle="Approve only when the suggested document is the better current source — approving supersedes the original."
        actions={<Link to="/memory/heat" className={ghostButtonClass}>Memory dashboard</Link>}
      />
      <div className="mem:grid mem:min-w-0 mem:gap-4">
        <QueueSummary {...summary} />
        {notice ? <p role="status" className="mem:rounded-xl mem:border mem:border-emerald-400/30 mem:bg-emerald-400/10 mem:px-4 mem:py-3 mem:text-sm mem:font-mono mem:text-emerald-300">{notice}</p> : null}
        {error && state !== 'error' ? <ErrorNote>{error}</ErrorNote> : null}
        {state === 'loading' ? <p className="mem:text-sm mem:font-mono mem:text-white/30">Loading pending memory consolidation suggestions…</p> : null}
        {state === 'error' ? <EmptyState title="Consolidation queue unavailable">{error}</EmptyState> : null}
        {state === 'ready' && !items.length ? (
          <EmptyState title="No pending reviews">Memory consolidation has no supersede suggestions awaiting human review.</EmptyState>
        ) : null}
        <section className="mem:grid mem:gap-3" aria-label="Pending supersede suggestions">
          {items.map((item) => (
            <SuggestionCard key={item.id} item={item} actions={(
              <>
                <button className={UI.btn} disabled={Boolean(busy[item.id])} type="button" onClick={() => void review(item, 'reject')}>
                  {busy[item.id] === 'reject' ? 'Rejecting…' : 'Reject'}
                </button>
                <button className={UI.btnPrimary} disabled={Boolean(busy[item.id])} type="button" onClick={() => void review(item, 'approve')}>
                  {busy[item.id] === 'approve' ? 'Approving…' : 'Approve'}
                </button>
              </>
            )} />
          ))}
        </section>
      </div>
    </PageShell>
  );
}
