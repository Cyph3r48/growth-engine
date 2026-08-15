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

export interface WebsiteCheckResult extends WebsiteSignal {
  url: string | null;
  status: number | null;
  detectedWidgets: string[];
  error: string | null;
}

export async function checkWebsite(url: string | null | undefined): Promise<WebsiteCheckResult> {
  const absent: WebsiteCheckResult = {
    url: url ?? null,
    present: false,
    reachable: false,
    hasChat: false,
    mobileFriendly: false,
    status: null,
    detectedWidgets: [],
    error: null,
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

    return {
      ...present,
      reachable: true,
      status: response.status,
      hasChat: detectedWidgets.length > 0,
      mobileFriendly: VIEWPORT.test(html),
      detectedWidgets,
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
