/**
 * Does this business already have lead capture on their own site?
 *
 * Shared by the discovery scorer and the audit's gap checklist — built once on purpose,
 * because the two must agree. If discovery says "no chat widget" and the audit says
 * otherwise, the audit is wrong in front of the prospect.
 *
 * Presence checks on raw HTML, no parser. We're asking "does this string appear", which
 * a regex answers correctly and a DOM library answers identically for ten times the
 * dependency weight.
 */
import type { WebsiteSignal } from './scoring.js';

const TIMEOUT_MS = 8_000;
/** Widget markers live in <head> and early script tags; no need to read a whole page. */
const MAX_BYTES = 512_000;

/** A copyright line this far behind means nobody has touched the footer in years. */
const STALE_COPYRIGHT_YEARS = 2;

const USER_AGENT =
  'GrowthEngine-AuditBot/0.1 (+audit research; no contact)';

/**
 * Vendor fingerprints. Presence of any one means they have some form of live chat or
 * conversational capture, which drops them down the priority list.
 */
const CHAT_SIGNATURES: Record<string, RegExp> = {
  intercom: /intercom(cdn|\.io|settings)/i,
  drift: /js\.driftt\.com|drift\.com\/include/i,
  tawk: /embed\.tawk\.to/i,
  crisp: /client\.crisp\.chat/i,
  hubspot: /js\.hs-scripts\.com|hs-banner|hubspot.*conversations/i,
  livechat: /cdn\.livechatinc\.com/i,
  tidio: /code\.tidio\.co/i,
  zendesk: /static\.zdassets\.com|zendesk.*web_widget/i,
  podium: /connect\.podium\.com/i,
  olark: /static\.olark\.com/i,
  freshchat: /wchat\.freshchat\.com/i,
  gorgias: /config\.gorgias\.chat/i,
  chatway: /cdn\.chatway\.app/i,
  messenger: /connect\.facebook\.net.*customerchat|fb-customerchat/i,
};

const VIEWPORT = /<meta[^>]+name\s*=\s*["']?viewport["']?/i;

/**
 * Online booking. `online_booking` is a declared gap type on the seeded hvac row, so
 * without this the audit was allowed to name a gap it had no way to observe.
 *
 * Med spa needs it more than HVAC: most already run Boulevard, Mindbody or Vagaro, so
 * "no online booking" usually comes back absent there — which is the point. Detecting a
 * booking system is what stops us pitching one to somebody who has it.
 */
const BOOKING_SIGNATURES: Record<string, RegExp> = {
  calendly: /calendly\.com|assets\.calendly\.com/i,
  acuity: /acuityscheduling\.com|squarespacescheduling\.com/i,
  square: /squareup\.com\/appointments|square\.site\/book/i,
  booksy: /booksy\.com/i,
  vagaro: /vagaro\.com/i,
  mindbody: /mindbodyonline\.com|mindbody\.io/i,
  boulevard: /joinblvd\.com|blvd\.co\/book/i,
  setmore: /setmore\.com/i,
  schedulicity: /schedulicity\.com/i,
  janeapp: /janeapp\.com/i,
  zocdoc: /zocdoc\.com/i,
  housecallpro: /housecallpro\.com\/book|hcpbooking/i,
  servicetitan: /servicetitan\.com\/scheduler|st-scheduler/i,
  jobber: /getjobber\.com\/request|clienthub\.getjobber\.com/i,
  cal_com: /cal\.com\/|app\.cal\.com/i,
  // Generic last: a link whose text or href is plainly a booking action.
  generic_book_link: /<a[^>]+href=["'][^"']*(book-?(online|now|appointment)|schedule-?(online|now|appointment)|request-?service)/i,
};

/**
 * Age signals. "Has a website" is a near-useless filter — in a competitive market
 * everyone has one. What matters is whether it still does any work, and a site last
 * touched in 2015 is a bigger opportunity than no site at all, because the owner
 * already believes in having one.
 *
 * Everything here is inferred from markup we already fetched. None of it is proof; a
 * careful operator still looks. Each hit is recorded by name so the dashboard can show
 * *why* a site was called stale rather than just asserting it.
 */
const LEGACY_MARKUP: Record<string, RegExp> = {
  table_layout: /<table[^>]+(?:cellpadding|cellspacing|border\s*=)/i,
  font_tag: /<font[\s>]/i,
  center_tag: /<center[\s>]/i,
  marquee: /<marquee[\s>]/i,
  frameset: /<frameset[\s>]/i,
  xhtml_doctype: /<!DOCTYPE[^>]+XHTML/i,
  old_jquery: /jquery[/-]?1\.\d+(\.\d+)?(\.min)?\.js/i,
  flash: /\.swf\b|application\/x-shockwave-flash/i,
};

/** Page builders that date a site by their mere presence. */
const ANCIENT_GENERATORS =
  /<meta[^>]+name=["']?generator["']?[^>]+content=["']?[^"'>]*(FrontPage|Dreamweaver|GoLive|Publisher|Joomla!? 1\.|Drupal 6|WordPress [1-4]\.)/i;

/** Latest four-digit year that appears next to a copyright mark. */
function copyrightYear(html: string): number | null {
  const years: number[] = [];
  const pattern = /(?:©|&copy;|copyright)\s*(?:&\w+;|\s|\d{4}\s*[-–—]\s*)*(\d{4})/gi;
  for (let m = pattern.exec(html); m; m = pattern.exec(html)) {
    const year = Number(m[1]);
    if (year >= 1995 && year <= new Date().getFullYear() + 1) years.push(year);
  }
  return years.length ? Math.max(...years) : null;
}

/** Exported for the test that proves each vendor is recognised by name. */
export function detectBookingForTest(html: string): string[] {
  return Object.entries(BOOKING_SIGNATURES)
    .filter(([, pattern]) => pattern.test(html))
    .map(([name]) => name);
}

export interface WebsiteCheckResult extends WebsiteSignal {
  url: string | null;
  status: number | null;
  detectedWidgets: string[];
  /** Booking vendors found, by name, so the audit can say which rather than assert. */
  bookingWidgets: string[];
  /** They already take appointments online. Do not pitch them online booking. */
  hasBooking: boolean;
  error: string | null;
  /** Most recent copyright year found, when the footer carries one. */
  copyrightYear: number | null;
  /** Named age signals, so a human can see the reasoning rather than trust a verdict. */
  ageSignals: string[];
  /** Served over plain http, or redirected there. Modern sites don't. */
  insecure: boolean;
}

export async function checkWebsite(url: string | null | undefined): Promise<WebsiteCheckResult> {
  const absent: WebsiteCheckResult = {
    url: url ?? null,
    present: false,
    reachable: false,
    hasChat: false,
    mobileFriendly: false,
    stale: false,
    status: null,
    detectedWidgets: [],
    bookingWidgets: [],
    hasBooking: false,
    error: null,
    copyrightYear: null,
    ageSignals: [],
    insecure: false,
  };

  if (!url) return absent;

  const present = { ...absent, present: true };

  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,*/*' },
    });

    if (!response.ok) {
      return { ...present, status: response.status, error: `HTTP ${response.status}` };
    }

    const html = await readCapped(response);
    const detectedWidgets = Object.entries(CHAT_SIGNATURES)
      .filter(([, pattern]) => pattern.test(html))
      .map(([name]) => name);

    const bookingWidgets = Object.entries(BOOKING_SIGNATURES)
      .filter(([, pattern]) => pattern.test(html))
      .map(([name]) => name);

    const mobileFriendly = VIEWPORT.test(html);
    const year = copyrightYear(html);
    const insecure = response.url.startsWith('http://');

    const ageSignals = Object.entries(LEGACY_MARKUP)
      .filter(([, pattern]) => pattern.test(html))
      .map(([name]) => name);

    if (ANCIENT_GENERATORS.test(html)) ageSignals.push('dated_page_builder');
    if (!mobileFriendly) ageSignals.push('no_viewport_meta');
    if (insecure) ageSignals.push('no_https');
    if (year !== null && new Date().getFullYear() - year >= STALE_COPYRIGHT_YEARS) {
      ageSignals.push(`copyright_${year}`);
    }

    return {
      ...present,
      reachable: true,
      status: response.status,
      hasChat: detectedWidgets.length > 0,
      mobileFriendly,
      // Two independent signals, not one. A single missing viewport tag on an otherwise
      // current site isn't enough to tell an owner their site is dated.
      stale: ageSignals.length >= 2,
      detectedWidgets,
      bookingWidgets,
      hasBooking: bookingWidgets.length > 0,
      copyrightYear: year,
      ageSignals,
      insecure,
    };
  } catch (err) {
    // Unreachable is a real signal about the business, not a bug — record it and move on.
    return { ...present, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Stop reading once we have enough. Some sites will happily stream megabytes. */
async function readCapped(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return response.text();

  const decoder = new TextDecoder();
  let out = '';
  let bytes = 0;

  while (bytes < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    out += decoder.decode(value, { stream: true });
  }
  await reader.cancel().catch(() => {});
  return out;
}
