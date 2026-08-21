-- 007_watch_tracking — what a prospect actually did with the video.
--
-- Watch-through is the cheapest high-signal data point in the system. A reply tells you
-- someone is interested; a 75% watch tells you the audit landed even when they don't
-- reply, and that is the signal the Phase 4 planner has to learn from. It costs one row
-- per event and nothing at any API.
--
-- **There is deliberately no column for a raw IP address.** Only a salted hash is stored,
-- and only when a salt is configured — see hashViewer() in packages/core/src/watch.ts.
-- Not having the column is what stops a future "just log the IP for debugging" patch.

CREATE TABLE video_events (
  id            bigserial PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  video_id      uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  place_id      text NOT NULL,

  kind          text NOT NULL,
  -- Only on progress events: the quartile crossed.
  pct           integer,

  -- sha256 of the viewer's address with a per-install salt and the current date, so the
  -- same viewer is recognisable within a day and not across days. Null when no salt is
  -- configured — a weak pseudonym is worse than none.
  ip_hash       text,
  user_agent    text,

  created_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT video_events_kind_valid CHECK (kind IN ('open','play','progress','ended')),
  CONSTRAINT video_events_progress_has_pct CHECK (
    kind <> 'progress' OR pct IN (25, 50, 75, 100)
  ),
  CONSTRAINT video_events_pct_only_on_progress CHECK (kind = 'progress' OR pct IS NULL)
);

CREATE INDEX video_events_video ON video_events (workspace_id, video_id, created_at DESC);
CREATE INDEX video_events_business ON video_events (workspace_id, place_id, created_at DESC);
