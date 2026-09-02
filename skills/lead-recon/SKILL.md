name	lead-recon
description	Research real local businesses from public web sources and stage them as fixture entries the Growth Engine pipeline can discover, audit, and queue for $0 with no paid API. Use when gathering new leads or hunting fresh complaint evidence for existing ones. The recon agent writes the staging file; the coordinator validates, merges, and runs the pipeline.

# Lead Recon — fixture path

Real lead data → approval queue, spending nothing, with no paid API. Recon happens
against public web sources; ingestion happens through `data/fixtures.json` under
`FIXTURE_MODE=1`, the path proven 2026-08-30 with 12 real the-target-market HVAC
businesses. **Nothing produced here can ever be sent to a real business — the
`fixture:` prefix guarantees it.** That is the safety property that makes $0 recon
safe, not a limitation to route around.

## Division of labor

- **Recon agent** (currently glm-flash): research businesses, write
  `data/staging-leads.json`, report. Touch nothing else.
- **Coordinator**: validate the staging file, merge into `data/fixtures.json`,
  run discover + audit, confirm the queue. Only the coordinator edits
  `data/fixtures.json` — merge order matters (see below) and one bad edit breaks
  the test suite, which asserts against this file.

## The golden target

An audit refuses `insufficient_evidence` unless the business has a **complaint
review dated within 365 days** of the audit run matching a detector pattern in
`packages/core/src/lib/findings.ts` (source of truth; phrase families below).

- **missed_calls** — "no one answered", "straight to voicemail", "couldn't get
  through", "phone just rings"
- **no_callback** — "never called back", "no response", "left a voicemail",
  "never got back to me", "no calls ever returned", "still waiting on a call back"
- **slow_response** — "took several calls", "waited days", "slow to respond",
  "had to chase"
- **hard_to_reach** — "hard to reach", "impossible to reach", "couldn't reach anyone"

An after-hours mention co-occurring with a complaint ("called Saturday, got
voicemail") upgrades the finding. Praise of the same behavior is NOT a finding.

A business with no fresh complaint is still worth staging (the queue judges it),
but expect a refusal — that is correct behavior. **Hunting the complaint is the
job.** Today is 2026-09-02, so `publishTime` must be ≥ 2025-09-02 to count as
fresh.

## Rules (from AGENTS.md — non-negotiable)

1. Review text is **verbatim from the named source**, elisions marked `...`
   exactly as the source showed them. Never paraphrase in the entry — paraphrasing
   is the audit's job, later.
2. `publishTime`: exact when the source shows a date; month-approximate when it
   doesn't — use the 15th (`"March 2026"` → `2026-03-15T00:00:00Z`).
3. `rating`: `null` when the source shows no stars.
4. No invented data. Missing field → omit or `null`. A missing website is itself
   a scoring signal, not a gap to fill.
5. Never invent or guess an owner name. `ownerName` is null unless verified from
   a CO Secretary of State filing or the business's own site.
6. Public sources only: the business's own site, BBB (complaints count), Birdeye,
   Trustindex, BestProsInTown, Yelp, Google review mirrors, public Reddit /
   Nextdoor / Facebook. Log the source URL for **every** review in the staging
   file's `sources` block.
7. Current vertical: **hvac, the-target-market CO only** — it is the only vertical
   with verified benchmarks; any other vertical correctly refuses at audit.

## Entry schema — exact, shape-matches Google Places API (New)

```json
{
  "id": "fixture:hvac-113",
  "displayName": { "text": "Real Business Name LLC", "languageCode": "en" },
  "formattedAddress": "123 Real St, the-target-market, CO 80900",
  "nationalPhoneNumber": "(719) 555-1234",
  "websiteUri": "https://real-site.com/",
  "rating": 4.6,
  "userRatingCount": 213,
  "regularOpeningHours": { "weekdayDescriptions": ["Monday: 8:00 AM – 5:00 PM"] },
  "reviews": [
    {
      "rating": 1,
      "publishTime": "2026-06-15T00:00:00Z",
      "text": { "text": "Verbatim review text ... exactly as shown", "languageCode": "en" }
    }
  ]
}
```

- `id`: next free number after the highest existing real entry (currently
  `fixture:hvac-112` → start at 113). Never reuse an id.
- **Omit `_websiteCheck`** for real businesses — the website checker fetches the
  real URL live, and an unreachable site is a true scoring signal (Business-fixture-106's
  non-resolving site was caught exactly this way).
- 3–5 reviews per entry: prioritize 1–2 fresh complaints, plus recent positives
  for context. `userRatingCount` / `rating` come from the named aggregator — they
  drift between snapshots; record what the source shows.
- Do not add fields beyond the schema. The file shape-matches the Places API
  response; extra fields mean field-mask changes that cost money.

## Refresh mode (often easier than a new business)

Appending **new** reviews to an existing entry `fixture:hvac-101..112` follows the
same rules — stage the entry with only its new reviews and note which id it
refreshes; the coordinator appends to that entry's `reviews` array. Do not
duplicate a review already in the file.

## Staging file — `data/staging-leads.json` (gitignored)

```json
{
  "generatedAt": "2026-09-02T00:00:00Z",
  "entries": [ { "...": "place entries as above" } ],
  "refreshes": [ { "id": "fixture:hvac-102", "reviews": [ { "...": "new reviews only" } ] } ],
  "sources": [
    { "id": "fixture:hvac-113", "reviewIdx": 0, "url": "https://...the page...", "retrievedAt": "2026-09-02", "note": "BBB complaint" }
  ]
}
```

When the staging file is written: report done, list what was found (fresh
complaints vs refusals expected), and stop. The coordinator then:

1. Validates shape + rules above, spot-checks 2–3 source URLs.
2. Merges: new entries appended after the existing real block (real entries stay
   before synthetic `hvac-001..010`, because fixture search honours the caller's
   `maxResults` and synthetic entries must never crowd out real ones).
3. Runs `FIXTURE_MODE=1 npm run discover hvac`, then `FIXTURE_MODE=1 npm run audit -- --all`.
4. Confirms the drafts landed in the approval queue and reports to the operator.

## Never

- No draft messages, pitches, or outreach copy — that is WP-9's job, it is
  blocked, and `Leads/*.md`-era draft messages are not part of this path.
- No edits to `data/fixtures.json`, the database, or any code from the recon role.
- No `--from-leads` discovery runs — that path resolves names through the live
  Places API, which is blocked on Google billing and spends money.