import { useCallback, useEffect, useState } from 'react';
import { api, type Approval, type Business, type ScoreExplanation } from './api';
import { Shell, type View } from './Shell';
import { Queue } from './Queue';
import { Settings } from './Settings';
import { Board } from './Board';
import { Activity } from './Activity';
import { Performance } from './Performance';
import { c, font, displayTitle } from './theme';

type Item = { approval: Approval; business: Business | null; score: ScoreExplanation | null };

/** Until costs have been measured over ~10 audits there is no real ceiling, so the
 *  meter shows spend against a placeholder. Set the real cap in `budget_periods`. */
const PLACEHOLDER_CEILING = 60;

export default function App() {
  const [queue, setQueue] = useState<Approval[]>([]);
  const [current, setCurrent] = useState<Item | null>(null);
  const [spend, setSpend] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // ?view=settings deep-links the screen. One operator, no router — a query param is
  // the whole requirement.
  const [view, setView] = useState<View>(() => {
    const requested = new URLSearchParams(window.location.search).get('view');
    const known: View[] = ['queue', 'board', 'log', 'perf', 'settings'];
    return known.includes(requested as View) ? (requested as View) : 'queue';
  });

  const refresh = useCallback(async () => {
    try {
      const [{ approvals }, costs] = await Promise.all([api.listApprovals(), api.getCosts()]);
      setQueue(approvals);
      setSpend(costs.total);
      setCurrent(approvals[0] ? await api.getApproval(approvals[0].id) : null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => void refresh(), [refresh]);

  return (
    <Shell
      pending={queue.length}
      spend={spend}
      ceiling={PLACEHOLDER_CEILING}
      view={view}
      onNavigate={(next) => {
        setView(next);
        const url = new URL(window.location.href);
        if (next === 'queue') url.searchParams.delete('view');
        else url.searchParams.set('view', next);
        window.history.replaceState({}, '', url);
      }}
    >
      {/* Above the screen switch, so a failed stage move on the board is as visible as
          a failed approval in the queue. */}
      {error && (
        <div
          style={{
            borderRadius: 12,
            padding: '12px 16px',
            marginBottom: 18,
            background: 'rgba(232,106,124,.1)',
            border: '1px solid rgba(232,106,124,.4)',
            color: '#F7C6CD',
            fontSize: 13,
          }}
        >
          {error}
        </div>
      )}

      {view === 'settings' ? (
        <Settings />
      ) : view === 'board' ? (
        <Board onError={setError} />
      ) : view === 'log' ? (
        <Activity onError={setError} />
      ) : view === 'perf' ? (
        <Performance onError={setError} />
      ) : (
      <>
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          gap: 24,
          marginBottom: 22,
        }}
      >
        <div>
          <h1 style={{ ...displayTitle, margin: 0, fontSize: 24 }}>Approval queue</h1>
          <p style={{ margin: '6px 0 0', fontSize: 13, color: c.slate }}>
            {loading
              ? 'Loading…'
              : queue.length === 0
                ? 'Nothing waiting.'
                : `${queue.length} item${queue.length === 1 ? '' : 's'} · nothing sends without you`}
          </p>
        </div>

        {queue.length > 0 && (
          <div style={{ display: 'flex', gap: 8, fontFamily: font.mono, fontSize: 11, color: c.mint }}>
            <span style={chip}>A approve</span>
          </div>
        )}
      </div>

      {!loading && queue.length === 0 && !error && <QueueClear />}

      {current && (
        <Queue key={current.approval.id} item={current} onDecided={refresh} onError={setError} />
      )}
      </>
      )}
    </Shell>
  );
}

/** The design calls the empty state the reward. It should read as one. */
function QueueClear() {
  return (
    <div style={{ padding: '72px 0', textAlign: 'center' }}>
      <p style={{ ...displayTitle, margin: 0, fontSize: 28, color: c.paper }}>Queue clear</p>
      <p style={{ margin: '10px 0 0', fontSize: 13.5, color: c.slate, lineHeight: 1.6 }}>
        Nothing is waiting on you.
        <br />
        Run <code style={{ fontFamily: font.mono, color: c.lilac }}>npm run discover hvac</code>, then{' '}
        <code style={{ fontFamily: font.mono, color: c.lilac }}>npm run audit -- --all</code>.
      </p>
    </div>
  );
}

const chip: React.CSSProperties = {
  padding: '5px 9px',
  borderRadius: 7,
  background: 'rgba(255,255,255,.05)',
  border: '1px solid rgba(255,255,255,.07)',
};
