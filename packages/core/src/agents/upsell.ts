/**
 * Upsell agent — weekly, `client` stage only.
 *
 * It proposes; it never sends and never prices. The output is an `upsell_offer` in the
 * approval queue carrying the client's own usage numbers as evidence, because the offer
 * that works is "your receptionist took 214 calls last month, 61 of them after hours,
 * and none of those people could book online" — a fact about them, not a promotion.
 *
 * Deliberately one rule. The spec lists several (renewal approaching, contact gone
 * quiet), but with no clients yet there is nothing to tune them against, and a rule
 * tuned on imagination fires on the wrong clients and trains the operator to dismiss the
 * queue. The rest arrive when there are clients to observe.
 */
import { query, queryOne, currentWorkspaceId } from '../db.js';
import { tracked } from '../activities.js';
import { transitionStage } from '../lifecycle.js';
import { createApproval } from '../approvals.js';
import { assertNotSuppressed } from '../suppression.js';

/** How long on a receptionist-only plan before the website bundle is worth raising. */
const TENURE_DAYS = 90;

/** Usage window quoted in the offer. One month reads as a fact; a fortnight reads as cherry-picking. */
const USAGE_WINDOW_DAYS = 30;

export interface UpsellCandidate {
  placeId: string;
  name: string;
  approvalId: string;
  calls: number;
  afterHours: number;
  booked: number;
}

export interface UpsellResult {
  proposed: UpsellCandidate[];
  /** Clients that matched the rule but already have an offer waiting on a human. */
  alreadyQueued: string[];
}

export async function runUpsellSweep(): Promise<UpsellResult> {
  return tracked({ agent: 'upsell', action: 'sweep' }, async (ctx) => {
    const workspaceId = currentWorkspaceId();

    const candidates = await query<{
      place_id: string; name: string; plan: string | null; mrr: number | null; client_since: Date;
    }>(
      `SELECT place_id, name, plan, mrr, client_since
         FROM businesses
        WHERE workspace_id = $1
          AND stage = 'client'
          AND client_since IS NOT NULL
          AND client_since <= (now() - make_interval(days => $2))::date
          -- Receptionist-only. A client already on a bundle has nothing to be sold here.
          AND (plan IS NULL OR plan NOT ILIKE '%website%')`,
      [workspaceId, TENURE_DAYS],
    );

    const proposed: UpsellCandidate[] = [];
    const alreadyQueued: string[] = [];

    for (const client of candidates) {
      // A client who opted out of marketing is still a client. The suppression list
      // governs contact, and an upsell is contact.
      try {
        await assertNotSuppressed(client.place_id);
      } catch {
        continue;
      }

      const pending = await queryOne<{ id: string }>(
        `SELECT id FROM approvals
          WHERE workspace_id = $1 AND place_id = $2
            AND kind = 'upsell_offer' AND status = 'pending'`,
        [workspaceId, client.place_id],
      );
      if (pending) {
        alreadyQueued.push(client.place_id);
        continue;
      }

      const usage = await usageFor(workspaceId, client.place_id);

      // No usage, no offer. "Your receptionist handled 0 calls, want to spend more?" is
      // the one version of this message that loses the client you already have.
      if (usage.calls === 0) continue;

      const approvalId = await createApproval({
        kind: 'upsell_offer',
        placeId: client.place_id,
        payload: {
          offer: 'website_bundle',
          businessName: client.name,
          currentPlan: client.plan,
          currentMrr: client.mrr,
          usage,
          // Copy is a draft for a human. The numbers are theirs; the pitch is not.
          talkingPoint:
            `Your receptionist handled ${usage.calls} calls in the last ` +
            `${USAGE_WINDOW_DAYS} days, ${usage.afterHours} of them outside business ` +
            `hours, and booked ${usage.booked}.`,
        },
        evidence: {
          rule: `receptionist-only for ${TENURE_DAYS}+ days`,
          client_since: client.client_since,
          window_days: USAGE_WINDOW_DAYS,
          ...usage,
        },
      });

      await transitionStage(client.place_id, 'upsell_targeted', {
        actor: 'upsell',
        reason: 'website bundle proposed',
      });

      proposed.push({ placeId: client.place_id, name: client.name, approvalId, ...usage });
    }

    ctx.note('proposed', proposed.length);
    ctx.note('already_queued', alreadyQueued.length);

    return { proposed, alreadyQueued };
  });
}

async function usageFor(
  workspaceId: string,
  placeId: string,
): Promise<{ calls: number; afterHours: number; booked: number }> {
  const row = await queryOne<{ calls: number; after_hours: number; booked: number }>(
    `SELECT count(*)::int AS calls,
            count(*) FILTER (WHERE after_hours)::int AS after_hours,
            count(*) FILTER (WHERE booked)::int AS booked
       FROM client_call_events
      WHERE workspace_id = $1 AND place_id = $2
        AND started_at >= now() - make_interval(days => $3)`,
    [workspaceId, placeId, USAGE_WINDOW_DAYS],
  );
  return { calls: row?.calls ?? 0, afterHours: row?.after_hours ?? 0, booked: row?.booked ?? 0 };
}
