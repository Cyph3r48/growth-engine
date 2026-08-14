# Growth Engine — Lead Discovery & Qualification Agent Spec

Goal: an agent that finds businesses worth pursuing — active, healthy, growing, and missing something Growth Engine sells — and ranks them so outreach time goes to the best prospects first, not just whoever shows up in a search.

This sits upstream of the Audit Agent (see `Audit_Agent_SPEC.md`) — this agent decides *who* gets audited; the Audit Agent decides *what to say* once a target is picked.

## The core insight this is built around

Review count alone is a bad filter. A business with 200 reviews but nothing in the last 6-12 months is showing signs of decline or disengagement — they may have stopped caring about growth, or worse, be winding down. A business with 20-45 reviews that are recent and consistently positive is a business that's active, cares about its reputation, and is in a phase where investing in growth infrastructure (like an AI receptionist) actually makes sense. The count range is a useful heuristic, not a hard rule — the real signal is **health and momentum**, not size.

## Pipeline stages

### 1. Target Definition
Input per run: vertical (dentist, med spa, HVAC/plumbing, gym, salon, chiropractor — matching your existing target list) + geography (city/radius). This stays a manual input each week — you decide where to point it, the agent does the finding.

### 2. Discovery
Google Places API (Text Search or Nearby Search) for the vertical + geography combo. Returns a candidate list with `place_id`, name, rating, `user_ratings_total`, and whether a website URL is on file.

### 3. Data Enrichment
Google Places Details API per candidate, pulling:
- `website` field (empty = no website listed at all — this is your strongest, cleanest lead signal)
- `rating` and `user_ratings_total`
- Up to 5 most recent reviews with timestamps (this is a real API limitation worth knowing — Places API only surfaces the 5 latest reviews, not full history, so recency is judged from a sample, not the complete record)

### 4. Website Gap Check
- **No website on file** → strongest signal, top priority. Nothing to compete with, clean pitch.
- **Website exists** → quick scan (reuse the same check from the Audit Agent spec): does it have a chat widget already? Mobile-friendly? If they've already got a modern site with a chatbot, deprioritize — they may already be a competitor's client or already invested in a solution.

### 5. Review Health Scoring
Composite score per lead, roughly weighted:

| Factor | What it measures | Weight |
|---|---|---|
| **Recency** | Is at least one of the 5 latest reviews within the last 3 months? Full points. 3-6 months, partial. 6-12+ months, low/excluded. | 40% |
| **Count fit** | Score peaks in the 20-45 range, tapers off gradually both above and below — not a hard cutoff, just a bias | 25% |
| **Rating quality** | 4.3+ preferred; also check the 5 sampled reviews aren't dominated by recent 1-2 star complaints (a business with a real service problem needs a different fix than an AI receptionist can offer) | 20% |
| **Website gap** | No website = max points; outdated/no-chatbot website = medium; modern site with existing chatbot = low priority | 15% |

Output: a 0-100 priority score per lead.

### 6. Lead Ranking & Weekly Queue
Sort by score, output the top batch matching your actual outreach capacity (~15-20/week per your existing marketing plan) — not a dump of every business found. The point is quality of attention per lead, not volume.

### 7. Handoff
Top-ranked leads flow into two places:
- **Outreach Log** (existing tracker) — pre-populated with business name, vertical, and the website-gap finding
- **Audit Agent** — becomes the input list for the audit/video pipeline already spec'd, so the two systems chain together: discovery finds and ranks who to approach, the audit agent builds the specific case for each one

## What this needs technically
- Google Places API (Text Search/Nearby Search + Place Details) — official API, not scraping, avoids ToS risk
- Simple scoring script applying the weighted formula above
- Lightweight website checker (does a URL exist and resolve, does it show signs of a chat widget) — same component the Audit Agent spec already calls for, worth building once and sharing between both agents
- Output feeding directly into the Outreach Log tab format already in the tracker

## Practical notes
- Google Places API is metered/costs per request — batch by vertical + geography combos sized to your actual weekly outreach volume rather than scanning entire metro areas at once
- The 5-review-sample limitation means recency scoring is a reasonable proxy, not a certainty — worth a quick human glance at borderline-scored leads before committing outreach time, especially early on while you're calibrating whether the score actually predicts good prospects
- Worth tracking, once this runs for a few weeks: does a high-scored lead actually convert better than a low-scored one? That's the real test of whether the scoring weights are right, and it's very cheap to check since you're already logging outcomes in the Outreach Log

## Status
Spec only. Natural build order: prototype discovery + scoring for one vertical/geography combo first (reuse the same vertical the Audit Agent prototype targets), confirm the ranked output actually looks like better leads by eye, then wire the handoff into the Audit Agent and Outreach Log.
