/**
 * The score arc — the signature element from the design.
 *
 * Each segment's angular *width* is that factor's weight; its *fill* is the points the
 * lead actually earned. One glance gives you the score and the reason for it: a 71 built
 * on strong recency looks nothing like a 71 built on a website gap.
 *
 * Geometry and palette ported from frontend/Frontend app design build/ScoreArc.dc.html.
 * Don't retune the constants without going back to that file.
 */

const PALETTE = ['#6E7681', '#8E79E0', '#A88CF5', '#CDB4FF'];

const START = 208;
const SWEEP = 236;
const GAP = 5;
const RADIUS = 40;

export interface ScoreComponent {
  /** Label — unused in the arc itself, kept so callers can build a legend. */
  k: string;
  /** Weight, as a percentage of the whole. */
  w: number;
  /** Earned fraction of that weight, 0–1. */
  e: number;
}

function arc(a1: number, a2: number, r: number): string {
  const point = (a: number): [number, number] => {
    const t = (a * Math.PI) / 180;
    return [50 + r * Math.cos(t), 56 - r * Math.sin(t)];
  };
  const [x1, y1] = point(a1);
  const [x2, y2] = point(a2);
  const large = Math.abs(a1 - a2) > 180 ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

export function ScoreArc({
  score,
  comps,
  size = 96,
}: {
  score: number | null;
  comps: ScoreComponent[];
  size?: number;
}) {
  const components = comps.length > 0 ? comps : [{ k: 'unscored', w: 100, e: 0 }];
  const total = components.reduce((sum, c) => sum + c.w, 0) || 1;

  let cursor = START;
  const segments = components.map((c, i) => {
    const wide = (c.w / total) * SWEEP - GAP;
    const a1 = cursor;
    const a2 = cursor - wide;
    cursor = a2 - GAP;
    const earned = Math.max(0, Math.min(1, c.e));
    return {
      key: c.k,
      track: arc(a1, a2, RADIUS),
      fill: earned <= 0.005 ? null : arc(a1, a1 - wide * earned, RADIUS),
      color: PALETTE[i % PALETTE.length]!,
    };
  });

  const strokeWidth = size < 60 ? 11 : 9;
  const numberSize = Math.round(size * (size < 60 ? 0.34 : 0.3));

  return (
    <div
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        lineHeight: 0,
        width: size,
        height: size,
        flex: 'none',
      }}
      title={components.map((c) => `${c.k} ${Math.round(c.e * 100)}% of ${c.w}`).join(' · ')}
    >
      <svg viewBox="0 0 100 100" style={{ width: '100%', height: '100%', overflow: 'visible' }}>
        {segments.map((s) => (
          <path
            key={`track-${s.key}`}
            d={s.track}
            fill="none"
            stroke="rgba(255,255,255,0.10)"
            strokeLinecap="butt"
            strokeWidth={strokeWidth}
          />
        ))}
        {segments.map((s) =>
          s.fill ? (
            <path
              key={`fill-${s.key}`}
              d={s.fill}
              fill="none"
              stroke={s.color}
              strokeLinecap="butt"
              strokeWidth={strokeWidth}
            />
          ) : null,
        )}
      </svg>

      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 2,
        }}
      >
        <span
          style={{
            fontFamily: 'Archivo, system-ui, sans-serif',
            fontStretch: '125%',
            fontWeight: 600,
            color: '#F5F3EC',
            letterSpacing: '-0.01em',
            fontSize: numberSize,
          }}
        >
          {score ?? '—'}
        </span>
        {size >= 88 && (
          <span
            style={{
              fontFamily: "'JetBrains Mono', monospace",
              fontSize: 8,
              letterSpacing: '0.14em',
              textTransform: 'uppercase',
              color: '#8A93A6',
            }}
          >
            score
          </span>
        )}
      </div>
    </div>
  );
}
