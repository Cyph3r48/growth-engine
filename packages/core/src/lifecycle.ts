import { query, queryOne, withTx, currentWorkspaceId } from './db.js';
import { STAGES, type Stage } from './schema.js';

/**
 * The lifecycle state machine from docs/BUILD_SPEC.md §3.2.
 *
 * This lives in code rather than the verticals table on purpose: it is not
 * vertical-specific config, it's the shape of the pipeline itself. Changing it is a
 * reviewable diff, which is what you want for the rule that decides what "a lead" means.
 *
 * Deliberately strict — it contains exactly the transitions §3.2 names and nothing
 * inferred. If a legitimate move is missing (recovering from churn_risk, re-running an
 * upsell against an expanded client), add the entry and the §3.2 row together.
 */
const LEGAL: Record<Stage, readonly Stage[]> = {
  discovered:      ['qualified', 'rejected'],
  qualified:       ['audited'],
  // The four dead ends all re-enter at `qualified`, never where they left off: by the
  // time reapproach_after comes round the old audit is months stale and its findings
  // came from reviews that have since moved. Re-approach means a fresh audit or nothing.
  rejected:        ['qualified'],
  audited:         ['outreached'],
  outreached:      ['engaged', 'no_response'],
  engaged:         ['booked'],
  no_response:     ['qualified'],
  booked:          ['proposal'],
  proposal:        ['client'],
  client:          ['upsell_targeted'],
  upsell_targeted: ['expanded', 'client'],
  expanded:        ['upsell_targeted'],
  churn_risk:      ['churned', 'client'],
  churned:         ['qualified'],
  declined:        ['qualified'],
};

/** Reachable from any stage — a health rule or an explicit no can fire at any point. */
const FROM_ANY: readonly Stage[] = ['churn_risk', 'declined'];

/** Dead ends. Not deleted — deferred, with a date to come back on. */
const TERMINAL: readonly Stage[] = ['rejected', 'no_response', 'declined', 'churned'];

/** A "not right now" in September is a warm lead in February. */
const DEFAULT_REAPPROACH_DAYS = 120;

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: Stage,
    readonly to: Stage,
  ) {
    super(`Illegal stage transition: ${from} → ${to}`);
    this.name = 'InvalidTransitionError';
  }
}

export function isLegalTransition(from: Stage, to: Stage): boolean {
  if (from === to) return false;
  if (FROM_ANY.includes(to)) return true;
  return LEGAL[from].includes(to);
}

export function legalTargets(from: Stage): Stage[] {
  return [...LEGAL[from], ...FROM_ANY.filter((s) => s !== from)];
}

export function isStage(value: string): value is Stage {
  return (STAGES as readonly string[]).includes(value);
}

export interface TransitionOptions {
  /** Agent name, or 'human' when it came from the dashboard. */
  actor: string;
  reason?: string;
  /** Only meaningful for terminal stages. Defaults to 120 days out. */
  reapproachAfter?: Date;
}

/**
 * The only supported way to change `stage`. Validates the transition and writes
 * `stage_transitions` in the same transaction as the update, so an unlogged move is
 * not expressible.
 */
export async function transitionStage(
  placeId: string,
  to: Stage,
  opts: TransitionOptions,
): Promise<{ from: Stage; to: Stage }> {
  const workspaceId = currentWorkspaceId();

  return withTx(async () => {
    const current = await queryOne<{ stage: Stage }>(
      `SELECT stage FROM businesses
        WHERE workspace_id = $1 AND place_id = $2
        FOR UPDATE`,
      [workspaceId, placeId],
    );
    if (!current) throw new Error(`No such business: ${placeId}`);

    const from = current.stage;
    if (!isLegalTransition(from, to)) throw new InvalidTransitionError(from, to);

    const reapproach = TERMINAL.includes(to)
      ? (opts.reapproachAfter ?? addDays(new Date(), DEFAULT_REAPPROACH_DAYS))
      : null;

    await query(
      `UPDATE businesses
          SET stage = $3,
              stage_entered_at = now(),
              updated_at = now(),
              reapproach_after = COALESCE($4, reapproach_after)
        WHERE workspace_id = $1 AND place_id = $2`,
      [workspaceId, placeId, to, reapproach],
    );

    await query(
      `INSERT INTO stage_transitions (workspace_id, place_id, from_stage, to_stage, reason, actor)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [workspaceId, placeId, from, to, opts.reason ?? null, opts.actor],
    );

    return { from, to };
  });
}

/**
 * Write the opening `stage_transitions` row for a newly discovered business. The
 * businesses row defaults to `discovered`; this records how it got there.
 */
export async function logInitialStage(placeId: string, actor: string): Promise<void> {
  const workspaceId = currentWorkspaceId();
  await query(
    `INSERT INTO stage_transitions (workspace_id, place_id, from_stage, to_stage, actor)
     VALUES ($1,$2,NULL,'discovered',$3)`,
    [workspaceId, placeId, actor],
  );
}

function addDays(date: Date, days: number): Date {
  const out = new Date(date);
  out.setDate(out.getDate() + days);
  return out;
}
