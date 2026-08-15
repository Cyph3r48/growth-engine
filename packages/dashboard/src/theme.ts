/**
 * Design tokens, taken from the built design in
 * `frontend/Frontend app design build/Growth Engine.dc.html`.
 *
 * Where the built design and `frontend/DESIGN_BRIEF.md` disagree, **the built design
 * wins** — it's the later artifact and it refined the brief. The visible differences:
 * the page base is near-black neutral (#08090A) rather than the brief's blue-black, the
 * ambient blobs are desaturated grey rather than blue/violet, and lilac (#B98CFF) does
 * the accent work the brief assigned to amber.
 */

export const c = {
  void: '#08090A',
  panel: 'rgba(30,34,39,.62)',
  sunken: 'rgba(7,11,24,.4)',
  line: 'rgba(255,255,255,.09)',
  lineTop: 'rgba(255,255,255,.16)',
  hairline: 'rgba(255,255,255,.08)',
  paper: '#F5F3EC',
  slate: '#8A93A6',
  lilac: '#B98CFF',
  violet: '#8E79E0',
  lilacPale: '#CDB4FF',
  mint: '#9FEFC4',
  rose: '#E86A7C',
} as const;

export const font = {
  display: 'Archivo, system-ui, sans-serif',
  body: "'Instrument Sans', system-ui, sans-serif",
  mono: "'JetBrains Mono', ui-monospace, monospace",
} as const;

/**
 * Glass. Only ever on panels and the rail — never on rows inside them.
 *
 * The design sets a hard ceiling of six backdrop-filter surfaces on screen at once;
 * it is genuinely expensive compositing and it is the fastest way to make a dashboard
 * feel sluggish. The asymmetric top border is what sells it as glass: real glass catches
 * light on its top edge.
 */
export const glass = {
  background: c.panel,
  backdropFilter: 'blur(24px) saturate(140%)',
  WebkitBackdropFilter: 'blur(24px) saturate(140%)',
  border: `1px solid ${c.line}`,
  borderTopColor: c.lineTop,
  borderRadius: 16,
} as const;

/** The uppercase mono eyebrow used above every panel section. */
export const eyebrow = {
  fontFamily: font.mono,
  fontSize: 10,
  letterSpacing: '.14em',
  textTransform: 'uppercase',
  color: c.slate,
} as const;

export const displayTitle = {
  fontFamily: font.display,
  fontStretch: '125%',
  fontWeight: 600,
  letterSpacing: '-.015em',
} as const;
