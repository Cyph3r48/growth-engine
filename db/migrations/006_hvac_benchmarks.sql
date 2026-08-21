-- 006_hvac_benchmarks — the researched HVAC benchmarks, and the flag they unlock.
--
-- Until this ran, every HVAC audit refused to state a revenue range. That refusal was
-- correct and it was the last thing standing between the pipeline and a sendable audit.
--
-- It lives in a migration rather than only in whatever database `npm run verify-vertical`
-- was pointed at, for two reasons: the research has to survive a rebuild and reach VPS1,
-- and putting the citations under version control means the numbers behind a dollar claim
-- made to a real business can be reviewed in a diff instead of dug out of a jsonb column.
--
-- These are NATIONAL benchmarks. None of the four sources is Colorado-specific — no
-- market-level call-volume data was found for the-target-market or the-second-market. So they
-- go on the global default row (workspace_id IS NULL) and any market that learns better
-- numbers overrides them with `npm run verify-vertical` against its own workspace.
--
-- Every adjustment made below was in the conservative direction. Understating this range
-- costs a reply; overstating it to an owner who knows their own call volume ends the
-- conversation and is the deceptive-advertising exposure the whole gate exists to avoid.
--
-- Re-research trigger: the ServiceTitan booking-rate report is from 2022. If it is still
-- the best available source in 2027, go looking again before trusting it.

UPDATE verticals SET
  monthly_calls    = 150,
  missed_call_rate = 0.15,
  close_rate       = 0.38,
  avg_ticket_usd   = 350,
  revenue_method = jsonb_build_object(
    'verified_at', '2026-08-21',
    'scope', 'national',
    'inputs', jsonb_build_object(
      'monthly_calls', 150,
      'missed_call_rate', 0.15,
      'close_rate', 0.38,
      'avg_ticket_usd', 350
    ),
    'sources', jsonb_build_object(
      'monthly_calls',
        '150/mo (~7 per business day) is a deliberately conservative assumption for a ' ||
        'small local shop, NOT a measurement — it is the weakest of the four inputs. ' ||
        'US Census County Business Patterns 2022 for NAICS 238220 (109,601 establishments, ' ||
        '$297.6B receipts, ~$2.7M mean per establishment) was reviewed and rejected as a ' ||
        'basis: that mean is skewed by large multi-branch firms, and CBP does not separate ' ||
        'HVAC from plumbing. No credible public source for small-shop call volume was found.',
      'missed_call_rate',
        'Invoca reports 27% of calls to home-services businesses go unanswered, from their ' ||
        'own call-tracking platform data (sample size undisclosed): ' ||
        'https://www.invoca.com/blog/how-much-missed-sales-calls-cost-home-services-businesses ' ||
        'Halved to 0.15 because only permanently-lost calls belong in this estimate, and a ' ||
        'share of missed callers leave a voicemail that gets returned or simply call back.',
      'close_rate',
        'HVAC-specific call booking rate of 38%, measured across 3,000+ trade businesses on ' ||
        'the ServiceTitan platform. "Data Report: Average Call Booking Rates", 25 Oct 2022: ' ||
        'https://www.servicetitan.com/blog/data-call-booking-rates ' ||
        'Their blended all-trades figure was 42%; the lower HVAC number is used.',
      'avg_ticket_usd',
        '$350 blended repair/service visit. Consistent across independent consumer cost ' ||
        'aggregators (HomeGuide, Angi, Fixr) reporting HVAC repair at $150-$450 and most ' ||
        'single repair visits at $250-$650. Deliberately excludes system replacements at ' ||
        '$7,500-$14,000, which would inflate the estimate several-fold.',
      'rejected_sources',
        'Most search results for these figures are content marketing published by companies ' ||
        'selling AI answering services — i.e. selling what we sell — and several read as ' ||
        'machine-generated, citing precise numbers to unnamed studies. A widely repeated ' ||
        '"ServiceTitan 2024 study of 50,000+ phone lines, 62% missed" could not be traced to ' ||
        'any ServiceTitan publication and was not used. None of those sources are cited here.'
    )
  ),
  benchmarks_verified = true,
  updated_at = now()
WHERE workspace_id IS NULL AND slug = 'hvac';

-- One source of truth. `npm run verify-vertical` wrote an identical workspace-scoped
-- override while this research was being done; leaving it would shadow the global row
-- and quietly ignore any future correction made here.
--
-- Matching on the inputs is what makes this safe: the-second-market's override carries its own
-- scoring weights but inherited unverified (NULL) benchmarks, so it does not match and is
-- left alone. A market that genuinely researches its own numbers keeps them.
DELETE FROM verticals
 WHERE workspace_id IS NOT NULL
   AND slug = 'hvac'
   AND revenue_method->'inputs'->>'monthly_calls' = '150'
   AND revenue_method->'inputs'->>'avg_ticket_usd' = '350';
