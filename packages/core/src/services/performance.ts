/**
 * The Performance screen (BUILD_SPEC §8.4) and the Agent Activity feed (§8.3).
 *
 * Almost all of this reads the `outcomes` view, which is why that view carries columns
 * nothing populated for months: score, finding type, watch percentage and result sit on
 * one row per business, so every question here is one GROUP BY rather than a join
 * written slightly differently in four places.
 *
 * **Small numbers are reported, not hidden.** Every bucket returns its denominator, and
 * the screen says "3 of 4" rather than "75%", because at this volume a rate without its
 * count is an invitation to retune the scorer on four leads.
 */
import { query, withWorkspace, currentWorkspaceId } from '../db.js';
import { STAGES, type Stage } from '../schema.js';

/** Stage order for the funnel. Terminal and recovery stages are drop-offs, not steps. */
const FUNNEL: Stage[] = [
  'discovered', 'qualified', 'audited', 'outreached', 'engaged', 'booked', 'proposal', 'client',
];

export interface FunnelStep {
  stage: Stage;
  /** Businesses that ever reached this stage, not those sitting in it now. */
  reached: number;
  /** Still here right now. */
  current: number;
  /** Fraction of the previous step that got here. Null for the first step. */
  conversion: number | null;
}

export async function getFunnel(workspace: string): Promise<FunnelStep[]> {
  return withWorkspace(workspace, async () => {
    const ws = currentWorkspaceId();

    // "Ever reached" comes from stage_transitions, not the current stage: a business
    // sitting at `client` passed through outreached and engaged, and a funnel that
    // counted only current stages would show those steps as empty.
    const rows = await query<{ stage: Stage; reached: number; current: number }>(
      `SELECT s.stage,
              (SELECT count(DISTINCT t.place_id) FROM stage_transitions t
                WHERE t.workspace_id = $1 AND t.to_stage = s.stage)::int AS reached,
              (SELECT count(*) FROM businesses b
                WHERE b.workspace_id = $1 AND b.stage = s.stage)::int AS current
         FROM unnest($2::text[]) AS s(stage)`,
      [ws, FUNNEL as unknown as string[]],
    );

    const byStage = new Map(rows.map((r) => [r.stage, r]));
    let previous: number | null = null;

    return FUNNEL.map((stage) => {
      const row = byStage.get(stage);
      const reached = row?.reached ?? 0;
      const conversion = previous === null ? null : previous === 0 ? null : reached / previous;
      previous = reached;
      return { stage, reached, current: row?.current ?? 0, conversion };
    });
  });
}

export interface CalibrationBucket {
  /** Lower edge of a ten-point band. */
  bucket: number;
  leads: number;
  replied: number;
  booked: number;
  closed: number;
  replyRate: number | null;
  bookedRate: number | null;
}

/**
 * Score calibration — the chart that says whether the weights are worth anything.
 *
 * A rising line means a high score really does predict a reply. **A flat line means the
 * scorer is sorting on noise**, and no amount of tuning individual weights fixes that;
 * it means the signals themselves are wrong.
 */
export async function getScoreCalibration(workspace: string): Promise<CalibrationBucket[]> {
  return withWorkspace(workspace, async () =>
    query<CalibrationBucket>(
      `SELECT (floor(discovery_score / 10) * 10)::int AS bucket,
              count(*)::int                           AS leads,
              count(*) FILTER (WHERE replied)::int    AS replied,
              count(*) FILTER (WHERE booked)::int     AS booked,
              count(*) FILTER (WHERE closed)::int     AS closed,
              CASE WHEN count(*) = 0 THEN NULL
                   ELSE count(*) FILTER (WHERE replied)::numeric / count(*) END AS "replyRate",
              CASE WHEN count(*) = 0 THEN NULL
                   ELSE count(*) FILTER (WHERE booked)::numeric / count(*) END  AS "bookedRate"
         FROM outcomes
        WHERE workspace_id = $1 AND discovery_score IS NOT NULL
        GROUP BY 1 ORDER BY 1`,
      [currentWorkspaceId()],
    ),
  );
}

export interface SegmentPerformance {
  segment: string;
  leads: number;
  replied: number;
  booked: number;
  closed: number;
  mrr: number | null;
}

/** Win rate by finding type, and by vertical. Same shape, so the screen renders one table twice. */
export async function getSegmentPerformance(
  workspace: string,
  by: 'finding_type' | 'vertical',
): Promise<SegmentPerformance[]> {
  const column = by === 'vertical' ? 'vertical' : 'finding_type';
  return withWorkspace(workspace, async () =>
    query<SegmentPerformance>(
      `SELECT COALESCE(${column}, 'none') AS segment,
              count(*)::int                        AS leads,
              count(*) FILTER (WHERE replied)::int AS replied,
              count(*) FILTER (WHERE booked)::int  AS booked,
              count(*) FILTER (WHERE closed)::int  AS closed,
              SUM(mrr)                             AS mrr
         FROM outcomes
        WHERE workspace_id = $1
        GROUP BY 1 ORDER BY leads DESC`,
      [currentWorkspaceId()],
    ),
  );
}

export interface WatchBand {
  band: string;
  leads: number;
  replied: number;
  replyRate: number | null;
}

/**
 * Watch-through against reply rate.
 *
 * The cheapest high-signal number available: it is the only thing measured about a
 * prospect who never writes back, and if the two correlate then watch percentage becomes
 * a usable outcome signal long before there are enough replies to learn from.
 */
export async function getWatchVsReply(workspace: string): Promise<WatchBand[]> {
  return withWorkspace(workspace, async () =>
    query<WatchBand>(
      `SELECT CASE
                WHEN video_watched_pct IS NULL THEN 'no video'
                WHEN video_watched_pct = 0     THEN 'not opened'
                WHEN video_watched_pct < 25    THEN '1-24%'
                WHEN video_watched_pct < 50    THEN '25-49%'
                WHEN video_watched_pct < 75    THEN '50-74%'
                WHEN video_watched_pct < 100   THEN '75-99%'
                ELSE 'finished'
              END AS band,
              count(*)::int                        AS leads,
              count(*) FILTER (WHERE replied)::int AS replied,
              CASE WHEN count(*) = 0 THEN NULL
                   ELSE count(*) FILTER (WHERE replied)::numeric / count(*) END AS "replyRate"
         FROM outcomes
        WHERE workspace_id = $1
        GROUP BY 1
        ORDER BY min(COALESCE(video_watched_pct, -1))`,
      [currentWorkspaceId()],
    ),
  );
}

export interface ActivityRow {
  id: number;
  place_id: string | null;
  agent: string;
  action: string;
  service: string | null;
  status: 'ok' | 'error';
  cost_usd: number;
  duration_ms: number | null;
  error: string | null;
  payload: Record<string, unknown>;
  created_at: Date;
}

/** The run log. Newest first, errors included — the failures are the point. */
export async function getActivityFeed(
  workspace: string,
  opts: { agent?: string; limit?: number } = {},
): Promise<ActivityRow[]> {
  return withWorkspace(workspace, async () =>
    query<ActivityRow>(
      `SELECT id, place_id, agent, action, service, status, cost_usd, duration_ms,
              error, payload, created_at
         FROM activities
        WHERE workspace_id = $1 AND ($2::text IS NULL OR agent = $2)
        ORDER BY created_at DESC
        LIMIT $3`,
      [currentWorkspaceId(), opts.agent ?? null, Math.min(opts.limit ?? 100, 500)],
    ),
  );
}

export function funnelStages(): Stage[] {
  return [...FUNNEL];
}

export function allStages(): Stage[] {
  return [...STAGES];
}

export interface StageAverage {
  /** The stage being exited — "time in this stage", averaged across every business that left it. */
  stage: Stage;
  moves: number;
  avgDays: number;
}

/**
 * Average time in each stage, from the transitions table — the Planner's Cycle Review
 * input (WP-15). A stage's clock starts when a business enters it (the previous
 * transition) and stops when it leaves (the next transition); businesses still sitting
 * in a stage contribute nothing, which is the honest number: how long things that
 * DID move, took to move.
 */
export async function getStageAverages(workspace: string): Promise<StageAverage[]> {
  return withWorkspace(workspace, async () =>
    query<StageAverage>(
      `SELECT from_stage AS stage,
              count(*)::int AS moves,
              round(avg(extract(epoch from (created_at - entered_at)) / 86400), 1)::float AS "avgDays"
         FROM (
           SELECT place_id, from_stage, created_at,
                  lag(created_at) OVER (PARTITION BY place_id ORDER BY created_at) AS entered_at
             FROM stage_transitions
            WHERE workspace_id = $1
         ) t
        WHERE entered_at IS NOT NULL
        GROUP BY from_stage
        ORDER BY "avgDays" DESC`,
      [currentWorkspaceId()],
    ),
  );
}
