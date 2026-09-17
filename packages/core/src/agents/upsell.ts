/**
 * Upsell agent — weekly, `client` stage only.
 *
 * It proposes; it never sends and never prices. The output is an `upsell_offer` in the
 * approval queue carrying the client's own usage numbers as evidence, because the offer
 * that works is "your receptionist took 214 calls last month, 61 of them after hours,
 * and none of those people could book online" — a fact about them, not a promotion.
 *
 * Three rules (WP-15 completed the set the spec lists):
 *   1. tenure — receptionist-only for 90+ days → the website bundle
 *   2. renewal approaching — renewal_at inside the window → a human check-in before it
 *   3. gone quiet — no calls for 60 days → a check-in that admits it, not a usage pitch
 *
 * Copy is drafted by the LLM when one is configured (prose around a computed fact
 * sentence — the model never touches the numbers) and degrades to the fact sentence
 * with the reason recorded. Every rule suppresses against the suppression list and
 * never stacks a second pending offer on the same client.
 */
import { query, queryOne, currentWorkspaceId } from '../db.js';
import { tracked } from '../activities.js';
import { transitionStage } from '../lifecycle.js';
import { createApproval } from '../approvals.js';
import { assertNotSuppressed } from '../suppression.js';
import { draftOfferCopy, type OfferCopyInput } from '../integrations/anthropic.js';

/** How long on a receptionist-only plan before the website bundle is worth raising. */
const TENURE_DAYS = 90;

/** Usage window quoted in the offer. One month reads as a fact; a fortnight reads as cherry-picking. */
const USAGE_WINDOW_DAYS = 30;

/** How close to renewal_at a check-in is worth proposing. */
const RENEWAL_WINDOW_DAYS = 30;

/** No calls for this long and the client has gone quiet — reach out about that, not about usage. */
const GONE_QUIET_DAYS = 60;

export type UpsellRule = 'receptionist_tenure' | 'renewal_approaching' | 'gone_quiet';

export interface UpsellCandidate {
  placeId: string;
  name: string;
  approvalId: string;
  rule: UpsellRule;
  calls: number;
  afterHours: number;
  booked: number;
}

export interface UpsellResult {
  proposed: UpsellCandidate[];
  /** Clients that matched a rule but already have an offer waiting on a human. */
  alreadyQueued: string[];
}

export async function runUpsellSweep(): Promise<UpsellResult> {
  return tracked({ agent: 'upsell', action: 'sweep' }, async (ctx) => {
    const workspaceId = currentWorkspaceId();

    // Clients only. `client` per the spec; churn_risk and upsell_targeted are already
    // conversations — proposing into those is noise.
    const clients = await query<{
      place_id: string; name: string; plan: string | null; mrr: number | null;
      client_since: Date; renewal_at: Date | null;
    }>(
      `SELECT place_id, name, plan, mrr, client_since, renewal_at
         FROM businesses
        WHERE workspace_id = $1
          AND stage = 'client'`,
      [workspaceId],
    );

    const proposed: UpsellCandidate[] = [];
    const alreadyQueued: string[] = [];

    for (const client of clients) {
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

      const rule = await matchRule(workspaceId, client);
      if (!rule) continue;

      const usage = await usageFor(workspaceId, client.place_id);
      const factSentence = buildFactSentence(rule, client, usage);

      const copy = await draftOfferCopy({
        businessName: client.name,
        offerKind: rule === 'receptionist_tenure' ? 'website_bundle' : rule === 'renewal_approaching' ? 'renewal_check_in' : 'check_in',
        plan: client.plan,
        factSentence,
      });

      const approvalId = await createApproval({
        kind: 'upsell_offer',
        placeId: client.place_id,
        payload: {
          rule,
          offer: rule === 'receptionist_tenure' ? 'website_bundle' : rule === 'renewal_approaching' ? 'renewal_check_in' : 'check_in',
          businessName: client.name,
          currentPlan: client.plan,
          currentMrr: client.mrr,
          usage,
          // Copy is a draft for a human. The numbers are theirs; the prose is the model's,
          // and when no model is available the fact sentence IS the copy, honestly labelled.
          talkingPoint: factSentence,
          draftedCopy: copy.text,
          copyGenerator: copy.generator,
          ...(copy.fallbackReason ? { copyFallbackReason: copy.fallbackReason } : {}),
        },
        evidence: {
          rule,
          client_since: client.client_since,
          ...(client.renewal_at ? { renewal_at: client.renewal_at } : {}),
          ...(rule === 'gone_quiet' ? { quiet_days: GONE_QUIET_DAYS } : { window_days: USAGE_WINDOW_DAYS }),
          ...usage,
          copy_cost_usd: copy.costUsd,
          copy_tokens: copy.tokens,
        },
      });

      await transitionStage(client.place_id, 'upsell_targeted', {
        actor: 'upsell',
        reason: `${rule} rule fired`,
      });

      proposed.push({ placeId: client.place_id, name: client.name, approvalId, rule, ...usage });
    }

    ctx.note('proposed', proposed.length);
    ctx.note('already_queued', alreadyQueued.length);

    return { proposed, alreadyQueued };
  });
}

/** Which rule fires for this client, if any. At most one offer per sweep. */
async function matchRule(
  workspaceId: string,
  client: { place_id: string; plan: string | null; client_since: Date; renewal_at: Date | null },
): Promise<UpsellRule | null> {
  // Renewal approaching outranks everything: it is time-boxed by a real date, and a
  // missed renewal is the one conversation that cannot be had a week later.
  if (client.renewal_at) {
    const daysOut = (client.renewal_at.getTime() - Date.now()) / 86_400_000;
    if (daysOut <= RENEWAL_WINDOW_DAYS) return 'renewal_approaching';
  }

  // Gone quiet: no calls for the whole window — but only for a client old enough that
  // "no calls" is a change and not just a brand-new account nobody has wired up yet.
  if (client.client_since && client.client_since.getTime() <= Date.now() - GONE_QUIET_DAYS * 86_400_000) {
    const quiet = await queryOne<{ calls: number }>(
      `SELECT count(*)::int AS calls
         FROM client_call_events
        WHERE workspace_id = $1 AND place_id = $2
          AND started_at >= now() - make_interval(days => $3)`,
      [workspaceId, client.place_id, GONE_QUIET_DAYS],
    );
    if ((quiet?.calls ?? 0) === 0) return 'gone_quiet';
  }

  // Tenure: receptionist-only clients only — a client already on a bundle has nothing
  // to be sold here — after the plan has had time to be worth talking about, and only
  // with usage to point at. "Your receptionist handled 0 calls, want to spend more?" is
  // the one version of this message that loses the client you already have.
  if (client.client_since && client.client_since.getTime() <= Date.now() - TENURE_DAYS * 86_400_000) {
    if (client.plan && client.plan.toLowerCase().includes('website')) return null;
    const usage = await usageFor(workspaceId, client.place_id);
    if (usage.calls === 0) return null;
    return 'receptionist_tenure';
  }

  return null;
}

/**
 * The fact sentence. Every number in it is computed here, and the model is told to
 * write around it, never restate it — the Upsell spec's split, same as the audit's
 * revenue scene.
 */
function buildFactSentence(
  rule: UpsellRule,
  client: { name: string; plan: string | null; client_since: Date; renewal_at: Date | null },
  usage: { calls: number; afterHours: number; booked: number },
): string {
  if (rule === 'renewal_approaching') {
    const date = client.renewal_at ? client.renewal_at.toISOString().slice(0, 10) : 'soon';
    return `Your renewal comes up on ${date}.`;
  }
  if (rule === 'gone_quiet') {
    return `It has been quiet — we have not seen a call from your lines in ${GONE_QUIET_DAYS} days.`;
  }
  return (
    `Your receptionist handled ${usage.calls} calls in the last ` +
    `${USAGE_WINDOW_DAYS} days, ${usage.afterHours} of them outside business ` +
    `hours, and booked ${usage.booked}.`
  );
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