/**
 * Operations that make an agent do work.
 *
 * The bodies arrive with their work packages; the signatures are here now so that when
 * the dashboard, the MCP server, and the scheduler each need "run discovery", they all
 * find the same function instead of inventing three of their own — which is how a
 * guardrail ends up enforced in two adapters and missing from the third.
 */
import { withWorkspace } from '../db.js';
import { transitionStage } from '../lifecycle.js';
import type { Stage } from '../schema.js';

export class NotImplementedError extends Error {
  constructor(operation: string, wp: string) {
    super(`${operation} is not implemented yet — ${wp} owns it.`);
    this.name = 'NotImplementedError';
  }
}

export interface DiscoveryInput {
  vertical: string;
  city?: string;
  radiusMeters?: number;
  targetCount?: number;
}

export interface DiscoveryResult {
  found: number;
  deduped: number;
  suppressed: number;
  detailsCalls: number;
  qualified: string[];
  rejected: string[];
  costUsd: number;
}

/**
 * Search → dedupe → suppression filter → *then* Details calls on survivors only.
 * Returns an empty batch rather than filler when nothing qualifies.
 */
export async function runDiscovery(
  _workspace: string,
  _input: DiscoveryInput,
): Promise<DiscoveryResult> {
  throw new NotImplementedError('runDiscovery', 'WP-4');
}

export interface AuditResult {
  placeId: string;
  status: 'ready' | 'insufficient_evidence';
  auditId: string | null;
  approvalId: string | null;
}

/**
 * Refuses to emit a revenue range while the vertical's `benchmarks_verified` is false,
 * and refuses with `insufficient_evidence` when the review sample supports no finding.
 * Both refusals are the feature, not a gap.
 */
export async function buildAudit(_workspace: string, _placeId: string): Promise<AuditResult> {
  throw new NotImplementedError('buildAudit', 'WP-5');
}

/**
 * Puts a message in the approval queue. It does not send — nothing in the services layer
 * sends without a separately approved `approvalId`, and no MCP tool reaches a send path
 * at all.
 */
export async function queueOutreach(
  _workspace: string,
  _placeId: string,
  _opts: { touchNumber?: number } = {},
): Promise<{ approvalId: string }> {
  throw new NotImplementedError('queueOutreach', 'WP-9');
}

/**
 * The kill switch. Deliberately unbuilt: every agent today is invoked synchronously from
 * a CLI command, so Ctrl-C is the kill switch and a flag in the database would be
 * theatre. This becomes real when the job queue lands and work outlives the terminal.
 */
export async function pauseAgents(_workspace: string, _paused: boolean): Promise<void> {
  throw new NotImplementedError('pauseAgents', 'WP-7, with the job queue');
}

/**
 * Manual stage override from the board. Goes through the same validation as any agent
 * move — a human drag is still an illegal transition if the state machine says so.
 */
export async function moveStage(
  workspace: string,
  placeId: string,
  to: Stage,
  opts: { by: string; reason?: string },
): Promise<{ from: Stage; to: Stage }> {
  return withWorkspace(workspace, () =>
    transitionStage(placeId, to, { actor: opts.by, reason: opts.reason }),
  );
}
