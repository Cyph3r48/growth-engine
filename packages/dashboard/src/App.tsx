/**
 * The approval queue. This is the throttle — the whole reason the dashboard exists.
 *
 * The screen is built around one job: decide whether this audit is something you'd
 * actually send to this business. So the evidence sits next to the claim, the copy is
 * editable in place, and rejecting always costs you one word of explanation.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, type Approval, type Business, type Scene } from './api';

const SCENE_ORDER = ['hook', 'intro', 'finding', 'gap', 'revenue', 'close'] as const;

export default function App() {
  const [queue, setQueue] = useState<Approval[]>([]);
  const [selected, setSelected] = useState<{ approval: Approval; business: Business | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async (keepId?: string) => {
    try {
      const { approvals } = await api.listApprovals();
      setQueue(approvals);
      const next = keepId ? approvals.find((a) => a.id === keepId) : approvals[0];
      setSelected(next ? await api.getApproval(next.id) : null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => void refresh(), [refresh]);

  const select = async (id: string) => {
    try {
      setSelected(await api.getApproval(id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  if (loading) return <main className="empty">Loading…</main>;

  return (
    <div className="layout">
      <aside>
        <header>
          <h1>Approval queue</h1>
          <span className="count">{queue.length}</span>
        </header>

        {queue.length === 0 ? (
          <p className="empty-note">
            Nothing waiting. Run <code>npm run discover hvac</code> then{' '}
            <code>npm run audit -- --all</code>.
          </p>
        ) : (
          <ul>
            {queue.map((item) => (
              <li key={item.id}>
                <button
                  className={selected?.approval.id === item.id ? 'active' : ''}
                  onClick={() => select(item.id)}
                >
                  <strong>{(item.payload.props?.businessName as string) ?? item.place_id}</strong>
                  <span className="meta">
                    {item.kind} · {item.evidence.finding_type ?? '—'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>

      <main>
        {error && <div className="error">{error}</div>}
        {selected ? (
          <Review
            key={selected.approval.id}
            approval={selected.approval}
            business={selected.business}
            onDecided={() => refresh()}
            onError={setError}
          />
        ) : (
          !error && <p className="empty">Nothing to review.</p>
        )}
      </main>
    </div>
  );
}

function Review({
  approval,
  business,
  onDecided,
  onError,
}: {
  approval: Approval;
  business: Business | null;
  onDecided: () => void;
  onError: (message: string) => void;
}) {
  const original = approval.edited_payload ?? approval.payload;
  const [scenes, setScenes] = useState<Record<string, Scene>>(original.scenes ?? {});
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const edited = JSON.stringify(scenes) !== JSON.stringify(original.scenes ?? {});
  const props = (original.props ?? {}) as Record<string, unknown>;
  const evidence = approval.evidence;

  const decide = async (action: 'approve' | 'reject') => {
    setBusy(true);
    try {
      if (action === 'approve') {
        await api.approve(approval.id, edited ? { ...original, scenes } : undefined);
      } else {
        await api.reject(approval.id, reason);
      }
      onDecided();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <article>
      <header className="business">
        <h2>{(props.businessName as string) ?? approval.place_id}</h2>
        <p>
          {business?.city ?? '—'} · {business?.rating ?? '—'}★ from {business?.review_count ?? '—'} reviews
          {business?.discovery_score !== null && business?.discovery_score !== undefined
            ? ` · score ${business.discovery_score}`
            : ''}
        </p>
        <p className="owner">
          {business?.owner_name
            ? `Owner: ${business.owner_name} (${business.owner_name_confidence})`
            : 'Owner unknown — the script opens without a name.'}
        </p>
      </header>

      {original.warnings?.map((warning) => (
        <div className="warn" key={warning}>
          {warning}
        </div>
      ))}

      <section className="evidence">
        <h3>Evidence</h3>
        <p className="finding-type">
          {evidence.finding_type ?? 'no finding type'}
          {evidence.after_hours ? ' · after-hours' : ''}
          {evidence.generator ? ` · script from ${evidence.generator}` : ''}
        </p>

        <p className="note">
          Reviews the finding is based on. These are internal — the script paraphrases
          them and must never quote them.
        </p>
        <ul className="reviews">
          {(evidence.matched_reviews ?? []).map((review) => (
            <li key={review.index}>
              <span className="stars">{review.rating ?? '—'}★</span>
              <span className="date">{review.publishTime?.slice(0, 10) ?? 'undated'}</span>
              <span className="text">{review.text}</span>
              <span className="matched">matched: {review.matchedPhrases.join(', ')}</span>
            </li>
          ))}
        </ul>

        {evidence.revenue_method && (
          <>
            <h4>How the range was calculated</h4>
            <p className="model">{evidence.revenue_method.model}</p>
            <ul className="inputs">
              {Object.entries(evidence.revenue_method.inputs ?? {}).map(([key, value]) => (
                <li key={key}>
                  <span>{key.replace(/_/g, ' ')}</span>
                  <strong>{String(value)}</strong>
                </li>
              ))}
            </ul>
            <p className="sources">{String(evidence.revenue_method.sources ?? '')}</p>
          </>
        )}
      </section>

      <section className="script">
        <h3>Script {edited && <span className="edited">edited</span>}</h3>
        {SCENE_ORDER.filter((key) => scenes[key]).map((key) => (
          <div className="scene" key={key}>
            <label>
              <span className="scene-name">{key}</span>
              <input
                value={scenes[key]!.onScreen}
                onChange={(e) =>
                  setScenes({ ...scenes, [key]: { ...scenes[key]!, onScreen: e.target.value } })
                }
                aria-label={`${key} on-screen text`}
              />
            </label>
            <textarea
              value={scenes[key]!.voiceover}
              rows={3}
              onChange={(e) =>
                setScenes({ ...scenes, [key]: { ...scenes[key]!, voiceover: e.target.value } })
              }
              aria-label={`${key} voiceover`}
            />
          </div>
        ))}
      </section>

      <footer className="decide">
        <button className="approve" disabled={busy} onClick={() => decide('approve')}>
          {edited ? 'Approve with edits' : 'Approve'}
        </button>

        <div className="reject">
          <input
            placeholder="reason (one word is enough)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-label="rejection reason"
          />
          <button disabled={busy || !reason.trim()} onClick={() => decide('reject')}>
            Reject
          </button>
        </div>
      </footer>
      <p className="hint">
        Approving moves this business to <code>audited</code>. Nothing is sent — sending
        arrives with WP-9.
      </p>
    </article>
  );
}
