-- 005_jobs — the job queue, and a kill switch that means something.
--
-- Until now every agent ran synchronously from a CLI command, so Ctrl-C was the kill
-- switch and a `paused` flag in the database would have been theatre. A render outlives
-- the terminal that started it, so both of those stop being true here.

ALTER TABLE workspaces
  ADD COLUMN agents_paused boolean NOT NULL DEFAULT false;

CREATE TABLE jobs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  place_id      text,

  kind          text NOT NULL,
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,
  status        text NOT NULL DEFAULT 'queued',

  -- Capability a worker must advertise before it may claim this job. Renders need a box
  -- with the Remotion install and the RAM headroom; VPS1 has neither to spare, and a
  -- 1080p render there starves Postgres. The desktop is an optional extra render worker,
  -- never a required one.
  requires      text NOT NULL DEFAULT 'any',

  attempts      integer NOT NULL DEFAULT 0,
  max_attempts  integer NOT NULL DEFAULT 3,
  -- Both the backoff clock and the "not yet" clock. A queued job is invisible until now().
  run_after     timestamptz NOT NULL DEFAULT now(),

  claimed_by    text,
  claimed_at    timestamptz,
  -- A worker that dies mid-render stops updating this; reapStale() requeues on it.
  -- Without it a crashed render blocks that business forever and nothing says why.
  heartbeat_at  timestamptz,

  last_error    text,
  result        jsonb,

  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT jobs_status_valid CHECK (status IN ('queued','running','done','failed')),
  CONSTRAINT jobs_running_is_claimed CHECK (
    status <> 'running' OR (claimed_by IS NOT NULL AND heartbeat_at IS NOT NULL)
  ),
  -- A failed job with no error is a job nobody can act on.
  CONSTRAINT jobs_failure_has_reason CHECK (
    status <> 'failed' OR (last_error IS NOT NULL AND length(btrim(last_error)) > 0)
  ),
  CONSTRAINT jobs_attempts_sane CHECK (attempts >= 0 AND max_attempts > 0)
);

-- The claim query's index: exactly the columns its WHERE and ORDER BY touch, and only
-- over the rows it can ever return.
CREATE INDEX jobs_claimable ON jobs (workspace_id, requires, run_after)
  WHERE status = 'queued';

CREATE INDEX jobs_running ON jobs (heartbeat_at) WHERE status = 'running';
CREATE INDEX jobs_business ON jobs (workspace_id, place_id, created_at DESC);
