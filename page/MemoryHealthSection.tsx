import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { searchMemoryHealth, type ApiUrl } from './memoryApi';
import { memoryHealthStatus } from './memorySignals';
import { MemoryHealthPanel } from './MemoryHealthPanel';
import { MemoryInsights } from './MemoryInsights';
import { UI } from '@arra/ui';
import { ErrorNote, SectionTitle } from './ui';

type SearchState = 'idle' | 'loading' | 'ready' | 'error';

/**
 * Search-driven health view. The query lives in `?q=` so a health view is linkable.
 * /api/memory/search needs sqlite-vec; without it the server answers 503 and this shows the reason.
 */
export function MemoryHealthSection({ api }: { api: ApiUrl }) {
  const [params, setParams] = useSearchParams();
  const routeQuery = params.get('q') ?? '';
  const [query, setQuery] = useState(routeQuery);
  const [results, setResults] = useState<Record<string, unknown>[]>([]);
  const [state, setState] = useState<SearchState>('idle');
  const [error, setError] = useState('');

  useEffect(() => {
    setQuery(routeQuery);
    const q = routeQuery.trim();
    if (!q) { setResults([]); setError(''); setState('idle'); return; }
    let active = true;
    setState('loading');
    setError('');
    searchMemoryHealth(api, q, 20)
      .then((response) => { if (active) { setResults(response.results); setState('ready'); } })
      .catch((err) => { if (active) { setResults([]); setError(err instanceof Error ? err.message : String(err)); setState('error'); } });
    return () => { active = false; };
  }, [api, routeQuery]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = new URLSearchParams(params);
    if (query.trim()) next.set('q', query.trim()); else next.delete('q');
    setParams(next, { replace: false });
  }

  return (
    <section className="mem:grid mem:min-w-0 mem:gap-4" aria-labelledby="memory-health-search-title">
      <div>
        <SectionTitle eyebrow="memory search" title="Memory health">
          Inspect heat-score, last-recalled and recall counts from memory search results.
        </SectionTitle>
        <form aria-label="Memory health search form" role="search" className="mem:flex mem:flex-col mem:gap-2 mem:sm:flex-row" onSubmit={submit}>
          <input aria-label="Memory search query" className={`${UI.input} mem:flex-1`} placeholder="Search memory health…" type="search"
            value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
          <button className={UI.btnPrimary} disabled={state === 'loading' || !query.trim()} type="submit">
            {state === 'loading' ? 'Inspecting…' : 'Inspect health'}
          </button>
        </form>
        <p className="mem:mt-2 mem:text-xs mem:font-mono mem:text-white/40">{memoryHealthStatus(state, routeQuery.trim(), results.length)}</p>
      </div>
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      <MemoryHealthPanel results={results} ready={state === 'ready'} />
      <MemoryInsights results={results} />
    </section>
  );
}
