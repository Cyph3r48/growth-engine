/**
 * The handful of surfaces the three data screens share.
 *
 * Working surfaces stay flat and dense on purpose — the design puts gradient, glass and
 * motion on the shell only. Decorating every row of a table is what makes a tool someone
 * opens fifteen times a day tiring to use.
 */
import type { CSSProperties, ReactNode } from 'react';
import { c, font, eyebrow, displayTitle } from './theme';

export function Panel({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section
      style={{
        border: `1px solid ${c.line}`,
        borderTopColor: c.lineTop,
        borderRadius: 14,
        background: 'rgba(255,255,255,.02)',
        padding: 16,
        marginBottom: 16,
      }}
    >
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 14 }}>
        <span style={eyebrow}>{title}</span>
        {right}
      </header>
      {children}
    </section>
  );
}

export function ScreenTitle({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div style={{ marginBottom: 22 }}>
      <h1 style={{ ...displayTitle, margin: 0, fontSize: 24 }}>{title}</h1>
      <p style={{ margin: '6px 0 0', fontSize: 13, color: c.slate }}>{subtitle}</p>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <p style={{ margin: 0, padding: '20px 2px', fontSize: 13, color: c.slate, lineHeight: 1.6 }}>
      {children}
    </p>
  );
}

/**
 * A count beside every rate, always.
 *
 * At this volume a percentage on its own is actively misleading — "75%" is three leads
 * out of four, and it reads like a finding. The denominator is what stops the scorer
 * being retuned on a sample of four.
 */
export function Rate({ value, of }: { value: number | null; of: number }) {
  if (value === null || of === 0) return <span style={{ color: c.slate }}>—</span>;
  return (
    <span>
      {Math.round(value * 100)}%{' '}
      <span style={{ color: c.slate, fontSize: 11 }}>({Math.round(value * of)}/{of})</span>
    </span>
  );
}

export const table: CSSProperties = {
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: 13,
};

export const th: CSSProperties = {
  ...eyebrow,
  textAlign: 'left',
  padding: '0 10px 8px',
  fontSize: 9.5,
  borderBottom: `1px solid ${c.hairline}`,
};

export const td: CSSProperties = {
  padding: '9px 10px',
  borderBottom: `1px solid ${c.hairline}`,
  verticalAlign: 'top',
};

export const mono: CSSProperties = { fontFamily: font.mono, fontSize: 12 };

export const button: CSSProperties = {
  padding: '7px 12px',
  borderRadius: 9,
  fontSize: 12.5,
  border: `1px solid ${c.line}`,
  background: 'rgba(255,255,255,.05)',
  color: c.paper,
  cursor: 'pointer',
};

/** Horizontal meter. Width is the only encoding — no gradients on a working surface. */
export function Bar({ fraction, tone = c.lilac }: { fraction: number; tone?: string }) {
  return (
    <div style={{ height: 6, borderRadius: 3, background: 'rgba(255,255,255,.06)', overflow: 'hidden' }}>
      <div
        style={{
          width: `${Math.max(0, Math.min(1, fraction)) * 100}%`,
          height: '100%',
          background: tone,
          borderRadius: 3,
        }}
      />
    </div>
  );
}

export function Pill({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span
      style={{
        ...mono,
        fontSize: 10,
        padding: '3px 7px',
        borderRadius: 999,
        color: tone,
        background: 'rgba(255,255,255,.05)',
        border: `1px solid ${c.line}`,
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </span>
  );
}

export function relative(iso: string | null): string {
  if (!iso) return '—';
  const ms = Date.now() - new Date(iso).getTime();
  const mins = Math.round(ms / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
