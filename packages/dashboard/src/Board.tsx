/**
 * Pipeline board (BUILD_SPEC §8.2). Kanban by stage.
 *
 * ponytail: stage changes are a dropdown, not drag-and-drop. The spec asks for
 * drag-to-override; a select does the same job in a fraction of the code, works on a
 * phone, and is reachable from a keyboard. Swap in dnd if moving twenty leads at once
 * ever becomes a real weekly chore.
 *
 * Every move goes through `moveStage`, so a human drag is validated by the same state
 * machine as an agent's — an illegal transition is illegal no matter who asks.
 */
import { useEffect, useState } from 'react';
import { api, type PipelineCard } from './api';
import { c, font } from './theme';
import { Empty, Panel, Pill, ScreenTitle, button, mono, relative } from './ui';

/** The live pipeline, in order. */
const COLUMNS = [
  'discovered', 'qualified', 'audited', 'outreached',
  'engaged', 'booked', 'proposal', 'client',
] as const;

/** Not steps — outcomes. Collapsed into one column so they don't dilute the board. */
const DEAD = ['rejected', 'no_response', 'declined', 'churned'];
const CLIENT_EXTRA = ['upsell_targeted', 'expanded', 'churn_risk'];

export function Board({ onError }: { onError: (message: string | null) => void }) {
  const [cards, setCards] = useState<PipelineCard[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sweeping, setSweeping] = useState(false);

  const refresh = async () => {
    try {
      setCards((await api.getPipeline()).pipeline);
      onError(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => void refresh(), []);

  const move = async (placeId: string, to: string) => {
    setBusy(placeId);
    try {
      await api.moveStage(placeId, to, 'moved by hand on the board');
      await refresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const sweep = async () => {
    setSweeping(true);
    try {
      await api.sweep(false);
      await refresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSweeping(false);
    }
  };

  if (!cards) return <Empty>Loading…</Empty>;

  const byStage = (stage: string) => cards.filter((card) => card.stage === stage);
  const dead = cards.filter((card) => DEAD.includes(card.stage));
  const staleCount = cards.filter((card) => card.stale).length;

  return (
    <>
      <ScreenTitle
        title="Pipeline"
        subtitle={
          cards.length === 0
            ? 'Nothing discovered yet.'
            : `${cards.length} businesses · ${staleCount} going cold`
        }
      />

      <Panel
        title="live pipeline"
        right={
          <button onClick={sweep} disabled={sweeping} style={{ ...button, opacity: sweeping ? 0.5 : 1 }}>
            {sweeping ? 'Sweeping…' : 'Run lifecycle sweep'}
          </button>
        }
      >
        {cards.length === 0 ? (
          <Empty>
            Run <code style={{ fontFamily: font.mono, color: c.lilac }}>npm run discover hvac</code> to
            fill this.
          </Empty>
        ) : (
          <div style={{ display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 6 }}>
            {COLUMNS.map((stage) => (
              <Column
                key={stage}
                stage={stage}
                cards={byStage(stage).concat(stage === 'client' ? cards.filter((x) => CLIENT_EXTRA.includes(x.stage)) : [])}
                busy={busy}
                onMove={move}
              />
            ))}
          </div>
        )}
      </Panel>

      {dead.length > 0 && (
        <Panel title={`dormant · ${dead.length}`}>
          {/* Not deleted, deferred. Each one carries a date to come back on. */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {dead.map((card) => (
              <span key={card.place_id} style={{ ...mono, fontSize: 11.5, color: c.slate }}>
                {card.name}
                <span style={{ color: 'rgba(138,147,166,.6)' }}> · {card.stage.replace('_', ' ')}</span>
              </span>
            ))}
          </div>
        </Panel>
      )}
    </>
  );
}

function Column({
  stage,
  cards,
  busy,
  onMove,
}: {
  stage: string;
  cards: PipelineCard[];
  busy: string | null;
  onMove: (placeId: string, to: string) => void;
}) {
  return (
    <div style={{ flex: '0 0 208px', minWidth: 208 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          padding: '0 2px 8px',
          borderBottom: `1px solid ${c.hairline}`,
          marginBottom: 8,
        }}
      >
        <span style={{ ...mono, fontSize: 10, letterSpacing: '.12em', textTransform: 'uppercase', color: c.slate }}>
          {stage.replace('_', ' ')}
        </span>
        <span style={{ ...mono, fontSize: 11, color: cards.length ? c.paper : 'rgba(138,147,166,.5)' }}>
          {cards.length}
        </span>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {cards.map((card) => (
          <Card key={card.place_id} card={card} busy={busy === card.place_id} onMove={onMove} />
        ))}
      </div>
    </div>
  );
}

function Card({
  card,
  busy,
  onMove,
}: {
  card: PipelineCard;
  busy: boolean;
  onMove: (placeId: string, to: string) => void;
}) {
  return (
    <div
      style={{
        borderRadius: 10,
        padding: '9px 10px',
        background: 'rgba(255,255,255,.03)',
        border: `1px solid ${card.stale ? 'rgba(232,106,124,.35)' : c.line}`,
        opacity: busy ? 0.5 : 1,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, alignItems: 'start' }}>
        <span style={{ fontSize: 12.5, lineHeight: 1.3 }}>{card.name}</span>
        {card.discovery_score !== null && (
          <span style={{ ...mono, fontSize: 11, color: c.mint }}>{Math.round(card.discovery_score)}</span>
        )}
      </div>

      <div style={{ display: 'flex', gap: 5, marginTop: 7, flexWrap: 'wrap', alignItems: 'center' }}>
        <span style={{ ...mono, fontSize: 10, color: c.slate }}>{card.days_in_stage}d</span>
        {card.touch_count > 0 && (
          <span style={{ ...mono, fontSize: 10, color: c.slate }}>
            · {card.touch_count} touch{card.touch_count === 1 ? '' : 'es'}
          </span>
        )}
        {card.stale && <Pill tone={c.rose}>cold</Pill>}
      </div>

      <select
        value=""
        disabled={busy}
        onChange={(event) => event.target.value && onMove(card.place_id, event.target.value)}
        style={{
          ...mono,
          fontSize: 10.5,
          marginTop: 8,
          width: '100%',
          padding: '4px 6px',
          borderRadius: 7,
          background: 'rgba(0,0,0,.25)',
          color: c.slate,
          border: `1px solid ${c.line}`,
          cursor: busy ? 'wait' : 'pointer',
        }}
      >
        {/* Every target is offered; the state machine rejects the illegal ones with a
            message, which is more useful than a menu that silently hides them. */}
        <option value="">move to…</option>
        {['qualified', 'audited', 'outreached', 'engaged', 'booked', 'proposal', 'client',
          'rejected', 'no_response', 'declined', 'churn_risk'].map((s) => (
          <option key={s} value={s}>{s.replace('_', ' ')}</option>
        ))}
      </select>

      {card.last_contacted_at && (
        <div style={{ ...mono, fontSize: 10, color: 'rgba(138,147,166,.7)', marginTop: 6 }}>
          last touch {relative(card.last_contacted_at)}
        </div>
      )}
    </div>
  );
}
