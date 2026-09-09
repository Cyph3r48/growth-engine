-- 010_medspa_benchmarks — the researched med spa benchmarks, and the flag they unlock.
-- Research: glm-flash (pane wD:p4), staged in data/medspa-benchmark-research.md, 2026-09-09;
-- coordinator spot-checked the two load-bearing citations verbatim (AmSpa $527/245 and
-- Invoca 2026 healthcare) before this row was written.
--
-- Same shape and rules as 006_hvac_benchmarks: NATIONAL benchmarks on the global default
-- row, every adjustment in the conservative direction, assumptions flagged as assumptions,
-- and vendor content-marketing rejected as sources (seven AI-receptionist vendors documented
-- in the staging file, one with the same fabricated-statistic signature as HVAC's
-- "ServiceTitan 62%").
--
-- The implied midpoint (150 x 0.15 x 0.20 x $527 = $2,371.50/mo) lands BELOW hvac's
-- ($2,992.50) — the newer vertical does not out-claim the reviewed one.
--
-- Re-research trigger: AmSpa's State of the Industry is biennial; when the 2026 edition
-- lands, re-check the $527 and 245 figures before trusting this row further.

UPDATE verticals SET
  monthly_calls    = 150,
  missed_call_rate = 0.15,
  close_rate       = 0.20,
  avg_ticket_usd   = 527,
  revenue_method = jsonb_build_object(
    'verified_at', '2026-09-09',
    'scope', 'national',
    'inputs', jsonb_build_object(
      'monthly_calls', 150,
      'missed_call_rate', 0.15,
      'close_rate', 0.20,
      'avg_ticket_usd', 527
    ),
    'sources', jsonb_build_object(
      'monthly_calls',
        '150/mo (~7 per business day) is a deliberately conservative assumption for a ' ||
        'small single-location clinic, NOT a measurement — it is the weakest of the four ' ||
        'inputs, same status as hvac''s. Anchored to two measurements: AmSpa 2024 reports ' ||
        'the average medical spa receives 245 patient visits/month ' ||
        '(https://www.americanmedspa.org/news/2024-medical-spa-state-of-the-industry-executive-report-recap/) ' ||
        'and phone is the dominant booking channel (Zenoti: 57% of guests book by phone; ' ||
        '2026 Beauty & Wellness Benchmark Report, Medspa Edition: only 13% of med spa ' ||
        'bookings happen online — the lowest of any beauty vertical). 245 visits with a ' ||
        'majority-phone mix implies roughly 150-220 inbound calls/mo at the average clinic; ' ||
        '81% of med spas are single-location (AmSpa 2024) and the vertical targets ' ||
        'small-to-mid clinics, so 150 sits at the conservative end, below the visit count ' ||
        'entirely. No credible public source for clinic call volume exists.',
      'missed_call_rate',
        'Measured cluster 35-40% of genuine callers going unanswered across three ' ||
        'independent platform datasets: Invoca Healthcare Lead Conversion Benchmarks 2026 ' ||
        '(54% of healthcare callers speak with a person; 65% answer rate for calls over 15 ' ||
        'seconds — https://www.invoca.com/reports/the-invoca-healthcare-lead-conversion-benchmarks-report-2026), ' ||
        'Zenoti platform data (37% of calls unanswered across 3,500+ locations — ' ||
        'https://www.zenoti.com/thecheckin/how-track-salon-call-conversion-rate), and ' ||
        'WhatClinic UK aesthetics research (40% of 10,000 monitored calls unanswered). ' ||
        'Halved per the hvac rule (only permanently-lost calls belong in this estimate; ' ||
        'WhatClinic found only 15% of voicemail-routed callers leave a message, and some ' ||
        'share calls back or book online), giving 17.5-20%; set at 0.15 — at or below the ' ||
        'halved cluster''s bottom — because overstating the miss rate to an owner who ' ||
        'watches their own phone ends the conversation. Identical to the hvac row''s rate.',
      'close_rate',
        'No medspa-specific call booking rate exists publicly — no dominant call platform ' ||
        'publishes one, and this is stated plainly rather than papered over. Healthcare-wide ' ||
        'measurements triangulate: Invoca 2026 (43% of answered calls are leads, 45% of ' ||
        'those convert on the call = ~19%) and WhatConverts (15-25% call-to-appointment for ' ||
        'healthcare practices — https://www.whatconverts.com/blog/1-in-4-healthcare-calls-convert-your-best-campaign-likely-does-better/). ' ||
        'The row takes the 0.20 midpoint of the band, far below hvac''s 0.38, in the ' ||
        'conservative direction; Invoca''s 45% is convert-on-the-call, so later-callback ' ||
        'conversions would only push the true rate up.',
      'avg_ticket_usd',
        '$527 average patient spend per visit, AmSpa''s own 2024 Medical Spa State of the ' ||
        'Industry Report (owner survey Sep 2023-Mar 2024, with Gordian Solutions Group), ' ||
        'stated verbatim: "Patients spend an average of $527 during a medical spa visit" ' ||
        '(https://www.americanmedspa.org/news/2024-medical-spa-state-of-the-industry-executive-report-recap/), ' ||
        'in line with the 2022 edition''s $536. Blended across the menu (injectables, ' ||
        'laser, skincare) like hvac''s $350 blended repair visit. Deliberately excludes ' ||
        'high-ticket per-category visit figures (HA filler ~$910, biostimulator ~$1,280, ' ||
        'skin tightening ~$2,326) and multi-session packages, which would inflate the ' ||
        'estimate the way hvac excluded $7,500-$14,000 system replacements.',
      'rejected_sources',
        'Most search results for these figures are content marketing by companies selling ' ||
        'AI answering services or voice agents — selling what we sell — including ' ||
        'fabricated attribution (AutoMeit''s uncited "BIA/Kelsey"/"Ruby" numbers; ' ||
        'AgentZap''s precise stats attributed to AmSpa/PatientPop/CallRail/Invoca that ' ||
        'trace to nothing — the same signature as hvac''s rejected "ServiceTitan 62% ' ||
        'missed"; Shamrok''s invented "ISAPS $425 average booking"). None of them are ' ||
        'cited here; the underlying platform numbers used instead were traced to the ' ||
        'primary pages above. Zenoti (37%) and WhatClinic (40%) appear only as corroborating ' ||
        'members of the measured cluster with the halving haircut, not as standalone bases.'
    )
  ),
  benchmarks_verified = true,
  updated_at = now()
WHERE workspace_id IS NULL AND slug = 'medspa';

-- One source of truth, same as 006: a workspace-scoped override with identical inputs
-- would shadow this row and quietly ignore future corrections. None exists today.
DELETE FROM verticals
 WHERE workspace_id IS NOT NULL
   AND slug = 'medspa'
   AND revenue_method->'inputs'->>'monthly_calls' = '150'
   AND revenue_method->'inputs'->>'avg_ticket_usd' = '527';