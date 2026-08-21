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
import * as discovery from '../agents/discovery.js';
import * as audit from '../agents/audit.js';
import * as jobs from '../jobs.js';
import * as lifecycle from '../agents/lifecycle.js';
import * as upsell from '../agents/upsell.js';
import * as vapi from '../integrations/vapi.js';
import type { Job, JobStatus, Stage } from '../schema.js';

export class NotImplementedError extends Error {
  constructor(operation: string, wp: string) {
    super(`${operation} is not implemented yet — ${wp} owns it.`);
    this.name = 'NotImplementedError';
  }
}

export type { DiscoveryInput, DiscoveryResult, ScoredLead } from '../agents/discovery.js';

/**
 * Search → dedupe → suppression filter → *then* Details calls on survivors only.
 * Returns an empty batch rather than filler when nothing qualifies.
 */
export function runDiscovery(
  workspace: string,
  input: discovery.DiscoveryInput,
): Promise<discovery.DiscoveryResult> {
  return withWorkspace(workspace, () => discovery.runDiscovery(input));
}

export type { AuditResult } from '../agents/audit.js';

/**
 * Refuses to emit a revenue range while the vertical's `benchmarks_verified` is false,
 * and refuses with `insufficient_evidence` when the review sample supports no finding.
 * Both refusals are the feature, not a gap.
 */
export function buildAudit(workspace: string, placeId: string): Promise<audit.AuditResult> {
  return withWorkspace(workspace, () => audit.buildAudit(placeId));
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
 * The kill switch. Real now that work outlives the terminal that started it: paused
 * workers claim nothing on any box, so this stops the pipeline everywhere rather than
 * only where someone happens to be holding Ctrl-C.
 *
 * A job already running is left to finish. Killing a render halfway produces a corrupt
 * file and an attempt that has to be redone anyway; the useful guarantee is that nothing
 * *new* starts.
 */
export function pauseAgents(workspace: string, paused: boolean): Promise<void> {
  return withWorkspace(workspace, () => jobs.setPaused(paused));
}

export function agentsPaused(workspace: string): Promise<boolean> {
  return withWorkspace(workspace, () => jobs.isPaused());
}

/** What the queue is doing, for the dashboard and for `npm run pipeline`. */
export function listJobs(workspace: string, status?: JobStatus): Promise<Job[]> {
  return withWorkspace(workspace, () => jobs.listJobs(status));
}

export type { SweepResult } from '../agents/lifecycle.js';
export type { UpsellResult, UpsellCandidate } from '../agents/upsell.js';
export type { ClientHealth } from '../integrations/vapi.js';

/**
 * Time-driven transitions: leads that went quiet, dead leads whose cooling-off expired,
 * clients whose call volume collapsed. Safe to run repeatedly — every rule is a date or
 * a count, so a second run in the same hour changes nothing.
 */
export function runLifecycleSweep(workspace: string): Promise<lifecycle.SweepResult> {
  return withWorkspace(workspace, () => lifecycle.runLifecycleSweep());
}

/**
 * Proposes upsell offers into the queue. It never sends and never prices — the numbers
 * in the offer are the client's own usage, and the pitch is a draft for a human.
 */
export function runUpsellSweep(workspace: string): Promise<upsell.UpsellResult> {
  return withWorkspace(workspace, () => upsell.runUpsellSweep());
}

/** Tenure, plan, usage and the trend that precedes churn. */
export function getClientHealth(workspace: string): Promise<vapi.ClientHealth[]> {
  return withWorkspace(workspace, () => vapi.getClientHealth());
}

/**
 * Record one Vapi call. Warm only — this stores that a call happened to a client's own
 * inbound line. Nothing here can place one.
 */
export function ingestCallEvent(
  workspace: string,
  event: vapi.VapiCallEvent,
): Promise<{ id: string; afterHours: boolean } | undefined> {
  return withWorkspace(workspace, () => vapi.recordCallEvent(event));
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
