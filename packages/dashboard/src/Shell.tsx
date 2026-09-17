/**
 * The app shell: ambient background, collapsing rail, top bar.
 *
 * Ported from the built design. The split the design insists on: ambient surfaces (this
 * shell) carry the gradient, glass and motion; working surfaces (the queue inside it)
 * stay flat and dense. Decorating every row of a data table is what makes a tool
 * someone opens fifteen times a day tiring to use.
 */
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { api } from './api';
import { c, font, glass, displayTitle } from './theme';

const NAV = [
  { id: 'queue', label: 'Approvals', built: true },
  { id: 'board', label: 'Pipeline', built: true },
  { id: 'log', label: 'Agent activity', built: true },
  { id: 'perf', label: 'Performance', built: true },
  { id: 'settings', label: 'Settings', built: true },
] as const;

export type View = (typeof NAV)[number]['id'];

export function Shell({
  pending,
  spend,
  ceiling,
  view = 'queue',
  onNavigate,
  children,
}: {
  pending: number;
  spend: number;
  ceiling: number;
  view?: View;
  onNavigate?: (view: View) => void;
  children: ReactNode;
}) {
  const [railOpen, setRailOpen] = useState(false);
  const labelOpacity = railOpen ? 1 : 0;

  return (
    <>
      <Ambient />

      <div style={{ position: 'relative', zIndex: 3, display: 'flex', minHeight: '100vh' }}>
        <nav
          onMouseEnter={() => setRailOpen(true)}
          onMouseLeave={() => setRailOpen(false)}
          style={{
            position: 'sticky',
            top: 0,
            height: '100vh',
            flex: 'none',
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            padding: '18px 10px',
            background: c.panel,
            backdropFilter: 'blur(24px) saturate(140%)',
            WebkitBackdropFilter: 'blur(24px) saturate(140%)',
            borderRight: `1px solid rgba(255,255,255,.07)`,
            transition: 'width 160ms cubic-bezier(.2,0,0,1)',
            overflow: 'hidden',
            width: railOpen ? 220 : 68,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '6px 8px 22px' }}>
            <div style={{ flex: 'none', width: 26, height: 26, borderRadius: 7, background: c.lilac, opacity: 0.95 }} />
            <span
              style={{
                ...displayTitle,
                fontSize: 14,
                whiteSpace: 'nowrap',
                transition: 'opacity 140ms',
                opacity: labelOpacity,
              }}
            >
              Growth Engine
            </span>
          </div>

          {NAV.map((item) => (
            <button
              key={item.id}
              disabled={!item.built}
              onClick={() => item.built && onNavigate?.(item.id)}
              title={item.built ? item.label : `${item.label} — not built yet`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 14,
                padding: '10px',
                borderRadius: 10,
                fontSize: 13.5,
                textAlign: 'left',
                transition: 'background 140ms',
                background: view === item.id ? 'rgba(255,255,255,.09)' : 'transparent',
                boxShadow: view === item.id ? `inset 2px 0 0 ${c.lilac}` : 'none',
                color: item.built ? c.paper : 'rgba(138,147,166,.5)',
                cursor: item.built ? 'pointer' : 'not-allowed',
              }}
            >
              <NavIcon id={item.id} />
              <span style={{ whiteSpace: 'nowrap', transition: 'opacity 140ms', opacity: labelOpacity }}>
                {item.label}
              </span>
              {item.id === 'queue' && (
                <span
                  style={{
                    marginLeft: 'auto',
                    fontFamily: font.mono,
                    fontSize: 11,
                    padding: '1px 6px',
                    borderRadius: 5,
                    background: 'rgba(159,239,196,.16)',
                    color: c.mint,
                    whiteSpace: 'nowrap',
                    opacity: labelOpacity,
                  }}
                >
                  {pending}
                </span>
              )}
            </button>
          ))}
        </nav>

        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <TopBar pending={pending} spend={spend} ceiling={ceiling} />
          <main style={{ flex: 1, width: '100%', maxWidth: 1440, margin: '0 auto', padding: '28px 24px 56px' }}>
            {children}
          </main>
        </div>
      </div>
    </>
  );
}

/**
 * Budget meter, pending count, kill switch — the design says the top bar carries these
 * three things and nothing else. The kill switch is styled as a normal control that
 * happens to matter, not an emergency-red panic button, but it has to be findable in
 * one second by someone who is worried.
 */
function TopBar({ pending, spend, ceiling }: { pending: number; spend: number; ceiling: number }) {
  const used = ceiling > 0 ? Math.min(1, spend / ceiling) : 0;
  const over = used >= 0.8;
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The preview build runs with no API behind it: a failed read leaves the default
  // (not paused) and stays silent. Only a failed action surfaces anything.
  useEffect(() => {
    api.getAgents().then(
      (data) => setPaused(data.paused),
      () => {},
    );
  }, []);

  const toggle = async () => {
    setBusy(true);
    setError(null);
    try {
      setPaused((await api.setPaused(!paused)).paused);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <header
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 20,
        padding: '14px 24px',
        borderBottom: `1px solid rgba(255,255,255,.07)`,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span style={{ fontFamily: font.mono, fontSize: 11, color: c.slate }}>
          ${spend.toFixed(2)} / ${ceiling}
        </span>
        <div style={{ width: 90, height: 5, borderRadius: 3, background: 'rgba(245,243,236,.09)', overflow: 'hidden' }}>
          <div
            style={{
              height: '100%',
              width: `${used * 100}%`,
              borderRadius: 3,
              background: over ? '#FFB648' : `linear-gradient(90deg, ${c.violet}, ${c.lilacPale})`,
              transition: 'width 200ms cubic-bezier(.2,0,0,1)',
            }}
          />
        </div>
      </div>

      <span style={{ fontFamily: font.mono, fontSize: 11, color: c.slate }}>
        {pending} pending
      </span>

      <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10 }}>
        <button
          onClick={() => void toggle()}
          disabled={busy}
          title={paused ? 'Resume every agent' : 'Stop every agent claiming new work'}
          style={{
            fontSize: 12.5,
            padding: '7px 14px',
            borderRadius: 8,
            cursor: busy ? 'wait' : 'pointer',
            opacity: busy ? 0.6 : 1,
            // Alert state, in the same palette the Activity banner uses — visible,
            // not screaming.
            background: paused ? 'rgba(232,106,124,.08)' : 'rgba(255,255,255,.05)',
            border: `1px solid ${paused ? 'rgba(232,106,124,.45)' : c.line}`,
            color: paused ? '#F7C6CD' : c.slate,
          }}
        >
          {paused ? 'Agents paused — resume' : 'Stop all agents'}
        </button>
        {error && (
          <span style={{ fontSize: 11, color: '#F7C6CD', whiteSpace: 'nowrap' }}>{error}</span>
        )}
      </div>
    </header>
  );
}

/** Three drifting blobs, a scrim, and film grain. Grain matters: without it large
 *  gradients band visibly on cheap monitors and the glass has nothing to refract. */
function Ambient() {
  const blob = (style: React.CSSProperties): React.CSSProperties => ({
    position: 'absolute',
    borderRadius: '50%',
    ...style,
  });

  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'hidden', zIndex: 0, background: c.void }}>
      <div
        style={blob({
          top: '-18vh',
          left: '-8vw',
          width: '70vw',
          height: '70vw',
          filter: 'blur(90px)',
          background: 'radial-gradient(circle at 50% 50%, rgba(104,114,124,.5), rgba(104,114,124,0) 65%)',
          animation: 'gA 58s ease-in-out infinite',
        })}
      />
      <div
        style={blob({
          top: '-10vh',
          right: '-14vw',
          width: '62vw',
          height: '62vw',
          filter: 'blur(100px)',
          background: 'radial-gradient(circle at 50% 50%, rgba(74,82,90,.62), rgba(74,82,90,0) 65%)',
          animation: 'gB 67s ease-in-out infinite',
        })}
      />
      <div
        style={blob({
          bottom: '-30vh',
          left: '22vw',
          width: '58vw',
          height: '58vw',
          filter: 'blur(110px)',
          background: 'radial-gradient(circle at 50% 50%, rgba(126,136,146,.3), rgba(126,136,146,0) 62%)',
          animation: 'gC 44s ease-in-out infinite',
        })}
      />
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background:
            'linear-gradient(180deg, rgba(8,9,10,.42) 0%, rgba(8,9,10,.78) 58%, rgba(8,9,10,.96) 100%)',
        }}
      />
    </div>
  );
}

function NavIcon({ id }: { id: string }) {
  const stroke = { stroke: 'currentColor', strokeWidth: 1.4, fill: 'none' } as const;
  const common = { width: 18, height: 18, viewBox: '0 0 18 18', style: { flex: 'none' } } as const;

  switch (id) {
    case 'queue':
      return (
        <svg {...common}>
          <rect x="2.5" y="2.5" width="13" height="5" rx="1.6" {...stroke} />
          <rect x="2.5" y="10.5" width="13" height="5" rx="1.6" {...stroke} opacity=".45" />
        </svg>
      );
    case 'board':
      return (
        <svg {...common}>
          <rect x="2.5" y="3.5" width="3.6" height="11" rx="1.2" {...stroke} />
          <rect x="7.7" y="3.5" width="3.6" height="7.5" rx="1.2" {...stroke} />
          <rect x="12.9" y="3.5" width="3.1" height="9.5" rx="1.2" {...stroke} opacity=".5" />
        </svg>
      );
    case 'log':
      return (
        <svg {...common}>
          <path d="M3 5h12M3 9h8M3 13h10" {...stroke} strokeLinecap="round" />
        </svg>
      );
    case 'perf':
      return (
        <svg {...common}>
          <path d="M3 13l4-4 3 2 5-6" {...stroke} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'settings':
      return (
        <svg {...common}>
          <circle cx="9" cy="9" r="2.6" {...stroke} />
          <path d="M9 2.5v1.8M9 13.7v1.8M15.5 9h-1.8M4.3 9H2.5M13.6 4.4l-1.3 1.3M5.7 12.3l-1.3 1.3M13.6 13.6l-1.3-1.3M5.7 5.7L4.4 4.4" {...stroke} strokeLinecap="round" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <circle cx="9" cy="9" r="6" {...stroke} />
          <path d="M9 6v6M6.5 9h5" {...stroke} strokeLinecap="round" />
        </svg>
      );
  }
}
