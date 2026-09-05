import { query, withWorkspace, withTx } from '../db.js';
import * as core from '../approvals.js';
import { transitionStage, InvalidTransitionError } from '../lifecycle.js';
import { enqueue } from '../jobs.js';
import { RENDER_CAPABILITY } from '../agents/video.js';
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

export interface DecisionResult {
  id: string;
  status: 'approved' | 'rejected';
  /** The stage move the decision caused, when it caused one. */
  transition: { from: string; to: string } | null;
  /** The job the decision queued, when it queued one. */
  jobId: string | null;
}

/**
 * Approve, optionally with edits. `editedPayload` is what actually gets used downstream —
 * editing copy before approving is the most-used control in the queue, not an afterthought.
 *
 * Approving an audit is what moves a business to `audited`: BUILD_SPEC §3.2 defines that
 * transition as "audit and video complete **and approved**", so the agent that wrote the
 * draft deliberately left the stage alone.
 */
export async function approveItem(
  workspace: string,
  id: string,
  opts: { by: string; editedPayload?: Record<string, unknown> },
): Promise<DecisionResult> {
  return withWorkspace(workspace, async () => {
    const approval = await core.getApproval(id);
    if (!approval) throw new Error(`No such approval: ${id}`);

    return withTx(async () => {
      await core.approveItem(id, opts);

      let transition: DecisionResult['transition'] = null;
      let jobId: string | null = null;

      if (approval.kind === 'audit' && approval.place_id) {
        await query(`UPDATE audits SET status = 'approved' WHERE id = $1`, [auditIdOf(approval, opts)]);
        try {
          transition = await transitionStage(approval.place_id, 'audited', {
            actor: opts.by,
            reason: 'audit approved',
          });
        } catch (err) {
          // audited → audited is the stale-duplicate signature: a leftover pending draft
          // on a business that was already audited. Say what the operator should do
          // instead of dumping a transition-table error. Any other illegal transition is
          // a stage the queue doesn't expect — rethrow the real error untouched rather
          // than misdiagnose it as a stale duplicate.
          if (
            err instanceof InvalidTransitionError &&
            err.from === 'audited' &&
            err.to === 'audited'
          ) {
            throw new Error(
              `${approval.place_id} is already audited — this draft is stale (a duplicate from ` +
                `before the queue stopped stacking them). Reject it; the business stays audited ` +
                `and the newer video is unaffected.`,
            );
          }
          throw err;
        }

        // Queue the render off the approved copy. Enqueuing inside this transaction is
        // deliberate: if the approval rolls back, so does the job, and no worker ever
        // sees a render for copy that was never approved. This is not one agent calling
        // another — it writes state and lets the worker dispatch.
        jobId = await enqueue({
          kind: 'render_video',
          placeId: approval.place_id,
          payload: { approvalId: id, auditId: auditIdOf(approval, opts) },
          requires: RENDER_CAPABILITY,
        });
      }

      return { id, status: 'approved' as const, transition, jobId };
    });
  });
}

/**
 * Reject. The reason is mandatory — free to collect now, and the only training signal
 * the planner will ever have for what a bad output looks like.
 *
 * A rejected audit does not move the business anywhere. It stays `qualified` so the
 * audit can be rebuilt after the underlying problem is fixed.
 */
export async function rejectItem(
  workspace: string,
  id: string,
  opts: { by: string; reason: string },
): Promise<DecisionResult> {
  return withWorkspace(workspace, async () => {
    const approval = await core.getApproval(id);
    if (!approval) throw new Error(`No such approval: ${id}`);

    return withTx(async () => {
      await core.rejectItem(id, opts);

      if (approval.kind === 'audit') {
        await query(`UPDATE audits SET status = 'rejected' WHERE id = $1`, [
          auditIdOf(approval, {}),
        ]);
      }

      return { id, status: 'rejected' as const, transition: null, jobId: null };
    });
  });
}

/** The audit row an approval refers to, from whichever payload is current. */
function auditIdOf(
  approval: Approval,
  opts: { editedPayload?: Record<string, unknown> },
): string | null {
  const payload = opts.editedPayload ?? approval.edited_payload ?? approval.payload;
  const id = (payload as { auditId?: unknown }).auditId;
  return typeof id === 'string' ? id : null;
}
