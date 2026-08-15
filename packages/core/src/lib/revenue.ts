/**
 * The revenue range.
 *
 * This is the most dangerous output in the system. A specific dollar-loss claim made to
 * a business to induce a sale runs into deceptive-advertising rules when it's
 * unsubstantiated or misleadingly precise — and beyond the legal exposure, a number
 * presented as fact about someone's business, that they know is wrong, ends the
 * conversation.
 *
 * So: always a range, never a point. Always with the method named in the same sentence.
 * Always refused outright until the vertical's benchmarks are researched and sourced.
 */
import { assertBenchmarksVerified } from '../verticals.js';
import type { Vertical } from '../schema.js';

/**
 * How wide the range is around the modelled point. Wide enough to be honest about how
 * rough the inputs are — these are industry benchmarks, not measurements of this
 * business.
 */
const BAND = 0.35;

export interface RevenueRange {
  low: number;
  high: number;
  /** Stored on the audit row so a human can check the arithmetic in ten seconds. */
  method: {
    model: string;
    inputs: {
      monthly_calls: number;
      missed_call_rate: number;
      close_rate: number;
      avg_ticket_usd: number;
    };
    band: number;
    /** Where the benchmark numbers came from. Copied off the verticals row. */
    sources: unknown;
    computed_at: string;
  };
  /** The sentence the script must use. Method and range travel together, always. */
  statement: string;
}

/**
 * Throws `BenchmarksUnverifiedError` unless the vertical's numbers have been researched,
 * sourced, and the flag flipped by hand. That refusal is the feature — do not add a
 * fallback, a default, or an "approximate" mode.
 */
export function estimateRevenueRange(vertical: Vertical): RevenueRange {
  assertBenchmarksVerified(vertical);

  const { monthly_calls, missed_call_rate, close_rate, avg_ticket_usd } = vertical;

  // assertBenchmarksVerified plus the table's CHECK constraint guarantee these are set;
  // the guard is here so a future edit to either can't silently produce NaN.
  if (
    monthly_calls === null || missed_call_rate === null ||
    close_rate === null || avg_ticket_usd === null
  ) {
    throw new Error(
      `Vertical "${vertical.slug}" is marked verified but is missing benchmark inputs.`,
    );
  }

  const point = monthly_calls * missed_call_rate * close_rate * avg_ticket_usd;
  const low = roundToStep(point * (1 - BAND));
  const high = roundToStep(point * (1 + BAND));

  return {
    low,
    high,
    method: {
      model: 'monthly_calls × missed_call_rate × close_rate × avg_ticket_usd, ±35%',
      inputs: { monthly_calls, missed_call_rate, close_rate, avg_ticket_usd },
      band: BAND,
      sources: vertical.revenue_method,
      computed_at: new Date().toISOString(),
    },
    statement:
      `Based on typical ${spokenTrade(vertical.display_name)} call volume for a business ` +
      `your size, that gap is worth somewhere between $${low.toLocaleString()} and ` +
      `$${high.toLocaleString()} a month in missed business. That's an estimate, not a ` +
      `guarantee — but it's a real range worth knowing.`,
  };
}

/**
 * "HVAC / Plumbing" → "HVAC". This is spoken aloud, and a display name with a slash in
 * it doesn't survive being read — the first run produced "a hvac / plumbing business".
 * Taking the first segment and leaving its capitalisation alone keeps acronyms intact,
 * and the surrounding sentence is phrased to need no article, which sidesteps a/an.
 */
function spokenTrade(displayName: string): string {
  return displayName.split('/')[0]!.trim();
}

/**
 * Round to something that reads as an estimate. $1,247.33 claims a precision we do not
 * have; $1,250 reads as what it is.
 */
function roundToStep(value: number): number {
  const step = value >= 2000 ? 100 : 50;
  return Math.max(step, Math.round(value / step) * step);
}
