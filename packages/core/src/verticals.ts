import { query, queryOne, currentWorkspaceId } from './db.js';
import type { Vertical } from './schema.js';

/**
 * Resolve a vertical for the current workspace: a workspace-scoped row wins over the
 * global default of the same slug.
 *
 * Everything vertical-specific — ticket size, call volume, close rate, scoring weights,
 * thresholds, tone — comes from here. If adding a vertical ever needs a code change,
 * this table is wrong; fix the table.
 *
 * **Benchmarks are inherited at read time, not copied at write time.** An override row
 * is created by `tune-vertical` to change scoring weights, and it snapshots whatever the
 * global benchmarks were that day. Left to shadow, that snapshot goes stale the moment
 * the global numbers are researched: the-second-market tuned its weights while hvac was
 * unverified and would otherwise have kept refusing to state a range forever, with
 * nothing anywhere saying why. A market that researches its own numbers still keeps
 * them — having its own `monthly_calls` is what marks it as having done so.
 */
export async function getVertical(slug: string): Promise<Vertical> {
  const workspaceId = currentWorkspaceId();
  const rows = await query<Vertical>(
    `SELECT * FROM verticals
      WHERE slug = $2 AND (workspace_id = $1 OR workspace_id IS NULL)
      ORDER BY workspace_id NULLS LAST`,
    [workspaceId, slug],
  );

  const override = rows.find((r) => r.workspace_id !== null);
  const global = rows.find((r) => r.workspace_id === null);
  const row = override ?? global;
  if (!row) throw new Error(`No vertical configured for "${slug}". Add a row, not a code path.`);

  if (override && global && override.monthly_calls === null) {
    return {
      ...override,
      avg_ticket_usd: global.avg_ticket_usd,
      monthly_calls: global.monthly_calls,
      missed_call_rate: global.missed_call_rate,
      close_rate: global.close_rate,
      revenue_method: global.revenue_method,
      benchmarks_verified: global.benchmarks_verified,
    };
  }

  return row;
}

export class BenchmarksUnverifiedError extends Error {
  constructor(readonly vertical: string) {
    super(
      `Vertical "${vertical}" has benchmarks_verified = false. ` +
        `No revenue range may be produced until its numbers are researched, sourced in ` +
        `revenue_method, and the flag is flipped by hand.`,
    );
    this.name = 'BenchmarksUnverifiedError';
  }
}

/**
 * Call before emitting any dollar figure about a business. This is the honesty rule and
 * the deceptive-advertising exposure in one check — a range with no substantiation
 * behind it is exactly the claim we refuse to make.
 */
export function assertBenchmarksVerified(vertical: Vertical): void {
  if (!vertical.benchmarks_verified) throw new BenchmarksUnverifiedError(vertical.slug);
}

export interface VerticalOverride {
  slug: string;
  scoringWeights?: Record<string, number>;
  qualifyThreshold?: number;
  rejectFloor?: number;
  toneNotes?: string;
  gapTypes?: string[];
}

/**
 * Write a workspace-scoped override of a vertical, inheriting everything not supplied
 * from the global default.
 *
 * This is how a market gets its own tuning. The scoring weights that work in a city
 * where half the businesses have no website are wrong in one where all of them do, and
 * the fix is a row, not a code change — that constraint is the whole reason
 * `scoring_weights` lives in the database.
 *
 * Benchmarks are deliberately *not* settable here. A revenue range needs researched,
 * sourced numbers, and that path stays `npm run verify-vertical`.
 */
export async function upsertVerticalOverride(
  workspaceId: string,
  input: VerticalOverride,
): Promise<Vertical> {
  const base = await getVertical(input.slug);

  const rows = await query<Vertical>(
    `INSERT INTO verticals
       (workspace_id, slug, display_name, avg_ticket_usd, monthly_calls, missed_call_rate,
        close_rate, revenue_method, benchmarks_verified, scoring_weights, qualify_threshold,
        reject_floor, gap_types, tone_notes, active_offer)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     ON CONFLICT (workspace_id, slug) WHERE workspace_id IS NOT NULL DO UPDATE SET
       scoring_weights   = EXCLUDED.scoring_weights,
       qualify_threshold = EXCLUDED.qualify_threshold,
       reject_floor      = EXCLUDED.reject_floor,
       gap_types         = EXCLUDED.gap_types,
       tone_notes        = EXCLUDED.tone_notes,
       updated_at        = now()
     RETURNING *`,
    [
      workspaceId,
      input.slug,
      base.display_name,
      // Benchmarks are inherited as-is. If the global default is unverified — and it
      // ships that way — the override stays unverified too, and audits keep refusing.
      base.avg_ticket_usd,
      base.monthly_calls,
      base.missed_call_rate,
      base.close_rate,
      JSON.stringify(base.revenue_method),
      base.benchmarks_verified,
      JSON.stringify(input.scoringWeights ?? base.scoring_weights),
      input.qualifyThreshold ?? base.qualify_threshold,
      input.rejectFloor ?? base.reject_floor,
      input.gapTypes ?? base.gap_types,
      input.toneNotes ?? base.tone_notes,
      base.active_offer,
    ],
  );
  return rows[0]!;
}
