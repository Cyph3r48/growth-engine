/**
 * The public landing page's service surface.
 *
 * **These are the only service functions that take no workspace**, and that is
 * deliberate rather than an oversight: the caller is an anonymous browser holding an
 * unguessable token and nothing else. It has no workspace to name, and asking it to
 * name one would mean trusting it to. The token is the credential, it resolves to
 * exactly one video row, and everything the page can reach is reached through it.
 *
 * Nothing here can enumerate, list, or reach a second business.
 */
import * as core from '../watch.js';
import { withWorkspace } from '../db.js';

export type { WatchEvent, VideoByToken, RecordWatchResult, WatchSummary } from '../watch.js';
export { isWatchEvent, PROGRESS_MARKS } from '../watch.js';

/** Resolve a landing-page token to its video, or undefined. */
export function getVideoByToken(token: string): Promise<core.VideoByToken | undefined> {
  return core.getVideoByToken(token);
}

/** Record one player event. Undefined means the token is unknown — a 404, not an error. */
export function recordWatchEvent(
  input: core.RecordWatchInput,
): Promise<core.RecordWatchResult | undefined> {
  return core.recordWatchEvent(input);
}

/** What the operator sees against a business. Workspace-scoped, unlike the token path. */
export function getWatchSummary(
  workspace: string,
  placeId: string,
): Promise<core.WatchSummary | undefined> {
  return withWorkspace(workspace, () => core.getWatchSummary(placeId));
}
