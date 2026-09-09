/**
 * The approval queue — the default landing screen and the throttle on everything.
 *
 * Layout ported from the built design: the item on the left, its evidence on the right,
 * approve and reject far apart at the bottom. Accidental approval sends a wrong claim to
 * a real business, so the two controls never sit next to each other.
 *
 * One deliberate departure from the design mock: the outgoing copy panel renders the six
 * scenes as editable fields rather than a single block of prose. Editing copy before
 * approving is the most-used control in Phase 1 — the agent writes a draft, the human
 * decides what actually goes out.
 */
import { useEffect, useRef, useState } from 'react';
import { api, type Approval, type Business, type Scene, type ScoreExplanation } from './api';
import { ScoreArc, type ScoreComponent } from './ScoreArc';
import { c, font, glass, eyebrow, displayTitle } from './theme';

const SCENE_ORDER = ['hook', 'intro', 'finding', 'gap', 'revenue', 'close'] as const;

export function Queue({
  item,
  onDecided,
  onError,
}: {
  item: { approval: Approval; business: Business | null; score: ScoreExplanation | null };
  onDecided: () => void;
  onError: (message: string) => void;
}) {
  const { approval, business, score } = item;
  const original = approval.edited_payload ?? approval.payload;

  const [scenes, setScenes] = useState<Record<string, Scene>>(original.scenes ?? {});
  const [reason, setReason] = useState('');
  const [exit, setExit] = useState<'approve' | 'reject' | null>(null);
  const [busy, setBusy] = useState(false);
  const reasonRef = useRef<HTMLInputElement>(null);

  const edited = JSON.stringify(scenes) !== JSON.stringify(original.scenes ?? {});
  const props = (original.props ?? {}) as Record<string, unknown>;
  const evidence = approval.evidence;
  const topReview = evidence.matched_reviews?.[0];
  // Audit payloads carry the name under props.businessName; borderline payloads put it at
  // the top level. Video approvals carry neither — the business record does. Deciding on
  // `fixture:hvac-113` is deciding blind; every kind must show a real name.
  const borderline = approval.kind === 'borderline_lead';
  const videoItem = approval.kind === 'audit_video';
  const title =
    (props.businessName as string) ??
    (original.name as string) ??
    business?.name ??
    approval.place_id ??
    'Unknown';

  // The public landing page is the artifact being judged — the operator should watch it
  // exactly as a prospect would. The web host's base URL is deployment config: set
  // VITE_VIDEO_BASE at build time on each box (local default assumes a co-located web host).
  const VIDEO_BASE =
    (import.meta.env.VITE_VIDEO_BASE as string | undefined) ?? 'http://localhost:4100';

  const decide = async (action: 'approve' | 'reject') => {
    if (busy) return;
    if (action === 'reject' && !reason.trim()) {
      reasonRef.current?.focus();
      return;
    }
    setBusy(true);
    setExit(action);
    try {
      // 200ms, matching the design's exit wipe — the emotional centre of the tool,
      // and something that happens dozens of times a week. Fast, not luxurious.
      await new Promise((r) => setTimeout(r, 200));
      if (action === 'approve') {
        await api.approve(approval.id, edited ? { ...original, scenes } : undefined);
      } else {
        await api.reject(approval.id, reason);
      }
      onDecided();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
      setExit(null);
      setBusy(false);
    }
  };

  // A approves. Deliberately no single key for reject — rejecting needs a reason typed
  // first, and a one-keystroke destructive action on a queue you're moving through fast
  // is how the wrong thing gets sent.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if (typing || e.metaKey || e.ctrlKey) return;
      if (e.key.toLowerCase() === 'a') {
        e.preventDefault();
        void decide('approve');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const comps: ScoreComponent[] = (score?.factors ?? []).map((f) => ({
    k: f.factor.replace(/_/g, ' '),
    w: f.weight * 100,
    e: f.subscore / 100,
  }));

  const low = Number(props.revenueLow ?? 0);
  const high = Number(props.revenueHigh ?? 0);
  const axis = high > 0 ? high * 1.4 : 1;

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(0,1.05fr) minmax(0,.95fr)',
        gap: 20,
        alignItems: 'start',
        transition: 'transform 200ms cubic-bezier(.2,0,0,1), opacity 200ms cubic-bezier(.2,0,0,1)',
        transform: exit === 'approve' ? 'translateX(40px)' : exit === 'reject' ? 'translateX(-40px)' : 'none',
        opacity: exit ? 0 : 1,
      }}
    >
      {/* ---- the item ---- */}
      <section style={{ ...glass, padding: 26 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 20 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 9, marginBottom: 12 }}>
              <span
                style={{
                  ...eyebrow,
                  padding: '3px 7px',
                  borderRadius: 5,
                  background: 'rgba(185,140,255,.16)',
                  color: c.lilac,
                }}
              >
                {approval.kind}
              </span>
              <span style={{ fontFamily: font.mono, fontSize: 11, color: c.slate }}>
                {borderline ? `score ${String(original.score)}/100` : (evidence.finding_type ?? '—')}
              </span>
              <span style={{ fontFamily: font.mono, fontSize: 10, color: c.slate, opacity: 0.65 }}>
                {approval.place_id}
              </span>
            </div>

            <h2 style={{ ...displayTitle, margin: 0, fontWeight: 500, fontSize: 24 }}>
              {title}
            </h2>
            <p style={{ margin: '7px 0 0', fontSize: 13, color: c.slate }}>
              {[
                business?.city,
                business?.rating ? `${business.rating}★ from ${business.review_count} reviews` : null,
                business?.owner_name
                  ? `owner ${business.owner_name}`
                  : 'owner unknown — script opens without a name',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>

          <ScoreArc score={score?.score ?? null} comps={comps} size={108} />
        </div>

        <div style={{ marginTop: 24, paddingTop: 20, borderTop: `1px solid ${c.hairline}` }}>
          <span style={eyebrow}>{borderline ? 'The question' : 'The finding'}</span>
          <p style={{ margin: '10px 0 0', fontSize: 18, lineHeight: 1.45, textWrap: 'pretty' }}>
            {borderline
              ? ((original.question as string) ?? '—')
              : ((props.findingText as string) ?? '—')}
          </p>
        </div>

        {borderline ? (
          <div style={{ marginTop: 24, paddingTop: 20, borderTop: `1px solid ${c.hairline}` }}>
            <span style={eyebrow}>Why it's borderline</span>
            {(((evidence.notes as string[] | undefined) ?? [])).map((note) => (
              <p
                key={note}
                style={{ margin: '10px 0 0', fontSize: 15, lineHeight: 1.55, textWrap: 'pretty' }}
              >
                {note}
              </p>
            ))}
            <p style={{ margin: '12px 0 0', fontFamily: font.mono, fontSize: 11.5, color: c.slate }}>
              score {String(original.score)} · auto-rejected below {String(original.rejectFloor)} ·
              auto-qualified at {String(original.qualifyThreshold)}
            </p>
          </div>
        ) : videoItem ? (
          <div style={{ marginTop: 24, paddingTop: 20, borderTop: `1px solid ${c.hairline}` }}>
            <span style={eyebrow}>The rendered video</span>
            <p style={{ margin: '10px 0 0', fontSize: 15, lineHeight: 1.55, textWrap: 'pretty' }}>
              Watch the landing page exactly as a prospect would see it, then come back and
              decide.
            </p>
            <p style={{ margin: '14px 0 0' }}>
              <a
                href={`${VIDEO_BASE}/a/${String(original.token)}`}
                target="_blank"
                rel="noreferrer"
                style={{
                  display: 'inline-block',
                  padding: '10px 16px',
                  borderRadius: 9,
                  background: c.violet,
                  color: '#fff',
                  fontSize: 14,
                  fontWeight: 600,
                  textDecoration: 'none',
                }}
              >
                ▶ Watch the landing page ↗
              </a>
            </p>
            <p
              style={{
                margin: '12px 0 0',
                fontFamily: font.mono,
                fontSize: 11.5,
                color: c.slate,
                wordBreak: 'break-all',
              }}
            >
              {Math.round(Number(original.durationS ?? 0))}s · {original.silent ? 'SILENT — no narration' : 'narrated'} ·
              token {String(original.token)}
            </p>
          </div>
        ) : (
        <div
          style={{
            marginTop: 20,
            padding: '16px 18px',
            borderRadius: 12,
            background: c.sunken,
            border: '1px solid rgba(255,255,255,.06)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
            <span style={eyebrow}>Outgoing copy</span>
            {edited && (
              <span style={{ fontFamily: font.mono, fontSize: 10, color: '#FFB648' }}>edited</span>
            )}
          </div>

          {SCENE_ORDER.filter((k) => scenes[k]).map((key) => (
            <div key={key} style={{ marginTop: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ ...eyebrow, width: 54, flex: 'none' }}>{key}</span>
                <input
                  value={scenes[key]!.onScreen}
                  onChange={(e) => setScenes({ ...scenes, [key]: { ...scenes[key]!, onScreen: e.target.value } })}
                  aria-label={`${key} on-screen text`}
                  style={fieldStyle}
                />
              </div>
              <AutoTextarea
                value={scenes[key]!.voiceover}
                onChange={(v) => setScenes({ ...scenes, [key]: { ...scenes[key]!, voiceover: v } })}
                label={`${key} voiceover`}
              />
            </div>
          ))}
        </div>
        )}

        {(original.warnings ?? []).map((w) => (
          <p key={w} style={{ margin: '14px 0 0', fontSize: 12, color: '#FFB648', lineHeight: 1.5 }}>
            {w}
          </p>
        ))}
      </section>

      {/* ---- the evidence ---- */}
      <section style={{ ...glass, padding: 24, position: 'sticky', top: 20 }}>
        <span style={eyebrow}>Evidence</span>

        {!borderline && topReview ? (
          <>
            <blockquote
              style={{
                margin: '14px 0 0',
                padding: '0 0 0 14px',
                borderLeft: `2px solid rgba(185,140,255,.5)`,
                fontSize: 15,
                lineHeight: 1.55,
                color: c.paper,
                textWrap: 'pretty',
              }}
            >
              {topReview.text}
            </blockquote>
            <p style={{ margin: '9px 0 0 14px', fontFamily: font.mono, fontSize: 11, color: c.slate }}>
              {topReview.rating ?? '—'}★ · {topReview.publishTime?.slice(0, 10) ?? 'undated'} · matched “
              {topReview.matchedPhrases.join('”, “')}”
            </p>
            {(evidence.matched_reviews?.length ?? 0) > 1 && (
              <p style={{ margin: '10px 0 0 14px', fontFamily: font.mono, fontSize: 10.5, color: c.slate }}>
                + {evidence.matched_reviews!.length - 1} more matching review
                {evidence.matched_reviews!.length > 2 ? 's' : ''}
              </p>
            )}
            <p style={{ margin: '14px 0 0', fontSize: 11.5, color: c.slate, lineHeight: 1.5 }}>
              Internal only. The script paraphrases this and must never quote it.
            </p>
          </>
        ) : !borderline ? (
          <p style={{ margin: '14px 0 0', fontSize: 13, color: c.slate }}>No review evidence attached.</p>
        ) : null}

        {high > 0 && (
          <div style={{ marginTop: 22, paddingTop: 18, borderTop: `1px solid ${c.hairline}` }}>
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 }}>
              <span style={eyebrow}>Revenue range claimed</span>
              <span style={{ fontFamily: font.mono, fontSize: 15, color: c.paper }}>
                ${low.toLocaleString()}–${high.toLocaleString()}/mo
              </span>
            </div>

            <div
              style={{
                marginTop: 12,
                height: 6,
                borderRadius: 3,
                background: 'rgba(245,243,236,.09)',
                position: 'relative',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  borderRadius: 3,
                  background: `linear-gradient(90deg, ${c.violet}, ${c.lilacPale})`,
                  left: `${(low / axis) * 100}%`,
                  width: `${((high - low) / axis) * 100}%`,
                }}
              />
            </div>
            <p style={{ margin: '9px 0 0', fontFamily: font.mono, fontSize: 10.5, color: c.slate }}>
              Same range bar the audit video shows
            </p>
          </div>
        )}

        {evidence.revenue_method && (
          <div style={{ marginTop: 22, paddingTop: 18, borderTop: `1px solid ${c.hairline}` }}>
            <span style={eyebrow}>How that number was reached</span>
            <p style={{ margin: '10px 0 0', fontFamily: font.mono, fontSize: 11, color: c.slate }}>
              {evidence.revenue_method.model}
            </p>
            <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {Object.entries(evidence.revenue_method.inputs ?? {}).map(([k, v]) => (
                <span
                  key={k}
                  style={{
                    fontFamily: font.mono,
                    fontSize: 11,
                    padding: '4px 9px',
                    borderRadius: 5,
                    background: 'rgba(255,255,255,.05)',
                    border: `1px solid ${c.line}`,
                  }}
                >
                  <span style={{ color: c.slate, marginRight: 6 }}>{k.replace(/_/g, ' ')}</span>
                  {String(v)}
                </span>
              ))}
            </div>
            <p style={{ margin: '12px 0 0', fontSize: 11.5, color: c.slate, lineHeight: 1.5 }}>
              {String(evidence.revenue_method.sources ?? '')}
            </p>
          </div>
        )}

        {/* ---- decide ---- */}
        <div style={{ marginTop: 26, paddingTop: 20, borderTop: `1px solid ${c.hairline}` }}>
          <button
            onClick={() => decide('approve')}
            disabled={busy}
            style={{
              width: '100%',
              padding: '13px 20px',
              borderRadius: 10,
              background: c.mint,
              color: '#07240F',
              fontWeight: 600,
              fontSize: 14,
              opacity: busy ? 0.5 : 1,
            }}
          >
            {edited ? 'Approve with edits' : 'Approve'}
          </button>
          <p style={{ margin: '10px 0 0', fontSize: 11.5, color: c.slate, textAlign: 'center' }}>
            {videoItem ? (
              <>
                Approve if the video is fit for a prospect to see. It still sends nothing —
                sending arrives with WP-9. Reject if it needs a re-render (a reason is the
                re-render note).
              </>
            ) : borderline ? (
              <>
                Records your judgment — the business stays <span style={{ fontFamily: font.mono }}>discovered</span>.
                Drag it to <span style={{ fontFamily: font.mono }}>qualified</span> on the Pipeline board if you
                want it audited.
              </>
            ) : (
              <>
                Moves this business to <span style={{ fontFamily: font.mono }}>audited</span>. Nothing sends —
                sending arrives with WP-9.
              </>
            )}
          </p>

          <div style={{ display: 'flex', gap: 8, marginTop: 22 }}>
            <input
              ref={reasonRef}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="why not? one word is enough"
              aria-label="rejection reason"
              style={{ ...fieldStyle, flex: 1 }}
            />
            <button
              onClick={() => decide('reject')}
              disabled={busy || !reason.trim()}
              style={{
                padding: '9px 16px',
                borderRadius: 9,
                background: 'transparent',
                border: `1px solid ${reason.trim() ? 'rgba(232,106,124,.5)' : c.line}`,
                color: reason.trim() ? c.rose : c.slate,
                fontSize: 13,
                flex: 'none',
                opacity: busy ? 0.5 : 1,
              }}
            >
              Reject
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

/**
 * A textarea that grows to fit its content. Scene copy has to be readable in full while
 * you decide whether to send it — a fixed two-row box clipped the revenue sentence,
 * which is exactly the line that most needs checking.
 */
function AutoTextarea({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  return (
    <textarea
      ref={ref}
      value={value}
      rows={1}
      onChange={(e) => onChange(e.target.value)}
      aria-label={label}
      style={{ ...fieldStyle, marginTop: 6, lineHeight: 1.55, resize: 'none', overflow: 'hidden' }}
    />
  );
}

const fieldStyle: React.CSSProperties = {
  width: '100%',
  background: 'rgba(255,255,255,.04)',
  border: `1px solid ${c.line}`,
  borderRadius: 8,
  color: c.paper,
  padding: '8px 11px',
  font: 'inherit',
  fontSize: 13.5,
};
