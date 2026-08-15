import { query, queryOne, currentWorkspaceId } from './db.js';
import type { Approval, ApprovalKind } from './schema.js';

export class NotApprovedError extends Error {
  constructor(
    readonly approvalId: string,
    readonly detail: string,
  ) {
    super(`Not approved (${approvalId}): ${detail}`);
    this.name = 'NotApprovedError';
  }
}

export interface CreateApprovalInput {
  kind: ApprovalKind;
  placeId?: string | null;
  payload: Record<string, unknown>;
  /** What the agent based this on, so review takes seconds instead of re-research. */
  evidence?: Record<string, unknown>;
}

export async function createApproval(input: CreateApprovalInput): Promise<string> {
  const workspaceId = currentWorkspaceId();
  const row = await queryOne<{ id: string }>(
    `INSERT INTO approvals (workspace_id, place_id, kind, payload, evidence)
     VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [
      workspaceId, input.placeId ?? null, input.kind,
      JSON.stringify(input.payload), JSON.stringify(input.evidence ?? {}),
    ],
  );
  return row!.id;
}

export async function listApprovals(kind?: ApprovalKind): Promise<Approval[]> {
  const workspaceId = currentWorkspaceId();
  return query<Approval>(
    `SELECT * FROM approvals
      WHERE workspace_id = $1 AND status = 'pending' AND ($2::text IS NULL OR kind = $2)
      ORDER BY created_at ASC`,
    [workspaceId, kind ?? null],
  );
}

export async function getApproval(id: string): Promise<Approval | undefined> {
  const workspaceId = currentWorkspaceId();
  return queryOne<Approval>(`SELECT * FROM approvals WHERE workspace_id = $1 AND id = $2`, [
    workspaceId,
    id,
  ]);
}

/**
 * Approve, optionally with edits. `editedPayload` is what actually gets sent — editing
 * copy before approving is the most-used control in the queue, not an afterthought.
 */
export async function approveItem(
  id: string,
  opts: { by: string; editedPayload?: Record<string, unknown> } ,
): Promise<void> {
  const workspaceId = currentWorkspaceId();
  const rows = await query(
    `UPDATE approvals
        SET status = 'approved', decided_at = now(), decided_by = $3,
            edited_payload = COALESCE($4, edited_payload)
      WHERE workspace_id = $1 AND id = $2 AND status = 'pending'
      RETURNING id`,
    [workspaceId, id, opts.by, opts.editedPayload ? JSON.stringify(opts.editedPayload) : null],
  );
  if (rows.length === 0) throw new Error(`No pending approval ${id}`);
}

/**
 * Reject. The reason is required — free to collect now, and it's the only training
 * signal the planner will have for what a bad output looks like.
 */
export async function rejectItem(
  id: string,
  opts: { by: string; reason: string },
): Promise<void> {
  const workspaceId = currentWorkspaceId();
  const reason = opts.reason.trim();
  if (!reason) throw new Error('Rejection requires a reason');

  const rows = await query(
    `UPDATE approvals
        SET status = 'rejected', decided_at = now(), decided_by = $3, reject_reason = $4
      WHERE workspace_id = $1 AND id = $2 AND status = 'pending'
      RETURNING id`,
    [workspaceId, id, opts.by, reason],
  );
  if (rows.length === 0) throw new Error(`No pending approval ${id}`);
}

/**
 * The top of every send path. Nothing reaches a real business without passing through
 * here first — there is no bypass flag, and adding one is the change that breaks the
 * whole safety model.
 *
 * Returns the payload to send: the human's edit if there was one, otherwise the
 * agent's original.
 */
export async function requireApproved(
  approvalId: string,
  kind: ApprovalKind,
): Promise<Record<string, unknown>> {
  const approval = await getApproval(approvalId);
  if (!approval) throw new NotApprovedError(approvalId, 'no such approval in this workspace');
  if (approval.kind !== kind) {
    throw new NotApprovedError(approvalId, `is a ${approval.kind}, not a ${kind}`);
  }
  if (approval.status !== 'approved') {
    throw new NotApprovedError(approvalId, `status is ${approval.status}`);
  }
  return approval.edited_payload ?? approval.payload;
}
