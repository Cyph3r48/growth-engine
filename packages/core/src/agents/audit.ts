/**
 * Audit agent — turn a qualified lead into a reviewable case.
 *
 * Two refusals are the point of this agent, not gaps in it:
 *
 *   1. No revenue range until the vertical's benchmarks are researched and sourced.
 *      An unsubstantiated dollar claim about someone's business is both dishonest and
 *      a deceptive-advertising exposure.
 *   2. `insufficient_evidence` when the review sample supports no finding. A weak audit
 *      is worse than none — the whole premise is "I looked at your specific business".
 *
 * Neither has a bypass flag, and adding one is the change that breaks the product.
 *
 * The agent does not move the business to `audited`. Per BUILD_SPEC §3.2 that transition
 * means "audit and video complete **and approved**", so it happens when a human approves,
 * not when the draft is written.
 */
import { query, queryOne, currentWorkspaceId } from '../db.js';
import { tracked, assertBudget } from '../activities.js';
import { assertNotSuppressed } from '../suppression.js';
import { getVertical, BenchmarksUnverifiedError } from '../verticals.js';
import { createApproval } from '../approvals.js';
import { detectFinding, containsQuotedReview, type ReviewSample } from '../lib/findings.js';
import { summariseHours, afterHoursClaimBlocked, UNKNOWN_HOURS, type HoursSummary } from '../lib/hours.js';
import { estimateRevenueRange } from '../lib/revenue.js';
import { generateScript } from '../integrations/anthropic.js';
import { getPlaceDetails } from '../integrations/places.js';
import type { Business } from '../schema.js';

export interface AuditResult {
  placeId: string;
  status: 'ready' | 'insufficient_evidence' | 'skipped';
  auditId: string | null;
  approvalId: string | null;
  findingType: string | null;
  reason: string | null;
  costUsd: number;
  warnings: string[];
}

export async function buildAudit(placeId: string): Promise<AuditResult> {
  const workspaceId = currentWorkspaceId();

  const business = await queryOne<Business>(
    `SELECT * FROM businesses WHERE workspace_id = $1 AND place_id = $2`,
    [workspaceId, placeId],
  );
  if (!business) throw new Error(`No such business: ${placeId}`);

  // Enrichment is contact-adjacent; a suppressed business shouldn't be researched either.
  await assertNotSuppressed(placeId);

  if (business.stage !== 'qualified') {
    throw new Error(
      `${placeId} is at stage "${business.stage}". Audits are built from "qualified" — ` +
        `run discovery first, or move it on the board.`,
    );
  }

  // One draft per business, ever. `audit --all` re-runs against everything still at
  // `qualified`, and without this check it stacked a new pending approval on every run —
  // the operator then approving a stale duplicate hit "Illegal stage transition:
  // audited → audited". Rejecting the pending draft is the way to ask for a rebuild.
  const pending = await queryOne<{ id: string; created_at: Date }>(
    `SELECT id, created_at FROM approvals
      WHERE workspace_id = $1 AND place_id = $2
        AND kind = 'audit' AND status = 'pending'`,
    [workspaceId, placeId],
  );
  if (pending) {
    // A skip is still an agent action (guardrail 8). The reason is also the only place
    // the operator learns a draft has gone stale — carry its age, so a month-old frozen
    // draft announces itself at every re-run instead of sitting invisibly in the queue.
    return tracked(
      { agent: 'audit', action: 'build', placeId },
      async (ctx): Promise<AuditResult> => {
        const days = Math.floor((Date.now() - pending.created_at.getTime()) / 86_400_000);
        const wait = days < 1 ? 'less than a day' : `${days} day${days === 1 ? '' : 's'}`;
        ctx.note('status', 'skipped');
        ctx.note('pending_approval_id', pending.id);
        return {
          placeId,
          status: 'skipped' as const,
          auditId: null,
          approvalId: pending.id,
          findingType: null,
          reason: `an audit draft is already waiting in the queue (${wait}) — reject it to rebuild`,
          costUsd: 0,
          warnings: [],
        };
      },
    );
  }

  const vertical = await getVertical(business.vertical);

  // Fail before spending anything if this vertical can't produce a lawful claim.
  // The refusal has to come first, not after a token has been burned.
  const revenue = estimateRevenueRange(vertical);

  await assertBudget('anthropic');

  return tracked(
    { agent: 'audit', action: 'build', service: 'anthropic', placeId },
    async (ctx): Promise<AuditResult> => {
      const warnings: string[] = [];

      const place = await getPlaceDetails(placeId);
      const reviews: ReviewSample[] = place.reviews ?? [];

      const finding = detectFinding(reviews);
      if (!finding.findingType || !finding.summary) {
        const auditId = await insertInsufficient(workspaceId, business, finding.insufficientReason);
        ctx.note('status', 'insufficient_evidence');
        return {
          placeId,
          status: 'insufficient_evidence',
          auditId,
          approvalId: null,
          findingType: null,
          reason: finding.insufficientReason,
          costUsd: 0,
          warnings,
        };
      }

      // Published hours, from discovery if it stored them, otherwise from this Details
      // call. Either way the audit must not contradict them.
      const hours: HoursSummary =
        (business.score_breakdown as Record<string, any>)?._hours ??
        summariseHours(place.regularOpeningHours?.weekdayDescriptions) ??
        UNKNOWN_HOURS;

      const blocked = afterHoursClaimBlocked(hours);
      let findingType = finding.findingType;

      if (blocked && findingType === 'after_hours_gap') {
        // The complaints are real; the after-hours framing is not supportable. Fall back
        // to what the reviews actually said rather than dropping the audit — and say so
        // in the queue, because a human should know the angle was overridden.
        findingType = finding.baseType ?? 'missed_calls';
        warnings.push(`Refused the after-hours angle: ${blocked}. Using the plain finding instead.`);
        ctx.note('after_hours_blocked', blocked);
      }

      const gapText = gapTextFor(business, vertical.gap_types, hours);

      const script = await generateScript({
        businessName: business.name,
        verticalName: vertical.display_name,
        reviewCount: business.review_count,
        rating: business.rating,
        findingType,
        findingSummary: finding.summary,
        gapText,
        revenueStatement: revenue.statement,
        ownerName: business.owner_name_confidence === 'verified' ? business.owner_name : null,
        toneNotes: vertical.tone_notes,
      });
      ctx.cost(script.costUsd, script.tokens);

      if (script.generator === 'offline-template') {
        warnings.push(
          script.fallbackReason
            ? `The LLM was unavailable, so this came from the offline template — edit it before approving. The API said: ${script.fallbackReason}`
            : 'No LLM key is set — script came from the offline template. It is a draft to edit in the queue, not finished copy.',
        );
        ctx.note('script_fallback', script.fallbackReason ?? 'no_api_key');
      }

      // The rule that would embarrass us in front of a prospect, checked rather than trusted.
      if (containsQuotedReview(script.findingText, reviews)) {
        throw new Error(
          `Generated findingText quotes a review verbatim for ${placeId}. Refusing to write it.`,
        );
      }

      const props = {
        businessName: business.name,
        vertical: vertical.display_name,
        reviewCount: business.review_count ?? 0,
        rating: business.rating ?? 0,
        findingText: script.findingText,
        gapText: script.gapText,
        revenueLow: revenue.low,
        revenueHigh: revenue.high,
        ctaText: script.ctaText,
        ownerName: business.owner_name_confidence === 'verified' ? business.owner_name : null,
      };

      const evidence = {
        generator: script.generator,
        finding_type: findingType,
        after_hours: finding.afterHours && !blocked,
        hours,
        after_hours_blocked: blocked,
        // Raw review text is internal review material. It never reaches a script or an email.
        matched_reviews: finding.matches,
        revenue_method: revenue.method,
        website: (business.score_breakdown as Record<string, unknown>)._website ?? null,
        discovery_score: business.discovery_score,
      };

      const auditRows = await query<{ id: string }>(
        `INSERT INTO audits
           (workspace_id, place_id, vertical, status, finding_type, finding_text,
            gap_types, gap_text, revenue_low, revenue_high, revenue_method, script,
            evidence, cost_usd)
         VALUES ($1,$2,$3,'ready',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         RETURNING id`,
        [
          workspaceId, placeId, vertical.slug, findingType, script.findingText,
          vertical.gap_types, script.gapText, revenue.low, revenue.high,
          JSON.stringify(revenue.method),
          JSON.stringify({ scenes: script.scenes, props }),
          JSON.stringify(evidence), script.costUsd,
        ],
      );
      const auditId = auditRows[0]!.id;

      const approvalId = await createApproval({
        kind: 'audit',
        placeId,
        payload: { auditId, scenes: script.scenes, props, warnings },
        evidence,
      });

      ctx.note('status', 'ready');
      ctx.note('finding_type', findingType);

      return {
        placeId,
        status: 'ready',
        auditId,
        approvalId,
        findingType,
        reason: null,
        costUsd: script.costUsd,
        warnings,
      };
    },
  );
}

async function insertInsufficient(
  workspaceId: string,
  business: Business,
  reason: string | null,
): Promise<string> {
  const rows = await query<{ id: string }>(
    `INSERT INTO audits (workspace_id, place_id, vertical, status, evidence)
     VALUES ($1,$2,$3,'insufficient_evidence',$4)
     RETURNING id`,
    [
      workspaceId, business.place_id, business.vertical,
      JSON.stringify({ reason, checked_at: new Date().toISOString() }),
    ],
  );
  return rows[0]!.id;
}

/**
 * The gap sentence, from what the website check already found during discovery. Reusing
 * the stored result rather than re-fetching keeps discovery and the audit in agreement —
 * if the audit told a prospect something discovery disagreed with, the audit is wrong.
 *
 * Published hours are checked before any sentence that mentions being closed. The whole
 * audit rests on having looked at *their* business; one sentence contradicting their own
 * Google listing costs more than the audit can earn.
 */
function gapTextFor(business: Business, gapTypes: string[], hours: HoursSummary): string {
  const website = (business.score_breakdown as Record<string, any>)?._website;
  const afterHoursBlocked = afterHoursClaimBlocked(hours) !== null;

  if (website && website.present === false) {
    return "there's no website capturing the people who look you up before they call";
  }

  // They already take appointments online — pitching them online booking names a gap
  // they can see they don't have.
  if (website?.hasBooking === false && gapTypes.includes('online_booking') && !afterHoursBlocked) {
    return "there's no way to book online, and no after-hours call handling behind it";
  }

  if (afterHoursBlocked) {
    // Their listing says they cover the hours. The gap that remains is capture, not
    // opening time: a phone that rings out while someone is already on the line.
    return website?.hasChat === false
      ? "there's nothing on the site to catch someone when the line is already busy"
      : "there's nothing catching the callers who don't get through first time";
  }

  if (website && website.hasChat === false) {
    return "there's no after-hours call handling in place, and nothing on the site to catch someone outside business hours";
  }
  if (gapTypes.includes('after_hours_calls')) {
    return "there's no after-hours call handling in place";
  }
  return "there's nothing catching the calls that come in outside business hours";
}

export { BenchmarksUnverifiedError };
