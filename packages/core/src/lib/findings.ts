/**
 * Complaint-pattern detection over review text.
 *
 * This runs *before* Claude, always, for two reasons. It decides
 * `insufficient_evidence` without spending a token — most businesses won't have a usable
 * signal, and paying an LLM to tell you that is backwards. And it produces the evidence
 * trail: which review, on what date, matching which phrase. A human reviewing the audit
 * has to be able to check the finding in seconds, not re-research it.
 *
 * Claude's job is downstream and narrower: turn a detected pattern into a paraphrase
 * that reads well. It is never asked whether a finding exists.
 *
 * The output `summary` is a paraphrase. Review text lives in `evidence` for internal
 * review only and must never reach a script or an email.
 */

export const FINDING_TYPES = [
  'missed_calls',
  'no_callback',
  'slow_response',
  'after_hours_gap',
  'hard_to_reach',
] as const;
export type FindingType = (typeof FINDING_TYPES)[number];

/**
 * Phrases are deliberately unambiguous on their own. An earlier cut matched on
 * "answered" and flagged "answered at 11pm on a Sunday and had someone out by midnight"
 * — a five-star review praising exactly the thing we sell — as a complaint.
 */
const PATTERNS: Record<Exclude<FindingType, 'after_hours_gap'>, RegExp[]> = {
  missed_calls: [
    /no ?one answered/i,
    /nobody answered/i,
    /\bno answer\b/i,
    /straight to voicemail/i,
    /went to voicemail/i,
    /(could ?n'?t|could not) get through/i,
    /phone just rings/i,
    /it rings a while/i,
    /rings and rings/i,
  ],
  no_callback: [
    /never (called|call|rang) (me )?back/i,
    /(did ?n'?t|did not) call (me )?back/i,
    /never heard back/i,
    /\bno callback\b/i,
    /never returned my call/i,
    /(did ?n'?t|did not) hear back/i,
    /no response/i,
    /left (a |several |multiple )?(voice)?mail/i,
    // Added after a real-data test run: phrasings from actual the-target-market
    // review/BBB text the first set missed.
    /still waiting (for|on) .{0,20}(call ?back|follow ?up)/i,
    /never got back to me/i,
    /\bno (calls|messages|voicemails) (were |are )?ever (returned|answered)\b/i,
    /(nobody|no one) [^.]{0,30}return(s)? (my|the|our) calls?\b/i,
  ],
  slow_response: [
    /took (two|three|several|multiple) calls/i,
    /took (days|a week|over a week)/i,
    /waited (days|a week)/i,
    /days to hear back/i,
    /slow to respond/i,
    /have to chase/i,
    /had to chase/i,
    /chase them/i,
  ],
  hard_to_reach: [
    /hard to (reach|get hold of)/i,
    /impossible to reach/i,
    /(could ?n'?t|could not) reach (them|anyone)/i,
    /phone system is a maze/i,
  ],
};

/**
 * After-hours is a qualifier, not a finding on its own — plenty of reviews mention a
 * weekend without complaining. It upgrades a complaint that co-occurs with it, because
 * "called on a Saturday and got voicemail" is a much sharper story than "got voicemail".
 */
const AFTER_HOURS =
  /(after ?hours|on a (saturday|sunday|weekend)|late at night|at \d{1,2} ?(pm|am)|overnight|evening)/i;

export interface ReviewSample {
  rating?: number;
  publishTime?: string;
  text?: { text: string };
}

export interface MatchedReview {
  index: number;
  publishTime: string | null;
  rating: number | null;
  matchedPhrases: string[];
  /** Internal evidence only. Never rendered, never sent, never quoted. */
  text: string;
}

export interface FindingResult {
  findingType: FindingType | null;
  /**
   * The type before the after-hours framing was applied. The audit falls back to this
   * when the business's published hours contradict an after-hours claim — the
   * complaints are still real, only the framing was wrong.
   */
  baseType: FindingType | null;
  /** A paraphrase of the pattern. Safe to render. */
  summary: string | null;
  matches: MatchedReview[];
  afterHours: boolean;
  /** Set when there is no usable signal — the audit refuses rather than stretching. */
  insufficientReason: string | null;
}

/** A complaint from two years ago isn't a live signal about how they answer the phone. */
const MAX_EVIDENCE_AGE_DAYS = 365;

export function detectFinding(reviews: ReviewSample[], now = new Date()): FindingResult {
  const empty = (reason: string): FindingResult => ({
    findingType: null,
    baseType: null,
    summary: null,
    matches: [],
    afterHours: false,
    insufficientReason: reason,
  });

  if (reviews.length === 0) return empty('no reviews in the sample');

  const scores: Record<string, number> = {};
  const matches: MatchedReview[] = [];
  let afterHours = false;

  reviews.forEach((review, index) => {
    const text = review.text?.text ?? '';
    if (!text) return;

    const age = reviewAgeDays(review.publishTime, now);
    if (age !== null && age > MAX_EVIDENCE_AGE_DAYS) return;

    const matchedPhrases: string[] = [];
    for (const [type, patterns] of Object.entries(PATTERNS)) {
      for (const pattern of patterns) {
        const hit = pattern.exec(text);
        if (hit) {
          scores[type] = (scores[type] ?? 0) + 1;
          matchedPhrases.push(hit[0]);
        }
      }
    }

    if (matchedPhrases.length > 0) {
      const reviewIsAfterHours = AFTER_HOURS.test(text);
      if (reviewIsAfterHours) afterHours = true;
      matches.push({
        index,
        publishTime: review.publishTime ?? null,
        rating: review.rating ?? null,
        matchedPhrases,
        text,
      });
    }
  });

  if (matches.length === 0) {
    return empty(
      'no recent review describes a call-handling problem — a weak audit is worse than none',
    );
  }

  const [top] = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const baseType = (top?.[0] ?? 'missed_calls') as FindingType;
  const findingType: FindingType = afterHours ? 'after_hours_gap' : baseType;

  return {
    findingType,
    baseType,
    summary: paraphrase(findingType, matches.length),
    matches,
    afterHours,
    insufficientReason: null,
  };
}

/**
 * The fallback paraphrase. Deliberately hedged and countable — "a few recent reviews
 * mention" is a claim about the sample, which is all we actually have. Claude rewrites
 * this for tone when a key is configured; it never changes what is being claimed.
 */
export function paraphrase(findingType: FindingType, matchCount: number): string {
  const many = matchCount === 1 ? 'a recent review mentions' : 'a few recent reviews mention';

  switch (findingType) {
    case 'missed_calls':
      return `${many} calls going unanswered or straight to voicemail`;
    case 'no_callback':
      return `${many} leaving a message and not getting a call back`;
    case 'slow_response':
      return `${many} having to call more than once to get a response`;
    case 'after_hours_gap':
      return `${many} trouble reaching anyone outside normal business hours`;
    case 'hard_to_reach':
      return `${many} difficulty getting through on the phone`;
  }
}

function reviewAgeDays(publishTime: string | undefined, now: Date): number | null {
  if (!publishTime) return null;
  const at = new Date(publishTime);
  if (Number.isNaN(at.getTime())) return null;
  return (now.getTime() - at.getTime()) / 86_400_000;
}

/**
 * Guard for the one rule that would embarrass us in front of a prospect: the rendered
 * finding must be a summary, not a lifted sentence from someone's review.
 */
export function containsQuotedReview(summary: string, reviews: ReviewSample[]): boolean {
  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const haystack = normalize(summary);

  for (const review of reviews) {
    const text = normalize(review.text?.text ?? '');
    if (!text) continue;

    // Any run of six or more consecutive words in common is a quote, not a paraphrase.
    const words = text.split(' ');
    for (let i = 0; i + 6 <= words.length; i++) {
      if (haystack.includes(words.slice(i, i + 6).join(' '))) return true;
    }
  }
  return false;
}
