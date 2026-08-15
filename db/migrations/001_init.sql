-- 001_init — the data spine.
--
-- Every core table carries workspace_id from the start. A business is keyed on
-- (workspace_id, place_id) so a second workspace can hold the same place_id without
-- collision. This is data separation for reuse, not a security boundary — no RLS,
-- no users, one operator.
--
-- Enums are text + CHECK rather than Postgres enum types: adding a value is an ALTER
-- of one constraint instead of a type migration, and the set changes as verticals
-- and finding types get added.

-- ---------------------------------------------------------------------------
-- workspaces
-- ---------------------------------------------------------------------------

CREATE TABLE workspaces (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- verticals — the playbook as config
--
-- workspace_id IS NULL is a global default; a row with a workspace_id overrides it
-- for that workspace. Adding a vertical must be an INSERT, never a code change.
--
-- benchmarks_verified gates every dollar claim. It ships FALSE on purpose: the audit
-- agent refuses to emit a revenue range until the six numbers below are researched,
-- sourced in revenue_method, and this flag is flipped by hand.
-- ---------------------------------------------------------------------------

CREATE TABLE verticals (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  slug                text NOT NULL,
  display_name        text NOT NULL,

  -- revenue model inputs: calls * missed_rate * close_rate * ticket
  avg_ticket_usd      numeric(10,2),
  monthly_calls       integer,
  missed_call_rate    numeric(4,3),   -- 0.000–1.000
  close_rate          numeric(4,3),
  revenue_method      jsonb NOT NULL DEFAULT '{}'::jsonb,  -- inputs + citations
  benchmarks_verified boolean NOT NULL DEFAULT false,

  -- discovery scoring weights; must sum to 1.0, enforced in code at load
  scoring_weights     jsonb NOT NULL DEFAULT
    '{"recency":0.40,"count_fit":0.25,"rating_quality":0.20,"website_gap":0.15}'::jsonb,
  qualify_threshold   integer NOT NULL DEFAULT 60,
  reject_floor        integer NOT NULL DEFAULT 35,

  gap_types           text[] NOT NULL DEFAULT '{}',
  tone_notes          text,
  active_offer        text,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT verticals_rates_sane CHECK (
    (missed_call_rate IS NULL OR (missed_call_rate >= 0 AND missed_call_rate <= 1)) AND
    (close_rate       IS NULL OR (close_rate       >= 0 AND close_rate       <= 1))
  ),
  -- A verified vertical must actually have the numbers and a stated method.
  CONSTRAINT verticals_verified_is_complete CHECK (
    NOT benchmarks_verified OR (
      avg_ticket_usd   IS NOT NULL AND
      monthly_calls    IS NOT NULL AND
      missed_call_rate IS NOT NULL AND
      close_rate       IS NOT NULL AND
      revenue_method <> '{}'::jsonb
    )
  )
);

CREATE UNIQUE INDEX verticals_global_slug   ON verticals (slug) WHERE workspace_id IS NULL;
CREATE UNIQUE INDEX verticals_scoped_slug   ON verticals (workspace_id, slug) WHERE workspace_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- businesses — the canonical record
-- ---------------------------------------------------------------------------

CREATE TABLE businesses (
  workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  place_id            text NOT NULL,

  name                text NOT NULL,
  vertical            text NOT NULL,
  city                text,
  phone               text,
  website             text,
  address             text,

  rating              numeric(2,1),
  review_count        integer,
  last_review_at      timestamptz,

  discovery_score     integer,
  score_breakdown     jsonb NOT NULL DEFAULT '{}'::jsonb,

  stage               text NOT NULL DEFAULT 'discovered',
  stage_entered_at    timestamptz NOT NULL DEFAULT now(),

  -- Never guessed. The CHECK below is the enforcement — a name without a source is
  -- rejected by the database, not by code review.
  owner_name          text,
  owner_name_source   text,
  owner_name_confidence text,

  first_contacted_at  timestamptz,
  last_contacted_at   timestamptz,
  touch_count         integer NOT NULL DEFAULT 0,
  reapproach_after    date,

  mrr                 numeric(10,2),
  plan                text,
  client_since        date,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (workspace_id, place_id),

  CONSTRAINT businesses_stage_valid CHECK (stage IN (
    'discovered','qualified','rejected','audited','outreached','engaged','no_response',
    'booked','proposal','client','upsell_targeted','expanded','churn_risk','churned','declined'
  )),
  CONSTRAINT businesses_owner_name_needs_source CHECK (
    owner_name IS NULL OR owner_name_source IS NOT NULL
  ),
  CONSTRAINT businesses_owner_confidence_valid CHECK (
    owner_name_confidence IS NULL OR owner_name_confidence IN ('verified','probable','unknown')
  ),
  CONSTRAINT businesses_rating_sane CHECK (rating IS NULL OR (rating >= 0 AND rating <= 5)),
  CONSTRAINT businesses_score_sane  CHECK (discovery_score IS NULL OR (discovery_score BETWEEN 0 AND 100))
);

CREATE INDEX businesses_stage    ON businesses (workspace_id, stage);
CREATE INDEX businesses_vertical ON businesses (workspace_id, vertical);
CREATE INDEX businesses_score    ON businesses (workspace_id, discovery_score DESC);
CREATE INDEX businesses_reapproach ON businesses (workspace_id, reapproach_after)
  WHERE reapproach_after IS NOT NULL;

-- ---------------------------------------------------------------------------
-- stage_transitions — written by transitionStage() in the same tx as the update
-- ---------------------------------------------------------------------------

CREATE TABLE stage_transitions (
  id            bigserial PRIMARY KEY,
  workspace_id  uuid NOT NULL,
  place_id      text NOT NULL,
  from_stage    text,               -- NULL on first entry
  to_stage      text NOT NULL,
  reason        text,
  actor         text NOT NULL,      -- agent name, or 'human'
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, place_id) REFERENCES businesses(workspace_id, place_id) ON DELETE CASCADE
);

CREATE INDEX stage_transitions_business ON stage_transitions (workspace_id, place_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- suppression — checked before any contact or enrichment, no exceptions
--
-- place_id, email, or domain. expires_at implements cooldown windows; NULL is permanent.
-- ---------------------------------------------------------------------------

CREATE TABLE suppression (
  id            bigserial PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  place_id      text,
  email         text,
  domain        text,
  reason        text NOT NULL,
  note          text,
  expires_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT suppression_has_target CHECK (
    num_nonnulls(place_id, email, domain) = 1
  ),
  CONSTRAINT suppression_reason_valid CHECK (reason IN (
    'opt_out','not_interested','bounce','existing_client','competitor_of_client',
    'cooldown','manual','complaint'
  ))
);

CREATE UNIQUE INDEX suppression_place  ON suppression (workspace_id, place_id) WHERE place_id IS NOT NULL;
CREATE UNIQUE INDEX suppression_email  ON suppression (workspace_id, lower(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX suppression_domain ON suppression (workspace_id, lower(domain)) WHERE domain IS NOT NULL;

-- ---------------------------------------------------------------------------
-- audits
--
-- revenue_low/high are a range or nothing. The CHECK enforces that a partial range
-- can't be written — the audit agent's refusal path leaves both NULL.
-- ---------------------------------------------------------------------------

CREATE TABLE audits (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL,
  place_id        text NOT NULL,
  vertical        text NOT NULL,

  status          text NOT NULL DEFAULT 'draft',
  finding_type    text,
  finding_text    text,          -- paraphrase, never a quoted review
  gap_types       text[] NOT NULL DEFAULT '{}',
  gap_text        text,

  revenue_low     numeric(10,2),
  revenue_high    numeric(10,2),
  revenue_method  jsonb,         -- the inputs, so a human can check the math

  script          jsonb,         -- six scenes, matching docs/SCRIPT_TEMPLATE.md
  evidence        jsonb NOT NULL DEFAULT '{}'::jsonb,

  cost_usd        numeric(10,6),
  created_at      timestamptz NOT NULL DEFAULT now(),

  FOREIGN KEY (workspace_id, place_id) REFERENCES businesses(workspace_id, place_id) ON DELETE CASCADE,
  CONSTRAINT audits_status_valid CHECK (status IN ('draft','insufficient_evidence','ready','approved','rejected')),
  CONSTRAINT audits_revenue_is_a_range CHECK (
    (revenue_low IS NULL AND revenue_high IS NULL) OR
    (revenue_low IS NOT NULL AND revenue_high IS NOT NULL AND revenue_high > revenue_low)
  ),
  -- A range without its method is exactly the unsubstantiated claim we refuse to make.
  CONSTRAINT audits_revenue_needs_method CHECK (
    revenue_low IS NULL OR revenue_method IS NOT NULL
  )
);

CREATE INDEX audits_business ON audits (workspace_id, place_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- videos
--
-- max_watched_pct is updated by the tracking endpoint (WP-8). The column exists now
-- so the outcomes view can carry it from day one.
-- ---------------------------------------------------------------------------

CREATE TABLE videos (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL,
  place_id        text NOT NULL,
  audit_id        uuid REFERENCES audits(id) ON DELETE SET NULL,

  status          text NOT NULL DEFAULT 'queued',
  token           text UNIQUE,     -- unguessable; the /a/{token} landing page
  url             text,
  poster_url      text,
  duration_s      numeric(6,2),

  max_watched_pct integer NOT NULL DEFAULT 0,
  first_played_at timestamptz,

  cost_usd        numeric(10,6),
  rendered_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),

  FOREIGN KEY (workspace_id, place_id) REFERENCES businesses(workspace_id, place_id) ON DELETE CASCADE,
  CONSTRAINT videos_status_valid CHECK (status IN ('queued','rendering','rendered','failed')),
  CONSTRAINT videos_watched_pct_sane CHECK (max_watched_pct BETWEEN 0 AND 100)
);

CREATE INDEX videos_business ON videos (workspace_id, place_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- approvals — the throttle. Nothing reaches a real business without a row here
-- in 'approved' state.
-- ---------------------------------------------------------------------------

CREATE TABLE approvals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  place_id        text,

  kind            text NOT NULL,
  status          text NOT NULL DEFAULT 'pending',

  payload         jsonb NOT NULL,                       -- what the agent produced
  edited_payload  jsonb,                                -- what the human changed it to
  evidence        jsonb NOT NULL DEFAULT '{}'::jsonb,   -- what it's based on

  reject_reason   text,
  decided_at      timestamptz,
  decided_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT approvals_kind_valid CHECK (kind IN (
    'audit','audit_video','outreach_message','reply_draft','upsell_offer','borderline_lead'
  )),
  CONSTRAINT approvals_status_valid CHECK (status IN ('pending','approved','rejected')),
  -- Rejection always captures a reason. It's free to collect now and it's the
  -- planner's training signal later.
  CONSTRAINT approvals_rejection_has_reason CHECK (
    status <> 'rejected' OR (reject_reason IS NOT NULL AND length(btrim(reject_reason)) > 0)
  ),
  CONSTRAINT approvals_decided_has_timestamp CHECK (
    status = 'pending' OR decided_at IS NOT NULL
  )
);

CREATE INDEX approvals_pending ON approvals (workspace_id, created_at) WHERE status = 'pending';

-- ---------------------------------------------------------------------------
-- messages — outbound and inbound
-- ---------------------------------------------------------------------------

CREATE TABLE messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL,
  place_id            text NOT NULL,

  direction           text NOT NULL,
  channel             text NOT NULL DEFAULT 'email',
  touch_number        integer,

  to_address          text,
  subject             text,
  body                text,
  thread_id           text,
  provider_message_id text,

  approval_id         uuid REFERENCES approvals(id) ON DELETE SET NULL,

  classification      text,   -- inbound only
  sentiment           text,

  sent_at             timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),

  FOREIGN KEY (workspace_id, place_id) REFERENCES businesses(workspace_id, place_id) ON DELETE CASCADE,
  CONSTRAINT messages_direction_valid CHECK (direction IN ('outbound','inbound')),
  CONSTRAINT messages_classification_valid CHECK (classification IS NULL OR classification IN (
    'interested','question','not_now','not_interested','auto_reply','ooo','wrong_person'
  )),
  -- An outbound message that has been sent must point at the approval that let it out.
  CONSTRAINT messages_sent_outbound_needs_approval CHECK (
    direction <> 'outbound' OR sent_at IS NULL OR approval_id IS NOT NULL
  )
);

CREATE INDEX messages_business ON messages (workspace_id, place_id, created_at DESC);
CREATE INDEX messages_thread   ON messages (workspace_id, thread_id) WHERE thread_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- scheduled_touches — follow-up sequence; cancelled on any reply
-- ---------------------------------------------------------------------------

CREATE TABLE scheduled_touches (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid NOT NULL,
  place_id          text NOT NULL,
  touch_number      integer NOT NULL,
  kind              text NOT NULL DEFAULT 'follow_up',
  due_at            timestamptz NOT NULL,
  status            text NOT NULL DEFAULT 'pending',
  cancelled_reason  text,
  message_id        uuid REFERENCES messages(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),

  FOREIGN KEY (workspace_id, place_id) REFERENCES businesses(workspace_id, place_id) ON DELETE CASCADE,
  CONSTRAINT scheduled_touches_status_valid CHECK (status IN ('pending','sent','cancelled'))
);

CREATE INDEX scheduled_touches_due ON scheduled_touches (workspace_id, due_at) WHERE status = 'pending';

-- ---------------------------------------------------------------------------
-- activities — every agent action, one row, with what it cost
--
-- place_id is nullable: not every action is business-scoped. The composite FK is
-- MATCH SIMPLE, so a NULL place_id skips the reference check.
-- ---------------------------------------------------------------------------

CREATE TABLE activities (
  id            bigserial PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  place_id      text,

  agent         text NOT NULL,
  action        text NOT NULL,
  service       text,             -- the metered service this spent against, if any
  status        text NOT NULL DEFAULT 'ok',

  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,
  error         text,

  cost_usd      numeric(10,6) NOT NULL DEFAULT 0,
  tokens        integer,
  duration_ms   integer,

  created_at    timestamptz NOT NULL DEFAULT now(),

  FOREIGN KEY (workspace_id, place_id) REFERENCES businesses(workspace_id, place_id) ON DELETE CASCADE,
  CONSTRAINT activities_status_valid  CHECK (status IN ('ok','error')),
  CONSTRAINT activities_service_valid CHECK (service IS NULL OR service IN (
    'places','anthropic','elevenlabs','render','gmail','vapi'
  ))
);

CREATE INDEX activities_recent   ON activities (workspace_id, created_at DESC);
CREATE INDEX activities_business ON activities (workspace_id, place_id, created_at DESC);
CREATE INDEX activities_spend    ON activities (workspace_id, service, created_at) WHERE service IS NOT NULL;

-- ---------------------------------------------------------------------------
-- budget_periods — caps per service per period. Spend is summed from activities
-- rather than stored, so the two can never drift apart.
-- ---------------------------------------------------------------------------

CREATE TABLE budget_periods (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  service       text NOT NULL,
  period_start  timestamptz NOT NULL,
  period_end    timestamptz NOT NULL,
  cap_usd       numeric(10,2) NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT budget_periods_service_valid CHECK (service IN (
    'places','anthropic','elevenlabs','render','gmail','vapi'
  )),
  CONSTRAINT budget_periods_ordered CHECK (period_end > period_start)
);

CREATE UNIQUE INDEX budget_periods_unique ON budget_periods (workspace_id, service, period_start);

-- ---------------------------------------------------------------------------
-- client_call_events — Vapi ingestion. Built now, consumed in Phase 3, so retention
-- data starts accumulating the day the first client goes live.
-- ---------------------------------------------------------------------------

CREATE TABLE client_call_events (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid NOT NULL,
  place_id          text NOT NULL,
  provider_call_id  text UNIQUE,
  started_at        timestamptz NOT NULL,
  duration_s        integer,
  after_hours       boolean NOT NULL DEFAULT false,
  booked            boolean NOT NULL DEFAULT false,
  raw               jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),

  FOREIGN KEY (workspace_id, place_id) REFERENCES businesses(workspace_id, place_id) ON DELETE CASCADE
);

CREATE INDEX client_call_events_business ON client_call_events (workspace_id, place_id, started_at DESC);

-- ---------------------------------------------------------------------------
-- outcomes — the attribution view.
--
-- Mostly null until Phase 2 fills it in, and that is fine. Every column named in
-- BUILD_SPEC §3.4 exists from day one, because the calibration questions
-- ("does a high score actually convert better?") are unanswerable retroactively.
-- ---------------------------------------------------------------------------

CREATE VIEW outcomes AS
SELECT
  b.workspace_id,
  b.place_id,
  b.name,
  b.vertical,
  b.discovery_score,
  a.finding_type,
  a.gap_types[1]                                        AS gap_type,
  CASE WHEN a.revenue_low IS NULL THEN NULL
       ELSE numrange(a.revenue_low, a.revenue_high) END AS revenue_range,
  v_row.active_offer                                    AS offer,
  'email'                                               AS channel,
  vid.max_watched_pct                                   AS video_watched_pct,
  (reply.id IS NOT NULL)                                AS replied,
  reply.sentiment                                       AS reply_sentiment,
  (b.stage IN ('booked','proposal','client','upsell_targeted','expanded'))  AS booked,
  (b.stage IN ('client','upsell_targeted','expanded'))                      AS closed,
  b.mrr,
  (b.client_since - b.first_contacted_at::date)         AS days_to_close
FROM businesses b
LEFT JOIN LATERAL (
  SELECT * FROM audits x
  WHERE x.workspace_id = b.workspace_id AND x.place_id = b.place_id
  ORDER BY x.created_at DESC LIMIT 1
) a ON true
LEFT JOIN LATERAL (
  SELECT * FROM videos x
  WHERE x.workspace_id = b.workspace_id AND x.place_id = b.place_id
  ORDER BY x.created_at DESC LIMIT 1
) vid ON true
LEFT JOIN LATERAL (
  SELECT * FROM messages x
  WHERE x.workspace_id = b.workspace_id AND x.place_id = b.place_id AND x.direction = 'inbound'
  ORDER BY x.created_at ASC LIMIT 1
) reply ON true
LEFT JOIN LATERAL (
  SELECT * FROM verticals x
  WHERE x.slug = b.vertical AND (x.workspace_id = b.workspace_id OR x.workspace_id IS NULL)
  ORDER BY x.workspace_id NULLS LAST LIMIT 1
) v_row ON true;
