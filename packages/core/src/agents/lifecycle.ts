/**
 * Lifecycle agent — rules, not judgment.
 *
 * It owns the transitions nothing else owns: a lead that stopped replying, a dead lead
 * whose cooling-off period has expired, a client whose call volume fell off a cliff. All
 * of them are things that become true because time passed rather than because an agent
 * did something, so nobody notices them without a sweep.
 *
 * Everything here is a date comparison or a count. If a rule ever needs to weigh two
 * things against each other, it belongs in the queue as an approval, not here.
 */
import { query, currentWorkspaceId } from '../db.js';
import { tracked } from '../activities.js';
import { transitionStage } from '../lifecycle.js';
import { filterSuppressedPlaceIds } from '../suppression.js';
import type { Stage } from '../schema.js';

/**
 * Silence after the last touch before a lead is called dead.
 *
 * Follow-ups run +3/+7/+14 days (BUILD_SPEC §6.3), so this starts counting from the last
 * one actually sent rather than from first contact — a sequence that stalled halfway
 * has not been exhausted, it has been interrupted, and burying it would hide the bug.
 */
const SILENCE_DAYS = 14;

/** Stages that re-enter the pipeline once `reapproach_after` passes. */
const REAPPROACHABLE: readonly Stage[] = ['rejected', 'no_response', 'declined', 'churned'];

/**
 * Client call-volume collapse. Compares the last 30 days against the 30 before it.
 *
 * The floor matters as much as the ratio: a client who took 4 calls last month and 1
 * this month is not churning, they are a small business in a quiet month, and paging
 * the operator about it every week trains them to ignore the flag.
 */
const HEALTH = { windowDays: 30, minBaselineCalls: 20, collapseRatio: 0.5 };

export interface SweepResult {
  /** Went quiet after outreach. */
  noResponse: string[];
  /** Cooling-off expired; back to `qualified` for a fresh audit. */
  reapproached: string[];
  /** Call volume collapsed against the previous window. */
  churnRisk: string[];
  /** Suppressed leads that were due for re-approach and were skipped. */
  suppressedSkipped: string[];
}

export async function runLifecycleSweep(): Promise<SweepResult> {
  return tracked({ agent: 'lifecycle', action: 'sweep' }, async (ctx) => {
    // Sequential, not parallel: both churn rules move the same card, and one business
    // can match both (failed payment AND collapsed calls). The exclude set dedupes —
    // a card moved by the call-volume rule is not re-moved by the billing rule.
    const callVolume = await sweepClientHealth();
    const account = await sweepAccountHealth(new Set(callVolume.flagged));
    for (const s of [...callVolume.skipped, ...account.skipped]) {
      ctx.note('churn_skipped', `${s.placeId}: ${s.reason}`);
    }
    const result: SweepResult = {
      noResponse: await sweepSilentLeads(),
      reapproached: [],
      churnRisk: [...callVolume.flagged, ...account.flagged],
      suppressedSkipped: [],
    };

    const { moved, skipped } = await sweepReapproach();
    result.reapproached = moved;
    result.suppressedSkipped = skipped;

    ctx.note('no_response', result.noResponse.length);
    ctx.note('reapproached', result.reapproached.length);
    ctx.note('churn_risk', result.churnRisk.length);
    ctx.note('suppressed_skipped', result.suppressedSkipped.length);

    return result;
  });
}

/**
 * `outreached` → `no_response`.
 *
 * Requires that a touch was actually sent. A business sitting at `outreached` with no
 * touch behind it is a bug in the outreach agent, and quietly marking it dead would
 * bury the evidence — it stays put, visibly stuck, where the board's stale flag shows it.
 */
async function sweepSilentLeads(): Promise<string[]> {
  const workspaceId = currentWorkspaceId();

  const due = await query<{ place_id: string }>(
    `SELECT b.place_id
       FROM businesses b
      WHERE b.workspace_id = $1
        AND b.stage = 'outreached'
        AND b.last_contacted_at IS NOT NULL
        AND b.last_contacted_at < now() - make_interval(days => $2)
        AND NOT EXISTS (
          SELECT 1 FROM scheduled_touches t
           WHERE t.workspace_id = b.workspace_id AND t.place_id = b.place_id
             AND t.status = 'pending'
        )`,
    [workspaceId, SILENCE_DAYS],
  );

  const moved: string[] = [];
  for (const row of due) {
    await transitionStage(row.place_id, 'no_response', {
      actor: 'lifecycle',
      reason: `no reply for ${SILENCE_DAYS} days after the last touch`,
    });
    moved.push(row.place_id);
  }
  return moved;
}

/**
 * Dead stages → `qualified`, once `reapproach_after` has passed.
 *
 * The suppression check is the load-bearing part. `reapproach_after` is a timer; the
 * suppression list is a decision, and an opt-out does not expire because a date arrived.
 * Re-qualifying someone who asked never to be contacted again is the single worst thing
 * this sweep could do, so suppressed leads are reported rather than silently dropped.
 */
async function sweepReapproach(): Promise<{ moved: string[]; skipped: string[] }> {
  const workspaceId = currentWorkspaceId();

  const due = await query<{ place_id: string }>(
    `SELECT place_id FROM businesses
      WHERE workspace_id = $1
        AND stage = ANY($2::text[])
        AND reapproach_after IS NOT NULL
        AND reapproach_after <= now()`,
    [workspaceId, REAPPROACHABLE as unknown as string[]],
  );
  if (due.length === 0) return { moved: [], skipped: [] };

  const ids = due.map((r) => r.place_id);
  const allowed = new Set(await filterSuppressedPlaceIds(ids));

  const moved: string[] = [];
  for (const placeId of ids) {
    if (!allowed.has(placeId)) continue;
    await transitionStage(placeId, 'qualified', {
      actor: 'lifecycle',
      reason: 'cooling-off period elapsed — re-approach with a fresh audit',
    });
    // Cleared so the next dead end sets its own date rather than inheriting this one.
    await query(
      `UPDATE businesses SET reapproach_after = NULL
        WHERE workspace_id = $1 AND place_id = $2`,
      [workspaceId, placeId],
    );
    moved.push(placeId);
  }

  return { moved, skipped: ids.filter((id) => !allowed.has(id)) };
}

/**
 * `client` → `churn_risk` on a collapse in call volume.
 *
 * This is the one rule that reads Vapi data. It fires on the ratio between two equal
 * windows rather than an absolute number, because what counts as a normal month differs
 * by an order of magnitude between clients and there is no useful global threshold.
 */
async function sweepClientHealth(): Promise<{
  flagged: string[];
  skipped: Array<{ placeId: string; reason: string }>;
}> {
  const workspaceId = currentWorkspaceId();

  const collapsed = await query<{ place_id: string; recent: number; baseline: number }>(
    `SELECT b.place_id,
            count(*) FILTER (WHERE e.started_at >= now() - make_interval(days => $2))::int AS recent,
            count(*) FILTER (WHERE e.started_at <  now() - make_interval(days => $2)
                               AND e.started_at >= now() - make_interval(days => $2 * 2))::int AS baseline
       FROM businesses b
       JOIN client_call_events e
         ON e.workspace_id = b.workspace_id AND e.place_id = b.place_id
      WHERE b.workspace_id = $1
        AND b.stage = 'client'
        AND e.started_at >= now() - make_interval(days => $2 * 2)
      GROUP BY b.place_id
     HAVING count(*) FILTER (WHERE e.started_at <  now() - make_interval(days => $2)
                               AND e.started_at >= now() - make_interval(days => $2 * 2)) >= $3
        AND count(*) FILTER (WHERE e.started_at >= now() - make_interval(days => $2))
            < count(*) FILTER (WHERE e.started_at <  now() - make_interval(days => $2)
                                 AND e.started_at >= now() - make_interval(days => $2 * 2)) * $4::numeric`,
    [workspaceId, HEALTH.windowDays, HEALTH.minBaselineCalls, HEALTH.collapseRatio],
  );

  const flagged: string[] = [];
  const skipped: Array<{ placeId: string; reason: string }> = [];
  for (const row of collapsed) {
    // One bad card must not take down the sweep — skip it with the reason, move on.
    try {
      await transitionStage(row.place_id, 'churn_risk', {
        actor: 'lifecycle',
        reason:
          `calls fell from ${row.baseline} to ${row.recent} across two ` +
          `${HEALTH.windowDays}-day windows`,
      });
      flagged.push(row.place_id);
    } catch (err) {
      skipped.push({ placeId: row.place_id, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return { flagged, skipped };
}

/**
 * `client` → `churn_risk` on what billing says: a cancellation request or a failed
 * payment (WP-15). These are the two churn signals a phone system can never see —
 * the operator records them on the account (setClientAccount), the sweep acts on them.
 * `exclude` is what the other churn rule already flagged this run, so one business is
 * never moved twice.
 */
async function sweepAccountHealth(
  exclude: Set<string> = new Set(),
): Promise<{
  flagged: string[];
  skipped: Array<{ placeId: string; reason: string }>;
}> {
  const workspaceId = currentWorkspaceId();

  const rows = await query<{ place_id: string; billing_status: string }>(
    `SELECT place_id, billing_status
       FROM businesses
      WHERE workspace_id = $1
        AND stage = 'client'
        AND billing_status IN ('cancelled', 'failed')`,
    [workspaceId],
  );

  const flagged: string[] = [];
  const skipped: Array<{ placeId: string; reason: string }> = [];
  for (const row of rows) {
    if (exclude.has(row.place_id)) continue;
    try {
      await transitionStage(row.place_id, 'churn_risk', {
        actor: 'lifecycle',
        reason:
          row.billing_status === 'cancelled'
            ? 'cancellation requested'
            : 'payment failed',
      });
      flagged.push(row.place_id);
    } catch (err) {
      skipped.push({ placeId: row.place_id, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return { flagged, skipped };
}
