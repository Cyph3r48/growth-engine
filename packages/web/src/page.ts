/**
 * The landing page a prospect actually opens.
 *
 * Server-rendered, no build step, no framework, no external requests. It is one page
 * shown once to someone who has never heard of us, usually on a phone, often on a
 * jobsite connection — every kilobyte and every round trip is a chance to lose them
 * before the video starts.
 *
 * Styling is inlined from `packages/dashboard/src/theme.ts` rather than imported. The
 * dashboard is a React app behind an operator's login; this is a static public page.
 * Sharing a build between the two would couple a prospect-facing surface to the admin
 * bundle for the sake of six colour values.
 */

/** From theme.ts — the built design's palette. */
const c = {
  void: '#08090A',
  panel: 'rgba(30,34,39,.62)',
  line: 'rgba(255,255,255,.09)',
  lineTop: 'rgba(255,255,255,.16)',
  paper: '#F5F3EC',
  slate: '#8A93A6',
  lilac: '#B98CFF',
  mint: '#9FEFC4',
};

/** Escape for HTML text and attributes. Business names contain & and quotes. */
function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface PageInput {
  token: string;
  businessName: string;
  hasPoster: boolean;
  durationS: number | null;
}

function runtime(seconds: number | null): string {
  if (!seconds) return '';
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function landingPage(input: PageInput): string {
  const name = esc(input.businessName);
  const token = encodeURIComponent(input.token);
  const length = runtime(input.durationS);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>A quick audit for ${name}</title>
<meta name="robots" content="noindex, nofollow">
<style>
  *, *::before, *::after { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; background: ${c.void}; color: ${c.paper};
    font-family: 'Instrument Sans', system-ui, -apple-system, sans-serif;
    display: flex; align-items: center; justify-content: center; padding: 24px;
    -webkit-font-smoothing: antialiased;
  }
  .wrap { width: 100%; max-width: 900px; }
  .eyebrow {
    font-family: ui-monospace, 'JetBrains Mono', monospace; font-size: 10px;
    letter-spacing: .14em; text-transform: uppercase; color: ${c.slate}; margin: 0 0 10px;
  }
  h1 {
    font-family: Archivo, system-ui, sans-serif; font-weight: 600; letter-spacing: -.02em;
    font-size: clamp(26px, 5vw, 40px); line-height: 1.15; margin: 0 0 20px;
  }
  .frame {
    position: relative; border-radius: 16px; overflow: hidden;
    border: 1px solid ${c.line}; border-top-color: ${c.lineTop};
    background: ${c.panel}; aspect-ratio: 16 / 9;
  }
  video { width: 100%; height: 100%; display: block; background: #000; }

  /*
   * Our own poster and play control, rather than the browser's.
   *
   * The native centred play button lands exactly on top of the business name — the
   * opening scene is centre-composed, so every candidate poster frame puts the name
   * there. A prospect's first impression of a personalised audit cannot be their own
   * name with a grey triangle over it, so the video carries no controls attribute until
   * it starts, and the affordance sits down in the corner instead.
   */
  .poster {
    position: absolute; inset: 0; border: 0; padding: 0; width: 100%;
    background-color: #000; background-size: cover; background-position: center;
    cursor: pointer; display: flex; align-items: flex-end; justify-content: flex-start;
    font: inherit; color: ${c.paper};
  }
  .poster::after {
    content: ''; position: absolute; inset: 0;
    background: linear-gradient(to top, rgba(8,9,10,.85) 0%, rgba(8,9,10,0) 55%);
  }
  .play {
    position: relative; z-index: 1; display: flex; align-items: center; gap: 10px;
    margin: 18px; padding: 10px 18px 10px 14px; border-radius: 999px;
    background: rgba(20,22,26,.72); border: 1px solid ${c.lineTop};
    backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
    font-size: 14px; font-weight: 500; letter-spacing: -.01em;
  }
  .poster:hover .play, .poster:focus-visible .play { background: rgba(30,34,39,.9); }
  .tri {
    width: 0; height: 0; border-left: 11px solid ${c.paper};
    border-top: 7px solid transparent; border-bottom: 7px solid transparent;
    margin-left: 2px;
  }
  .foot {
    display: flex; gap: 14px; align-items: center; flex-wrap: wrap;
    margin-top: 14px; color: ${c.slate}; font-size: 13px;
  }
  .dot { width: 4px; height: 4px; border-radius: 50%; background: ${c.slate}; opacity: .6; }
  .mint { color: ${c.mint}; }
  a { color: ${c.lilac}; }
  @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
</style>
</head>
<body>
  <div class="wrap">
    <p class="eyebrow">A free audit &middot; no obligation</p>
    <h1>${name}</h1>
    <div class="frame">
      <video id="v" playsinline preload="metadata"${
        input.hasPoster ? ` poster="/a/${token}/poster.jpg"` : ''
      }>
        <source src="/a/${token}/video.mp4" type="video/mp4">
        Your browser can't play this video.
      </video>
      <button class="poster" id="p" type="button" aria-label="Play the audit for ${name}"${
        input.hasPoster ? ` style="background-image:url('/a/${token}/poster.jpg')"` : ''
      }>
        <span class="play"><span class="tri"></span>Play the audit${
          length ? ` &middot; ${length}` : ''
        }</span>
      </button>
    </div>
    <div class="foot">
      <span class="mint">Recorded for ${name}</span>
      ${length ? `<span class="dot"></span><span>${length}</span>` : ''}
      <span class="dot"></span>
      <span>No pitch &mdash; just what we found.</span>
    </div>
  </div>
<script>
(function () {
  var v = document.getElementById('v');
  var poster = document.getElementById('p');
  var sent = {};

  poster.addEventListener('click', function () {
    poster.style.display = 'none';
    // Controls appear with the video, never over the poster.
    v.controls = true;
    v.play();
  });
  function send(kind, pct) {
    var key = kind + (pct || '');
    if (sent[key]) return;
    sent[key] = 1;
    var body = JSON.stringify({ kind: kind, pct: pct });
    // keepalive so the last event survives the tab closing on it.
    try {
      fetch('/a/${token}/event', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: body, keepalive: true
      });
    } catch (e) {}
  }
  send('open');
  v.addEventListener('play', function () { send('play'); });
  v.addEventListener('ended', function () { send('ended'); });
  v.addEventListener('timeupdate', function () {
    if (!v.duration) return;
    var pct = (v.currentTime / v.duration) * 100;
    [25, 50, 75].forEach(function (mark) { if (pct >= mark) send('progress', mark); });
  });
})();
</script>
</body>
</html>`;
}

export function notFoundPage(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Link not found</title>
<meta name="robots" content="noindex, nofollow"></head>
<body style="margin:0;min-height:100vh;background:${c.void};color:${c.paper};
             font-family:system-ui,sans-serif;display:flex;align-items:center;
             justify-content:center;text-align:center;padding:24px">
  <div>
    <h1 style="font-weight:600;font-size:22px;margin:0 0 8px">This link isn't valid</h1>
    <p style="color:${c.slate};margin:0;font-size:14px">
      It may have expired, or the address may be missing a character.
    </p>
  </div>
</body></html>`;
}
