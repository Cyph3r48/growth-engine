-- 002_seed — the default workspace and the two verticals.
--
-- The benchmark numbers (avg_ticket_usd, monthly_calls, missed_call_rate, close_rate)
-- are deliberately NULL and benchmarks_verified is FALSE. Filling them in is research
-- with citable sources, not a guess made at seed time — and until it's done the audit
-- agent refuses to emit a revenue range. That refusal is the feature.
--
-- To verify a vertical: research the numbers, write them and their sources into
-- revenue_method, then flip benchmarks_verified. The CHECK constraint on the table
-- won't let you flip it with the numbers missing.

INSERT INTO workspaces (slug, name)
VALUES ('workspace', 'Growth Engine')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO verticals (workspace_id, slug, display_name, gap_types, tone_notes, active_offer)
VALUES
  (NULL, 'hvac', 'HVAC / Plumbing',
   ARRAY['after_hours_calls','emergency_dispatch','callback_speed','website_chat','online_booking'],
   'Direct and practical. Owner-operators, not marketers. No jargon, no hype. '
   'The missed-call story lands hardest in the run-up to heating season.',
   NULL),

  (NULL, 'medspa', 'Med Spa',
   ARRAY['after_hours_consults','lead_response_time','consult_follow_up','website_chat'],
   'Warmer, more polished. Many already run Boulevard/Mindbody/Vagaro, so "no online '
   'booking" will usually come back absent — the real gap is response time on consult '
   'inquiries and follow-up on unconverted consults.',
   NULL)
ON CONFLICT DO NOTHING;
