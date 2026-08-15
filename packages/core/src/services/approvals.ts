import { withWorkspace } from '../db.js';
import * as core from '../approvals.js';
import type { Approval, ApprovalKind } from '../schema.js';

/**
 * The approval queue's service surface. Deliberately the only place approve and reject
 * are reachable from — the MCP server never gets these, because an agent that can clear
 * its own review gate has no review gate.
 */

export function listApprovals(workspace: string, kind?: ApprovalKind): Promise<Approval[]> {
  return withWorkspace(workspace, () => core.listApprovals(kind));
}

export function getApproval(workspace: string, id: string): Promise<Approval | undefined> {
  return withWorkspace(workspace, () => core.getApproval(id));
}

export function approveItem(
  workspace: string,
  id: string,
  opts: { by: string; editedPayload?: Record<string, unknown> },
): Promise<void> {
  return withWorkspace(workspace, () => core.approveItem(id, opts));
}

/** The reason is mandatory. It's free to collect now and it's the only signal later. */
export function rejectItem(
  workspace: string,
  id: string,
  opts: { by: string; reason: string },
): Promise<void> {
  return withWorkspace(workspace, () => core.rejectItem(id, opts));
}
