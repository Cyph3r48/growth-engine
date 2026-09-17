/**
 * The account record and offer outcomes — WP-15.
 *
 * The Client Lifecycle spec asks for more than a sales record: package, start date,
 * billing status, renewal date. Manual entry is the design ("do not wire a payment
 * processor"); the operator records what their own billing says and the churn/upsell
 * rules read it.
 *
 * Offer outcomes live here too. `approvals.status` says whether *we* chose to put an
 * offer in front of a client; `approvals.outcome` says what the *client* said about it.
 * The Planner would read one as the other — that is the whole reason the column exists.
 *
 * Every function takes an explicit workspace. Stage moves go through transitionStage,
 * never raw SQL — an account edit must not become a stage change nobody validated.
 */
import { query, queryOne, withWorkspace } from '../db.js';
import { transitionStage, InvalidTransitionError } from '../lifecycle.js';

export type BillingStatus = 'current' | 'failed' | 'cancelled';
export const BILLING_STATUSES: readonly BillingStatus[] = ['current', 'failed', 'cancelled'];

export type OfferOutcome = 'accepted' | 'declined' | 'no_response';
export const OFFER_OUTCOMES: readonly OfferOutcome[] = ['accepted', 'declined', 'no_response'];

export interface AccountUpdate {
  /** The package name, exactly as the operator bills it ('receptionist', 'website bundle'). */
  plan?: string | null;
  /** Monthly recurring revenue in whole dollars. */
  mrr?: number | null;
  /** Renewal/anniversary date, ISO YYYY-MM-DD. */
  renewalAt?: string | null;
  billingStatus?: BillingStatus;
}

export interface AccountRecord {
  placeId: string;
  name: string;
  plan: string | null;
  mrr: number | null;
  renewalAt: string | null;
  billingStatus: BillingStatus;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Record what billing says about a client.
 *
 * Omitted (undefined) leaves a field unchanged; an explicit null clears it — except
 * billing_status, which the schema keeps NOT NULL, so it can be set to a status or
 * left alone, never cleared. The SET clause is built only from the static whitelist
 * below; no column name ever comes from input.
 */
export async function setClientAccount(
  workspace: string,
  placeId: string,
  update: AccountUpdate,
): Promise<AccountRecord> {
  if (update.billingStatus && !BILLING_STATUSES.includes(update.billingStatus)) {
    throw new Error(`Unknown billing status "${update.billingStatus}" — use one of ${BILLING_STATUSES.join(', ')}`);
  }
  if (update.renewalAt !== undefined && update.renewalAt !== null && !ISO_DATE.test(update.renewalAt)) {
    throw new Error(`renewalAt must be an ISO date (YYYY-MM-DD), got "${update.renewalAt}"`);
  }
  if (update.mrr !== undefined && update.mrr !== null && (!Number.isFinite(update.mrr) || update.mrr < 0)) {
    throw new Error(`mrr must be a non-negative number, got ${update.mrr}`);
  }

  return withWorkspace(workspace, async () => {
    const COLUMNS = 'place_id, name, plan, mrr, renewal_at, billing_status';

    // Static whitelist — values come from input, column names never do.
    const fields: Array<{ column: string; value: unknown }> = [];
    if (update.plan !== undefined) fields.push({ column: 'plan', value: update.plan });
    if (update.mrr !== undefined) fields.push({ column: 'mrr', value: update.mrr });
    if (update.renewalAt !== undefined) fields.push({ column: 'renewal_at', value: update.renewalAt });
    if (update.billingStatus !== undefined) fields.push({ column: 'billing_status', value: update.billingStatus });

    const where = `WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = $1) AND place_id = $2`;
    // Nothing to change: a plain read-back (setClientAccount is also the account reader).
    const sql =
      fields.length === 0
        ? `SELECT ${COLUMNS} FROM businesses ${where}`
        : `UPDATE businesses SET ${fields.map((f, i) => `${f.column} = $${i + 3}`).join(', ')} ${where} RETURNING ${COLUMNS}`;

    const row = await queryOne<{
      place_id: string;
      name: string;
      plan: string | null;
      mrr: number | null;
      renewal_at: Date | null;
      billing_status: BillingStatus;
    }>(
      sql,
      [workspace, placeId, ...fields.map((f) => f.value)],
    );
    if (!row) throw new Error(`No such business in workspace ${workspace}: ${placeId}`);

    return {
      placeId: row.place_id,
      name: row.name,
      plan: row.plan,
      mrr: row.mrr,
      renewalAt: row.renewal_at ? row.renewal_at.toISOString().slice(0, 10) : null,
      billingStatus: row.billing_status,
    };
  });
}

/** Record what the client answered to a proposed offer. One answer, ever. */
export async function recordOfferOutcome(
  workspace: string,
  approvalId: string,
  outcome: OfferOutcome,
  opts: { by?: string } = {},
): Promise<{ id: string; outcome: OfferOutcome; transition: { from: string; to: string } | null }> {
  if (!OFFER_OUTCOMES.includes(outcome)) {
    throw new Error(`Unknown outcome "${outcome}" — use one of ${OFFER_OUTCOMES.join(', ')}`);
  }

  return withWorkspace(workspace, async () => {
    const existing = await queryOne<{ id: string; place_id: string; kind: string; outcome: string | null; status: string }>(
      `SELECT id, place_id, kind, outcome, status FROM approvals
        WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = $1) AND id = $2`,
      [workspace, approvalId],
    );
    if (!existing) throw new Error(`No such approval in workspace ${workspace}: ${approvalId}`);
    if (existing.kind !== 'upsell_offer') {
      throw new Error(`Outcomes are recorded on upsell offers, not ${existing.kind}`);
    }
    if (existing.outcome !== null) {
      throw new Error(`Outcome already recorded for this offer (${existing.outcome}); it cannot be re-decided`);
    }
    if (existing.status !== 'approved') {
      throw new Error('An offer the operator did not approve has no client answer to record');
    }

    const rows = await query(
      `UPDATE approvals
          SET outcome = $3, outcome_at = now(), decided_by = COALESCE(decided_by, $4)
        WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = $1) AND id = $2
          AND outcome IS NULL
      RETURNING id`,
      [workspace, approvalId, outcome, opts.by ?? 'human'],
    );
    if (rows.length === 0) throw new Error('Outcome already recorded for this offer; it cannot be re-decided');

    // The stage table: accepted → expanded (additional MRR booked), declined → back to
    // client. no_response moves nothing — the silence is the fact, not a decision.
    let transition: { from: string; to: string } | null = null;
    if (outcome === 'accepted' || outcome === 'declined') {
      try {
        const moved = await transitionStage(existing.place_id, outcome === 'accepted' ? 'expanded' : 'client', {
          actor: 'outcome',
          reason: `offer ${outcome}`,
        });
        transition = moved;
      } catch (err) {
        // The client's answer is recorded even when the stage machine disagrees with
        // where the card currently sits — the answer is the fact. Say where it stands.
        if (err instanceof InvalidTransitionError) {
          throw new Error(
            `Outcome recorded, but the stage move ${err.from} → ${err.to} is not legal from where ` +
              `this business sits now — fix the card on the board.`,
          );
        }
        throw err;
      }
    }

    return { id: approvalId, outcome, transition };
  });
}