-- 003_finding_types — constrain audits.finding_type to the detector's enum.
--
-- The outcomes view groups by this column to answer "does 'missed callback' convert
-- better than 'slow follow-up'?". A typo'd value silently becomes its own cohort of one
-- and quietly makes the answer wrong, so the set lives in the database, not in a comment.
--
-- Adding a finding type is an ALTER of this one constraint plus the matching entry in
-- packages/core/src/lib/findings.ts. Change both in the same commit.

ALTER TABLE audits ADD CONSTRAINT audits_finding_type_valid CHECK (
  finding_type IS NULL OR finding_type IN (
    'missed_calls', 'no_callback', 'slow_response', 'after_hours_gap', 'hard_to_reach'
  )
);

-- A ready audit has to actually say something.
ALTER TABLE audits ADD CONSTRAINT audits_ready_has_finding CHECK (
  status <> 'ready' OR (finding_type IS NOT NULL AND finding_text IS NOT NULL)
);
