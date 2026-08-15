/**
 * Lead scoring. Pure functions — no database, no network — so the weights can be argued
 * with in a test instead of in production.
 *
 * The premise, from the discovery spec: review *count* is a bad filter on its own. A
 * business with 200 reviews and nothing in the last year is disengaged or winding down.
 * One with 20–45 recent, consistently positive reviews is active, cares about its
 * reputation, and is in a phase where growth infrastructure makes sense. The signal is
 * health and momentum, not size.
 *
 * Weights come from the `verticals` row. Adding a vertical must never mean editing this
 * file — only the shape of the factors lives here, never their relative importance.
 */

export interface WebsiteSignal {
  present: boolean;
  reachable: boolean;
  hasChat: boolean;
  mobileFriendly: boolean;
  /**
   * The site looks years out of date — see `website-check.ts` for the signals.
   * A dated site is an *opportunity*, not a disqualifier: the owner already believes
   * in having one, which is a much shorter conversation than convincing someone who
   * has never had a website at all.
   */
  stale: boolean;
}

export interface ScoreInput {
  lastReviewAt: Date | null;
  reviewCount: number | null;
  rating: number | null;
  /** The <=5 reviews Places actually returns. A sample, never the full history. */
  sampledReviews: Array<{ rating?: number }>;
  website: WebsiteSignal;
  now?: Date;
}

export interface ScoreResult {
  score: number;
  /** Keyed to match the verticals row's scoring_weights, so explainScore lines up. */
  breakdown: Record<string, number>;
  /** Human-readable reasons, surfaced on borderline leads for a quick eyeball. */
  notes: string[];
  /**
   * Set when the lead is disqualified outright rather than merely scored low. A veto
   * forces the score to 0 — see `disqualify()` for why a weighted penalty isn't enough.
   */
  veto: string | null;
}

const DAY = 86_400_000;

/**
 * Is anyone still reviewing this business? Places only returns the 5 most recent, so
 * this reads a sample, not the complete record — good enough as a proxy, and worth a
 * human glance on borderline leads while the weights are still being calibrated.
 */
export function recencyScore(lastReviewAt: Date | null, now = new Date()): number {
  if (!lastReviewAt) return 0;
  const days = (now.getTime() - lastReviewAt.getTime()) / DAY;
  if (days <= 90) return 100;
  if (days <= 180) return 60;
  if (days <= 365) return 25;
  return 0;
}

/**
 * Peaks in the 20–45 range and tapers both ways — a bias, not a cutoff. Too few and
 * there's no track record; too many and you're pitching someone with an established
 * marketing operation who already solved this.
 */
export function countFitScore(reviewCount: number | null): number {
  if (reviewCount === null || reviewCount < 0) return 0;
  if (reviewCount >= 20 && reviewCount <= 45) return 100;
  if (reviewCount < 20) return Math.round((reviewCount / 20) * 100);
  return clamp(Math.round(100 - (reviewCount - 45) * 0.5), 10, 100);
}

export function ratingQualityScore(rating: number | null): { score: number; note?: string } {
  if (rating === null) return { score: 0, note: 'no rating on file' };
  if (rating >= 4.3) return { score: 100 };
  if (rating >= 4.0) return { score: 70 };
  if (rating >= 3.5) return { score: 40 };
  return { score: 10 };
}

/**
 * Reasons to drop a lead outright rather than score it low.
 *
 * This has to be a veto, not a weighted penalty. Rating quality is 20% of the score, so
 * a business with a genuine service problem still lands in the 70s on the strength of
 * recent reviews and a good review count — which is exactly what happened the first
 * time this ran. A business whose customers are describing botched work does not need
 * an AI receptionist; pitching one is useless and faintly insulting, and no combination
 * of other factors makes it a good lead.
 */
export function disqualify(input: ScoreInput): string | null {
  const rated = input.sampledReviews.filter((r) => typeof r.rating === 'number');
  const negative = rated.filter((r) => (r.rating ?? 0) <= 2).length;

  if (rated.length >= 3 && negative >= Math.ceil(rated.length / 2)) {
    return `${negative} of ${rated.length} sampled reviews are 1–2 star — a service problem, not a missed-call problem`;
  }
  if (input.rating !== null && input.rating < 3.0) {
    return `rating of ${input.rating} is too low — fixing the phones won't fix this`;
  }
  return null;
}

/**
 * How much opportunity there is in their web presence.
 *
 * "Has a website" is close to useless on its own — in a competitive market everyone
 * does, and an early version of this ranked a whole city flat because of it. What
 * discriminates is whether the site still does any work. A site last touched in 2015
 * scores near the top: the owner already believes in having one, so the pitch is an
 * upgrade rather than a conversion, and that is a far shorter conversation.
 *
 * A current site with a chat widget stays at the bottom. They either solved this or
 * they are already someone else's client.
 */
export function websiteGapScore(site: WebsiteSignal): { score: number; note?: string } {
  if (!site.present) return { score: 100, note: 'no website on file' };
  if (!site.reachable) return { score: 90, note: 'website on file does not resolve' };

  if (site.hasChat) {
    return site.stale
      ? { score: 45, note: 'has a chat widget, but the site around it looks dated' }
      : { score: 10, note: 'already running a modern site with a chat widget' };
  }

  if (site.stale) {
    return {
      score: 85,
      note: site.mobileFriendly
        ? 'website looks years out of date'
        : 'website looks years out of date and does not work on a phone',
    };
  }

  if (!site.mobileFriendly) return { score: 70, note: 'website is not mobile-friendly' };
  return { score: 55, note: 'modern site, but nothing capturing after-hours enquiries' };
}

export function scoreLead(input: ScoreInput, weights: Record<string, number>): ScoreResult {
  const notes: string[] = [];

  const rating = ratingQualityScore(input.rating);
  if (rating.note) notes.push(rating.note);

  const website = websiteGapScore(input.website);
  if (website.note) notes.push(website.note);

  const breakdown: Record<string, number> = {
    recency: recencyScore(input.lastReviewAt, input.now),
    count_fit: countFitScore(input.reviewCount),
    rating_quality: rating.score,
    website_gap: website.score,
  };

  // An unknown factor in the weights means the config and this file disagree. Scoring
  // it as zero would silently drag every lead down, so say so instead.
  for (const factor of Object.keys(weights)) {
    if (!(factor in breakdown)) {
      notes.push(`scoring_weights names an unknown factor "${factor}" — it contributed nothing`);
    }
  }

  const veto = disqualify(input);
  if (veto) notes.push(veto);

  const weighted = clamp(
    Math.round(
      Object.entries(breakdown).reduce(
        (total, [factor, sub]) => total + sub * (weights[factor] ?? 0),
        0,
      ),
    ),
    0,
    100,
  );

  return { score: veto ? 0 : weighted, breakdown, notes, veto };
}

/** Weights that don't sum to 1 silently rescale every score. Catch it at load. */
export function assertWeightsSumToOne(weights: Record<string, number>, vertical: string): void {
  const sum = Object.values(weights).reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 1) > 0.001) {
    throw new Error(
      `scoring_weights for "${vertical}" sum to ${sum.toFixed(3)}, not 1. ` +
        `Fix the verticals row — every score is scaled by this.`,
    );
  }
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}
