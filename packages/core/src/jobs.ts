/**
 * The job queue.
 *
 * Claiming is `SELECT ... FOR UPDATE SKIP LOCKED`: two workers hitting the queue in the
 * same millisecond take different rows instead of one blocking on the other, and a
 * worker that dies holding a row releases its lock when its connection drops. There is
 * no separate lock table and no advisory lock to leak.
 *
 * Workers are capability-limited. A render needs a box with Remotion installed and
 * ~2 GB of RAM headroom per Chromium instance; VPS1 runs Postgres and has neither to
 * spare. So a worker claims only jobs whose `requires` it advertises, and the desktop
 * can be an extra render worker without ever being a required one.
 */
import { query, queryOne, currentWorkspaceId } from './db.js';
import type { Job, JobKind } from './schema.js';

/** A worker with no capabilities still claims `any` work. */
export const ANY = 'any';

/**
 * How long a running job may go without a heartbeat before it is considered dead.
 * A 1080p render at concurrency 3 can spend a while between frames, so this is well
 * above the heartbeat interval rather than snug against it.
 */
export const STALE_AFTER_SECONDS = 300;

export interface EnqueueInput {
  kind: JobKind;
  placeId?: string | null;
  payload?: Record<string, unknown>;
  /** Capability a worker must advertise to claim it. */
  requires?: string;
  maxAttempts?: number;
  /** Don't run it before this. Defaults to now. */
  runAfter?: Date;
}

export async function enqueue(input: EnqueueInput): Promise<string> {
  const workspaceId = currentWorkspaceId();
  // ponytail: no dedupe key. The only enqueue path today is approving an audit, which
  // can only happen once per approval. Add a unique partial index on
  // (workspace_id, kind, payload->>'approvalId') WHERE status IN ('queued','running')
  // the first time something can enqueue the same work twice.
  const row = await queryOne<{ id: string }>(
    `INSERT INTO jobs (workspace_id, place_id, kind, payload, requires, max_attempts, run_after)
     VALUES ($1,$2,$3,$4,$5,COALESCE($6, 3),COALESCE($7, now()))
     RETURNING id`,
    [
      workspaceId, input.placeId ?? null, input.kind,
      JSON.stringify(input.payload ?? {}), input.requires ?? ANY,
      input.maxAttempts ?? null, input.runAfter ?? null,
    ],
  );
  return row!.id;
}

/**
 * Take one job, or nothing.
 *
 * Returns undefined while the workspace is paused — that is the kill switch, and it has
 * to be checked here rather than in the worker loop so that every worker on every box
 * obeys it without being asked.
 */
export async function claim(
  workerId: string,
  capabilities: string[] = [],
): Promise<Job | undefined> {
  const workspaceId = currentWorkspaceId();

  const paused = await queryOne<{ agents_paused: boolean }>(
    `SELECT agents_paused FROM workspaces WHERE id = $1`,
    [workspaceId],
  );
  if (paused?.agents_paused) return undefined;

  const canDo = [ANY, ...capabilities];

  const rows = await query<Job>(
    `UPDATE jobs SET
       status = 'running',
       attempts = attempts + 1,
       claimed_by = $2,
       claimed_at = now(),
       heartbeat_at = now(),
       updated_at = now()
     WHERE id = (
       SELECT id FROM jobs
        WHERE workspace_id = $1
          AND status = 'queued'
          AND run_after <= now()
          AND requires = ANY($3::text[])
        ORDER BY run_after ASC, created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
     )
     RETURNING *`,
    [workspaceId, workerId, canDo],
  );
  return rows[0];
}

/** Say you're still alive. Cheap enough to call between render steps. */
export async function heartbeat(id: string): Promise<void> {
  await query(
    `UPDATE jobs SET heartbeat_at = now(), updated_at = now()
      WHERE id = $1 AND status = 'running'`,
    [id],
  );
}

export async function complete(id: string, result?: Record<string, unknown>): Promise<void> {
  await query(
    `UPDATE jobs SET status = 'done', result = $2, last_error = NULL, updated_at = now()
      WHERE id = $1`,
    [id, JSON.stringify(result ?? {})],
  );
}

/**
 * Record a failure. Retries go back to `queued` behind an exponential backoff; the last
 * attempt goes to `failed` and stays there for a human to look at. Nothing retries
 * forever — a job that can't succeed should stop burning a render slot and say so.
 */
export async function fail(id: string, error: string): Promise<{ willRetry: boolean }> {
  const message = (error || 'unknown error').slice(0, 2000);
  const rows = await query<{ status: string }>(
    `UPDATE jobs SET
       status = CASE WHEN attempts < max_attempts THEN 'queued' ELSE 'failed' END,
       -- 4s, 16s, 64s. Long enough that a rate limit or a busy box clears, short
       -- enough that a transient failure doesn't cost the afternoon.
       run_after = now() + (power(4, attempts) * interval '1 second'),
       claimed_by = NULL,
       claimed_at = NULL,
       heartbeat_at = NULL,
       last_error = $2,
       updated_at = now()
     WHERE id = $1
     RETURNING status`,
    [id, message],
  );
  return { willRetry: rows[0]?.status === 'queued' };
}

/**
 * Requeue jobs whose worker stopped heartbeating — a killed process, a rebooted box, an
 * OOM during a render. Without this a crashed worker silently parks that business
 * forever, which looks exactly like the pipeline having nothing to do.
 */
export async function reapStale(staleAfterSeconds = STALE_AFTER_SECONDS): Promise<number> {
  const workspaceId = currentWorkspaceId();
  const rows = await query<{ id: string }>(
    `UPDATE jobs SET
       status = CASE WHEN attempts < max_attempts THEN 'queued' ELSE 'failed' END,
       claimed_by = NULL,
       claimed_at = NULL,
       heartbeat_at = NULL,
       last_error = COALESCE(last_error, '') ||
         'worker ' || COALESCE(claimed_by, '?') || ' stopped heartbeating',
       updated_at = now()
     WHERE workspace_id = $1
       AND status = 'running'
       AND heartbeat_at < now() - ($2 * interval '1 second')
     RETURNING id`,
    [workspaceId, staleAfterSeconds],
  );
  return rows.length;
}

export async function getJob(id: string): Promise<Job | undefined> {
  const workspaceId = currentWorkspaceId();
  return queryOne<Job>(`SELECT * FROM jobs WHERE workspace_id = $1 AND id = $2`, [workspaceId, id]);
}

export async function listJobs(status?: Job['status'], limit = 50): Promise<Job[]> {
  const workspaceId = currentWorkspaceId();
  return query<Job>(
    `SELECT * FROM jobs
      WHERE workspace_id = $1 AND ($2::text IS NULL OR status = $2)
      ORDER BY created_at DESC LIMIT $3`,
    [workspaceId, status ?? null, limit],
  );
}

/** The kill switch. Running jobs finish; nothing new is claimed while this is true. */
export async function setPaused(paused: boolean): Promise<void> {
  const workspaceId = currentWorkspaceId();
  await query(`UPDATE workspaces SET agents_paused = $2 WHERE id = $1`, [workspaceId, paused]);
}

export async function isPaused(): Promise<boolean> {
  const workspaceId = currentWorkspaceId();
  const row = await queryOne<{ agents_paused: boolean }>(
    `SELECT agents_paused FROM workspaces WHERE id = $1`,
    [workspaceId],
  );
  return row?.agents_paused ?? false;
}
