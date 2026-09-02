/**
 * Discovery agent — find local businesses worth pursuing and rank them.
 *
 * Order of operations is the whole cost story: search on the cheap field mask, dedupe
 * against what we already have, drop anything suppressed, and only *then* spend a
 * Details call on each survivor. Reversing any two of those steps turns a weekly run
 * into a bill.
 *
 * The agent reads state, does its job, writes state. It never calls another agent.
 */
import { query, queryOne, currentWorkspaceId } from '../db.js';
import { tracked, assertBudget } from '../activities.js';
import { filterSuppressedPlaceIds } from '../suppression.js';
import { transitionStage, logInitialStage } from '../lifecycle.js';
import { getVertical } from '../verticals.js';
import { config } from '../config.js';
import {
  searchPlaces, getPlaceDetails, makeDetailsLimiter, placeToBusinessFields,
  SEARCH_COST_USD, DETAILS_COST_USD, COSTS_ARE_ESTIMATES, type PlaceResult,
} from '../integrations/places.js';
import { checkWebsite } from '../lib/website-check.js';
import { summariseHours } from '../lib/hours.js';
import { createApproval } from '../approvals.js';
import { scoreLead, assertWeightsSumToOne } from '../lib/scoring.js';
import { leadsFor } from '../lib/leads.js';
import type { Stage } from '../schema.js';

/** the-target-market metro. The geo is locked; the vertical is the per-run input. */
const DEFAULT_CITY = 'the-target-market, CO';
const DEFAULT_RADIUS_M = 15_000;
const DEFAULT_TARGET = 15;

/** Cap on Details calls per run, set below the free monthly allowance. */
const DETAILS_PER_RUN = Number(process.env.PLACES_DETAILS_PER_RUN ?? 25);

/**
 * A business already scored this recently doesn't need another Details call. Anything
 * unscored does, which is what makes a fixture-seeded database directly usable.
 */
const RESCORE_AFTER_DAYS = 30;

export interface DiscoveryInput {
  vertical: string;
  city?: string;
  radiusMeters?: number;
  /** Cap on the category search. Default 20 — production parity; tests may pass more. */
  maxResults?: number;
  targetCount?: number;
  /**
   * Resolve the hand-researched names in data/leads.json instead of searching the
   * category. One search call per name rather than one for the whole run — more
   * expensive, but it pursues exactly the businesses you picked.
   */
  fromLeads?: boolean;
}

export interface ScoredLead {
  placeId: string;
  name: string;
  score: number;
  breakdown: Record<string, number>;
  notes: string[];
  stage: Stage;
}

export interface DiscoveryResult {
  vertical: string;
  found: number;
  skippedExisting: number;
  skippedSuppressed: number;
  detailsCalls: number;
  detailsLimitHit: boolean;
  leads: ScoredLead[];
  qualified: string[];
  rejected: string[];
  /** Scored between the floor and the threshold — each has a queue item awaiting a look. */
  borderline: string[];
  costUsd: number;
  costIsEstimated: boolean;
  warnings: string[];
}

export async function runDiscovery(input: DiscoveryInput): Promise<DiscoveryResult> {
  const vertical = await getVertical(input.vertical);
  assertWeightsSumToOne(vertical.scoring_weights, vertical.slug);

  await assertBudget('places');

  return tracked(
    { agent: 'discovery', action: 'run', service: 'places', payload: { vertical: input.vertical } },
    async (ctx) => {
      const targetCount = input.targetCount ?? DEFAULT_TARGET;
      let searchCalls = 0;
      const city = input.city ?? DEFAULT_CITY;
      const warnings: string[] = [];

      let candidates: PlaceResult[];

      if (input.fromLeads) {
        const leads = leadsFor(vertical.slug, input.city);
        if (leads.length === 0) {
          warnings.push(
            `No leads in data/leads.json for vertical "${vertical.slug}"` +
              (input.city ? ` in ${input.city}` : '') + '. Run `npm run import-leads`.',
          );
        }
        if (config.fixtureMode && leads.length > 0) {
          warnings.push(
            'FIXTURE_MODE ignores the search query, so --from-leads cannot resolve real ' +
              'names offline. These results are fixtures, not your leads.',
          );
        }

        // One lookup per name. Deduped by place_id because two lead entries can resolve
        // to the same business — a multi-trade contractor listed under both trades.
        const found = new Map<string, PlaceResult>();
        for (const lead of leads) {
          const matches = await searchPlaces({
            vertical: vertical.slug,
            textQuery: `${lead.name} ${lead.city}`,
            maxResults: 1,
          });
          searchCalls++;
          if (!config.fixtureMode) ctx.cost(SEARCH_COST_USD);

          const top = matches[0];
          if (!top) {
            warnings.push(`Places found nothing for "${lead.name}" — check the spelling.`);
            continue;
          }
          found.set(top.id, top);
        }
        candidates = [...found.values()];
        ctx.note('leads_requested', leads.length);
        ctx.note('leads_resolved', candidates.length);
      } else {
        candidates = await searchPlaces({
          vertical: vertical.slug,
          textQuery: `${vertical.display_name} in ${city}`,
          radiusMeters: input.radiusMeters ?? DEFAULT_RADIUS_M,
          maxResults: input.maxResults ?? 20,
        });
        searchCalls++;
        if (!config.fixtureMode) ctx.cost(SEARCH_COST_USD);
      }

      // --- filter before spending -------------------------------------------------
      const allIds = candidates.map((p) => p.id);
      const notSuppressed = new Set(await filterSuppressedPlaceIds(allIds));
      const skippedSuppressed = allIds.length - notSuppressed.size;

      const recentlyScored = await recentlyScoredIds(allIds);
      const worthFetching = candidates.filter(
        (p) => notSuppressed.has(p.id) && !recentlyScored.has(p.id),
      );
      const skippedExisting = recentlyScored.size;

      // --- now spend --------------------------------------------------------------
      // The per-run cap guards paid Details calls; fixture-mode details are free, so
      // a $0 run processes its whole candidate set instead of leaving a false partial.
      const limiter = makeDetailsLimiter(config.fixtureMode ? Infinity : DETAILS_PER_RUN);
      const leads: ScoredLead[] = [];
      let detailsLimitHit = false;

      for (const candidate of worthFetching) {
        if (limiter.remaining() === 0) {
          detailsLimitHit = true;
          warnings.push(
            `Details limit of ${DETAILS_PER_RUN} reached — ${worthFetching.length - leads.length} candidate(s) left unscored this run.`,
          );
          break;
        }

        const place = await limiter.spend(() => getPlaceDetails(candidate.id));
        if (!config.fixtureMode) ctx.cost(DETAILS_COST_USD);

        leads.push(await scoreAndStore(place, vertical.slug, vertical.scoring_weights));
      }

      // --- rank, then move stages -------------------------------------------------
      leads.sort((a, b) => b.score - a.score);

      const qualified: string[] = [];
      const rejected: string[] = [];
      const borderline: string[] = [];

      for (const lead of leads) {
        if (lead.stage !== 'discovered') continue; // already further along; leave it alone

        if (lead.score >= vertical.qualify_threshold && qualified.length < targetCount) {
          await transitionStage(lead.placeId, 'qualified', {
            actor: 'discovery',
            reason: `score ${lead.score} ≥ ${vertical.qualify_threshold}`,
          });
          qualified.push(lead.placeId);
        } else if (lead.score < vertical.reject_floor) {
          await transitionStage(lead.placeId, 'rejected', {
            actor: 'discovery',
            reason: `score ${lead.score} < floor ${vertical.reject_floor}`,
          });
          rejected.push(lead.placeId);
        } else if (await queueBorderline(lead, vertical.qualify_threshold, vertical.reject_floor)) {
          // Stays `discovered` — the score says neither yes nor no, and the scorer is
          // reading five sampled reviews. It gets a human glance instead of a verdict.
          borderline.push(lead.placeId);
        }
      }

      if (leads.length === 0) {
        // An empty batch is a legitimate result. Never pad it to hit a count.
        warnings.push('No new candidates scored this run.');
      }
      if (COSTS_ARE_ESTIMATES && !config.fixtureMode) {
        warnings.push(
          'Places per-call costs are unverified defaults — set PLACES_COST_SEARCH_USD and ' +
            'PLACES_COST_DETAILS_USD from the billing console before trusting the budget guard.',
        );
      }

      ctx.note('qualified', qualified.length);
      ctx.note('rejected', rejected.length);
      ctx.note('borderline', borderline.length);
      ctx.note('details_calls', limiter.used());

      return {
        vertical: vertical.slug,
        found: candidates.length,
        skippedExisting,
        skippedSuppressed,
        detailsCalls: limiter.used(),
        detailsLimitHit,
        leads,
        qualified,
        rejected,
        borderline,
        costUsd: config.fixtureMode
          ? 0
          : searchCalls * SEARCH_COST_USD + limiter.used() * DETAILS_COST_USD,
        costIsEstimated: COSTS_ARE_ESTIMATES,
        warnings,
      };
    },
  );
}

/** Place ids we already have a fresh score for — no reason to pay for them again. */
async function recentlyScoredIds(placeIds: string[]): Promise<Set<string>> {
  if (placeIds.length === 0) return new Set();
  const rows = await query<{ place_id: string }>(
    `SELECT place_id FROM businesses
      WHERE workspace_id = $1
        AND place_id = ANY($2::text[])
        AND discovery_score IS NOT NULL
        AND updated_at > now() - make_interval(days => $3)`,
    [currentWorkspaceId(), placeIds, RESCORE_AFTER_DAYS],
  );
  return new Set(rows.map((r) => r.place_id));
}

async function scoreAndStore(
  place: PlaceResult,
  vertical: string,
  weights: Record<string, number>,
): Promise<ScoredLead> {
  const workspaceId = currentWorkspaceId();
  const fields = placeToBusinessFields(place);
  // A fixture declares its own website state; anything real gets fetched.
  const website = place._websiteCheck
    ? { present: fields.website !== null, stale: false, ...place._websiteCheck, detectedWidgets: [] }
    : await checkWebsite(fields.website);

  const { score, breakdown, notes } = scoreLead(
    {
      lastReviewAt: fields.lastReviewAt,
      reviewCount: fields.reviewCount,
      rating: fields.rating,
      sampledReviews: place.reviews ?? [],
      website,
    },
    weights,
  );

  // Keep what the check found, not just what it scored — the audit's gap checklist
  // reads this rather than fetching the site a second time.
  const breakdownWithEvidence = {
    ...breakdown,
    _website: {
      present: website.present,
      reachable: website.reachable,
      hasChat: website.hasChat,
      mobileFriendly: website.mobileFriendly,
      stale: website.stale,
      ageSignals: 'ageSignals' in website ? website.ageSignals : [],
      copyrightYear: 'copyrightYear' in website ? website.copyrightYear : null,
      detectedWidgets: website.detectedWidgets,
      hasBooking: 'hasBooking' in website ? website.hasBooking : false,
      bookingWidgets: 'bookingWidgets' in website ? website.bookingWidgets : [],
      checkedAt: new Date().toISOString(),
    },
    // Published opening hours. Not scored — kept because the audit must not claim an
    // after-hours gap at a business whose listing says Open 24 hours.
    _hours: summariseHours(place.regularOpeningHours?.weekdayDescriptions),
    _notes: notes,
  };

  const rows = await query<{ inserted: boolean; stage: Stage }>(
    `INSERT INTO businesses
       (workspace_id, place_id, name, vertical, city, phone, website, address,
        rating, review_count, last_review_at, discovery_score, score_breakdown)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (workspace_id, place_id) DO UPDATE SET
       name            = EXCLUDED.name,
       city            = EXCLUDED.city,
       phone           = EXCLUDED.phone,
       website         = EXCLUDED.website,
       address         = EXCLUDED.address,
       rating          = EXCLUDED.rating,
       review_count    = EXCLUDED.review_count,
       last_review_at  = EXCLUDED.last_review_at,
       discovery_score = EXCLUDED.discovery_score,
       score_breakdown = EXCLUDED.score_breakdown,
       updated_at      = now()
     RETURNING (xmax = 0) AS inserted, stage`,
    [
      workspaceId, fields.placeId, fields.name, vertical, fields.city, fields.phone,
      fields.website, fields.address, fields.rating, fields.reviewCount, fields.lastReviewAt,
      score, JSON.stringify(breakdownWithEvidence),
    ],
  );

  const row = rows[0]!;
  if (row.inserted) await logInitialStage(fields.placeId, 'discovery');

  return { placeId: fields.placeId, name: fields.name, score, breakdown, notes, stage: row.stage };
}

/**
 * Put a borderline lead in front of a human.
 *
 * Before this existed these leads stayed at `discovered` behind a comment saying they
 * were worth a glance, and nothing ever asked for one — so they accumulated silently and
 * the run reported nothing about them. The Discovery spec asks for this explicitly, and
 * it matters most early on while the weights are still being calibrated: the score is
 * built from at most five sampled reviews, and the band between the floor and the
 * threshold is exactly where that sample is least conclusive.
 *
 * Returns false when one is already waiting, so a weekly re-run does not stack duplicates.
 */
async function queueBorderline(
  lead: ScoredLead,
  qualifyThreshold: number,
  rejectFloor: number,
): Promise<boolean> {
  const workspaceId = currentWorkspaceId();

  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM approvals
      WHERE workspace_id = $1 AND place_id = $2
        AND kind = 'borderline_lead' AND status = 'pending'`,
    [workspaceId, lead.placeId],
  );
  if (existing) return false;

  await createApproval({
    kind: 'borderline_lead',
    placeId: lead.placeId,
    payload: {
      name: lead.name,
      score: lead.score,
      qualifyThreshold,
      rejectFloor,
      question: `Scored ${lead.score}, between the floor of ${rejectFloor} and the ` +
        `qualifying threshold of ${qualifyThreshold}. Worth auditing, or not?`,
    },
    evidence: { breakdown: lead.breakdown, notes: lead.notes },
  });
  return true;
}
