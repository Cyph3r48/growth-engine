import { query, queryOne, withWorkspace, currentWorkspaceId } from '../db.js';
import { getVertical } from '../verticals.js';
import { legalTargets } from '../lifecycle.js';
import { filterSuppressedPlaceIds } from '../suppression.js';
import type { Business, Stage } from '../schema.js';

/** Which of these place ids are NOT suppressed — the audit `--all` loop filters
 *  its candidate list with this, so a suppressed business never reaches the
 *  agent (buildAudit would throw SuppressedError; this keeps the run quiet). */
export function allowedPlaceIds(workspace: string, placeIds: string[]): Promise<string[]> {
  return withWorkspace(workspace, () => filterSuppressedPlaceIds(placeIds));
}

/** Days in one stage before a lead is flagged as going cold on the board. */
const STALE_DAYS = 14;

export interface PipelineCard {
  place_id: string;
  name: string;
  vertical: string;
  stage: Stage;
  discovery_score: number | null;
  days_in_stage: number;
  last_contacted_at: Date | null;
  touch_count: number;
  stale: boolean;
}

/**
 * The board. Returned flat — grouping by stage is a presentation concern, and the
 * caller already has STAGES to lay out empty columns.
 */
export async function getPipeline(
  workspace: string,
  opts: { vertical?: string; stage?: Stage } = {},
): Promise<PipelineCard[]> {
  return withWorkspace(workspace, async () =>
    query<PipelineCard>(
      `SELECT place_id, name, vertical, stage, discovery_score,
              EXTRACT(DAY FROM now() - stage_entered_at)::int AS days_in_stage,
              last_contacted_at, touch_count,
              (now() - stage_entered_at > make_interval(days => $4)) AS stale
         FROM businesses
        WHERE workspace_id = $1
          AND ($2::text IS NULL OR vertical = $2)
          AND ($3::text IS NULL OR stage = $3)
        ORDER BY discovery_score DESC NULLS LAST, stage_entered_at ASC`,
      [currentWorkspaceId(), opts.vertical ?? null, opts.stage ?? null, STALE_DAYS],
    ),
  );
}

export interface BusinessDetail {
  business: Business;
  /** Everything a human needs to judge the record, newest first. */
  audits: Record<string, unknown>[];
  videos: Record<string, unknown>[];
  messages: Record<string, unknown>[];
  transitions: Record<string, unknown>[];
  activities: Record<string, unknown>[];
  /** Where this lead can legally go next — the board's drag targets. */
  next_stages: Stage[];
}

export async function getBusiness(
  workspace: string,
  placeId: string,
): Promise<BusinessDetail | undefined> {
  return withWorkspace(workspace, async () => {
    const ws = currentWorkspaceId();

    const business = await queryOne<Business>(
      `SELECT * FROM businesses WHERE workspace_id = $1 AND place_id = $2`,
      [ws, placeId],
    );
    if (!business) return undefined;

    const [audits, videos, messages, transitions, activities] = await Promise.all([
      relatedRows('audits', ws, placeId),
      relatedRows('videos', ws, placeId),
      relatedRows('messages', ws, placeId),
      relatedRows('stage_transitions', ws, placeId),
      relatedRows('activities', ws, placeId, 100),
    ]);

    return {
      business,
      audits,
      videos,
      messages,
      transitions,
      activities,
      next_stages: legalTargets(business.stage),
    };
  });
}

/** Table name is a literal from the call sites below, never caller input. */
function relatedRows(
  table: 'audits' | 'videos' | 'messages' | 'stage_transitions' | 'activities',
  workspaceId: string,
  placeId: string,
  limit = 50,
): Promise<Record<string, unknown>[]> {
  return query(
    `SELECT * FROM ${table}
      WHERE workspace_id = $1 AND place_id = $2
      ORDER BY created_at DESC
      LIMIT $3`,
    [workspaceId, placeId, limit],
  );
}

export interface ScoreExplanation {
  place_id: string;
  name: string;
  score: number | null;
  /** Each factor with the weight that produced it, so a human can disagree specifically. */
  factors: Array<{ factor: string; subscore: number; weight: number; contribution: number }>;
  qualify_threshold: number;
  reject_floor: number;
  note?: string;
}

/**
 * Why a lead scored what it scored. The point is calibration: if these answers don't
 * match your own read of the leads, the weights in the verticals row are wrong — and
 * that's a row to edit, not code to change.
 */
export async function explainScore(
  workspace: string,
  placeId: string,
): Promise<ScoreExplanation | undefined> {
  return withWorkspace(workspace, async () => {
    const b = await queryOne<Business>(
      `SELECT * FROM businesses WHERE workspace_id = $1 AND place_id = $2`,
      [currentWorkspaceId(), placeId],
    );
    if (!b) return undefined;

    const vertical = await getVertical(b.vertical);
    const breakdown = (b.score_breakdown ?? {}) as Record<string, number>;

    const factors = Object.entries(vertical.scoring_weights).map(([factor, weight]) => {
      const subscore = Number(breakdown[factor] ?? 0);
      return { factor, subscore, weight, contribution: Math.round(subscore * weight) };
    });

    return {
      place_id: b.place_id,
      name: b.name,
      score: b.discovery_score,
      factors,
      qualify_threshold: vertical.qualify_threshold,
      reject_floor: vertical.reject_floor,
      ...(Object.keys(breakdown).length === 0
        ? { note: 'No score breakdown stored — discovery has not scored this lead yet.' }
        : {}),
    };
  });
}
