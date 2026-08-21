/**
 * Watch tracking.
 *
 * The landing page is the one part of this system a prospect touches directly, so
 * everything here is written for a caller that is not trusted: the token is the only
 * credential, it buys read access to exactly one video, and every write is clamped to a
 * value the schema already allows.
 *
 * Watch-through is the cheapest high-signal data point available. A reply says someone
 * is interested; a 75% watch says the audit landed even when they never reply, and that
 * is what the planner eventually learns from.
 */
import { createHash } from 'node:crypto';
import { query, queryOne, currentWorkspaceId } from './db.js';
import type { Video } from './schema.js';

export const WATCH_EVENTS = ['open', 'play', 'progress', 'ended'] as const;
export type WatchEvent = (typeof WATCH_EVENTS)[number];

/** The quartiles the player reports. Anything else is not a progress event. */
export const PROGRESS_MARKS = [25, 50, 75, 100] as const;

export function isWatchEvent(value: string): value is WatchEvent {
  return (WATCH_EVENTS as readonly string[]).includes(value);
}

export interface VideoByToken {
  video: Video;
  businessName: string;
}

/**
 * Resolve a landing-page token. Deliberately **not** workspace-scoped: the token is
 * unguessable and the public page has no workspace context to offer. It is the only
 * lookup in the system that crosses that boundary, which is why it returns one row by a
 * unique key and nothing else.
 */
export async function getVideoByToken(token: string): Promise<VideoByToken | undefined> {
  if (!token) return undefined;

  const row = await queryOne<Video & { business_name: string }>(
    `SELECT v.*, b.name AS business_name
       FROM videos v
       JOIN businesses b ON b.workspace_id = v.workspace_id AND b.place_id = v.place_id
      WHERE v.token = $1 AND v.status = 'rendered'`,
    [token],
  );
  if (!row) return undefined;

  const { business_name, ...video } = row;
  return { video: video as Video, businessName: business_name };
}

/**
 * Pseudonymise a viewer.
 *
 * Salted with a per-install secret and the current date, so the same viewer is
 * recognisable within one day and not across days — enough to tell one person watching
 * three times from three people watching once, and not enough to build a profile.
 *
 * No salt configured returns null rather than falling back to a bare hash of the
 * address. An unsalted IP hash is trivially reversible by brute force over the whole
 * address space, so it is a raw IP wearing a disguise, and this system has a standing
 * rule against storing one.
 */
export function hashViewer(ip: string | undefined, now = new Date()): string | null {
  const salt = process.env.TRACKING_SALT ?? process.env.SETTINGS_SECRET;
  if (!salt || !ip) return null;

  const day = now.toISOString().slice(0, 10);
  return createHash('sha256').update(`${salt}:${day}:${ip}`).digest('hex').slice(0, 32);
}

export interface RecordWatchInput {
  token: string;
  kind: WatchEvent;
  /** Required for `progress`, ignored otherwise. */
  pct?: number | null;
  ip?: string;
  userAgent?: string;
}

export interface RecordWatchResult {
  videoId: string;
  placeId: string;
  maxWatchedPct: number;
}

/**
 * Record one event from the landing page.
 *
 * Returns undefined for an unknown token rather than throwing — the caller is a public
 * endpoint and an unknown token is a 404, not an incident. Progress is monotonic: a
 * player that seeks backwards, or a second viewing, cannot lower a business's best watch.
 */
export async function recordWatchEvent(
  input: RecordWatchInput,
): Promise<RecordWatchResult | undefined> {
  const found = await getVideoByToken(input.token);
  if (!found) return undefined;

  const { video } = found;
  const pct =
    input.kind === 'progress' && PROGRESS_MARKS.includes(input.pct as never)
      ? (input.pct as number)
      : null;

  // A progress event that names no valid quartile is a malformed one; recording it as a
  // bare 'progress' would violate the CHECK and take the endpoint down with a 500.
  if (input.kind === 'progress' && pct === null) return undefined;

  await query(
    `INSERT INTO video_events (workspace_id, video_id, place_id, kind, pct, ip_hash, user_agent)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      video.workspace_id, video.id, video.place_id, input.kind, pct,
      hashViewer(input.ip),
      // Long enough to tell a browser from a link-preview bot, short enough not to be
      // a place someone stuffs data.
      input.userAgent?.slice(0, 300) ?? null,
    ],
  );

  const reached = input.kind === 'ended' ? 100 : (pct ?? 0);
  const updated = await queryOne<{ max_watched_pct: number }>(
    `UPDATE videos SET
       max_watched_pct = GREATEST(max_watched_pct, $2),
       first_played_at = CASE WHEN $3 THEN COALESCE(first_played_at, now()) ELSE first_played_at END
     WHERE id = $1
     RETURNING max_watched_pct`,
    [video.id, reached, input.kind === 'play'],
  );

  return {
    videoId: video.id,
    placeId: video.place_id,
    maxWatchedPct: updated?.max_watched_pct ?? video.max_watched_pct,
  };
}

export interface WatchSummary {
  videoId: string;
  placeId: string;
  maxWatchedPct: number;
  firstPlayedAt: Date | null;
  events: { kind: WatchEvent; pct: number | null; created_at: Date }[];
}

/** What the dashboard shows against a business. Workspace-scoped, unlike the token path. */
export async function getWatchSummary(placeId: string): Promise<WatchSummary | undefined> {
  const workspaceId = currentWorkspaceId();
  const video = await queryOne<Video>(
    `SELECT * FROM videos WHERE workspace_id = $1 AND place_id = $2
      ORDER BY created_at DESC LIMIT 1`,
    [workspaceId, placeId],
  );
  if (!video) return undefined;

  const events = await query<{ kind: WatchEvent; pct: number | null; created_at: Date }>(
    `SELECT kind, pct, created_at FROM video_events
      WHERE workspace_id = $1 AND video_id = $2 ORDER BY created_at ASC`,
    [workspaceId, video.id],
  );

  return {
    videoId: video.id,
    placeId,
    maxWatchedPct: video.max_watched_pct,
    firstPlayedAt: video.first_played_at,
    events,
  };
}
