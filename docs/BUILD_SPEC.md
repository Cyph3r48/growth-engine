# Growth Engine — Build Spec v0.2

**Status:** Active build target. Internal use (Growth Engine) first.
**Changes from v0.1:** decisions resolved, deployment topology added, verticals and geo locked, Vapi scoped to warm-only, sending infrastructure revised, Phase 0 checklist made concrete.
**Supersedes:** v0.1 and `Growth_Engine_VISION.md`

---

## 0. Decisions locked

| # | Decision | Resolution |
|---|---|---|
| 1 | Sending | Google Workspace on a **separate sending domain**, via Gmail API. Not free Gmail, not Mailchimp. See §6.1 |
| 2 | Video hosting | Self-hosted on `videos.<domain>` → VPS B. See §6.2 |
| 3 | Deployment | Two self-managed VPSs, split control-plane / render. See §5 |
| 4 | Verticals + geo | **HVAC first, med spa second.** the-target-market metro. See §1 |
| 5 | Budget ceiling | Measure first, set after ~10 audits. See §6.4 |
| 6 | Voice | **Vapi = warm only.** No cold AI outbound. See §7 |
| 7 | Client health | Vapi webhooks → client record. Endpoint built Phase 0, consumed later. See §6.6 |
| 8 | Name | Growth Engine (internal) |

---

## 1. Verticals and geography

**Geo:** the-target-market metro. Bounded, local, deep enough for months of ranked leads at 15–20/week.

**Vertical 1 — HVAC / plumbing.** Starts immediately.
- Strongest missed-call story: after-hours no-heat and no-cool calls are urgent, high-ticket, and go to whoever answers first
- **Seasonal timing is favorable right now** — mid-August is the run-up to heating season. Owners are thinking about call volume in a way they won't be in spring
- Primary gap types: after-hours call handling, emergency dispatch, callback speed
- Primary finding source: review complaints about unreturned calls and no-shows

**Vertical 2 — Med spa.** Starts ~2 weeks behind, once HVAC scoring is calibrated.
- **Expect different gaps.** Many med spas already run Boulevard / Mindbody / Vagaro, so "no online booking" will often come back absent. The real gap shifts to after-hours consult inquiries, lead response time, and follow-up on unconverted consults
- Different ticket size, different call volume norms, different tone — all of which belongs in the `verticals` config table (§3.5), not in code
- **Adding med spa is the test of whether the config layer was built right.** If it requires touching the scorer, go back and fix §3.5

Both have existing Growth Engine demos, which means the Phase 1 audit can point at a live thing rather than a description.

---

## 2. System shape

```
                    ┌──────────────────┐
                    │    DASHBOARD     │  ← the only human surface
                    │  (Hermes, VPS A) │
                    └────────┬─────────┘
                             │ reads state / writes approvals
┌────────────────────────────┴────────────────────────────┐
│              ORCHESTRATION (Hermes, VPS A)               │
│         event bus · scheduler · approval gates           │
└──┬──────┬──────┬───────┬───────┬───────┬────────────────┘
   │      │      │       │       │       │
Discovery Audit Reply Outreach Lifecycle Upsell  (+ Planner, Phase 4)
   │      │      │       │       │       │
┌──┴──────┴──────┴───────┴───────┴───────┴────────────────┐
│           SHARED STATE — SMC (Postgres + Qdrant)         │
│  businesses · activities · approvals · outcomes · costs  │
└──────────────────────────────────────────────────────────┘
                             │
                    ┌────────┴─────────┐
                    │  VPS B — RENDER  │
                    │ Remotion · nginx │
                    │  video landing   │
                    └──────────────────┘
```

**Rule: agents never call each other.** Read state, do the job, write state, emit an event. The orchestrator decides what runs next.

---

## 3. Data model

### 3.1 `businesses` — canonical record

Keyed on Google `place_id`. Dedupes across overlapping geo searches, which will happen.

| Field | Notes |
|---|---|
| `place_id` | PK |
| `name`, `vertical`, `city`, `phone`, `website` | Places Details |
| `rating`, `review_count`, `last_review_at` | Refreshed on re-scan |
| `discovery_score` | 0–100 |
| `score_breakdown` | JSON — subscores kept so calibration is possible later |
| `stage`, `stage_entered_at` | See 3.2 |
| `owner_name`, `owner_name_source`, `owner_name_confidence` | **Never guessed.** See §6.7 |
| `suppressed`, `suppression_reason` | Hard block, see §6.3 |
| `first_contacted_at`, `last_contacted_at`, `touch_count` | |
| `reapproach_after` | Date. Dead leads aren't deleted, they're deferred |
| `mrr`, `plan`, `client_since` | Populated at Client stage |

### 3.2 Lifecycle state machine

Enum with defined transitions, each with a trigger and an owning agent.

| From → To | Trigger | Owner |
|---|---|---|
| — → `discovered` | Discovery run completes | Discovery |
| `discovered` → `qualified` | Score ≥ threshold, not suppressed | Discovery |
| `discovered` → `rejected` | Below floor / disqualifying signal | Discovery |
| `qualified` → `audited` | Audit + video complete **and approved** | Audit + Content |
| `audited` → `outreached` | First touch sent | Outreach |
| `outreached` → `engaged` | Reply classified positive/neutral | Reply |
| `outreached` → `no_response` | Follow-up sequence exhausted | Outreach |
| `engaged` → `booked` | Calendar event created | Lifecycle |
| `booked` → `proposal` | Proposal sent | Lifecycle |
| `proposal` → `client` | Signed / first payment | Lifecycle |
| `client` → `upsell_targeted` | Upsell rule fires | Upsell |
| `upsell_targeted` → `expanded` | Additional MRR booked | Upsell |
| any → `churn_risk` | Health rule fires (§6.6) | Upsell |
| `churn_risk` → `churned` | Cancellation | Lifecycle |
| `churn_risk` → `client` | Health recovered — call volume back to normal | Lifecycle |
| `upsell_targeted` → `client` | Upsell declined; still a client | Upsell |
| `expanded` → `upsell_targeted` | A later upsell rule fires | Upsell |
| any → `declined` | Explicit no | Reply / Lifecycle |
| `rejected` → `qualified` | `reapproach_after` passed | Lifecycle |
| `no_response` → `qualified` | `reapproach_after` passed | Lifecycle |
| `declined` → `qualified` | `reapproach_after` passed | Lifecycle |
| `churned` → `qualified` | `reapproach_after` passed — win-back | Lifecycle |

`rejected`, `no_response`, `declined`, `churned` all set `reapproach_after`. A "not right now" in September is a warm lead in February — and a second audit with fresh data beats any cold first touch.

**Re-approach returns a lead to `qualified`, not to where it left off.** The audit that
failed to land is months stale by then, and its findings were drawn from reviews that have
since moved; re-entering at `audited` would send that stale audit. Going back to
`qualified` forces a fresh one, which is the whole reason the lead was worth keeping.

The `reapproach_after` gate is enforced by the lifecycle sweep, not by the transition
table — an operator moving a lead by hand on the board is exercising judgement the date
doesn't have.

### 3.3 `activities` — event log

Every agent action, one row. Feeds the dashboard, makes agent behavior legible, becomes Planner training data.

`id · place_id · agent · action · payload · cost_usd · tokens · duration_ms · created_at`

### 3.4 `outcomes` — attribution

The table that makes "the Planner improves campaigns" real rather than hopeful.

`place_id · discovery_score · vertical · finding_type · gap_type · revenue_range · offer · channel · video_watched_pct · replied · reply_sentiment · booked · closed · mrr · days_to_close`

Every question worth asking is a `GROUP BY` here. Does a high score convert better? Does "missed callback" beat "slow follow-up"? Do >60% watchers convert differently? Is HVAC beating med spa? Unanswerable forever if not logged from day one.

### 3.5 `verticals` — playbook as config

Per vertical: avg ticket, typical monthly call volume, assumed close rate, scoring weight overrides, gap types that apply, script tone notes, active offer, benchmark citation.

Seed rows: `hvac`, `medspa`. Adding `roofing` later must be an INSERT, not a code change.

### 3.6 Tracker migration

- Outreach Log → `activities` filtered to outreach actions
- Summary tab → computed dashboard view
- MRR Projection → keep the model, render **projected vs. actual** together

Note on the model: the 20% promo-month close rate is its most sensitive assumption and is optimistic for cold outreach. Don't argue it now — make it the first thing the system measures and replaces. Label it a hypothesis on the dashboard until there's real data.

---

## 4. Agent contracts

### Discovery Agent
- **Trigger:** weekly schedule or manual (vertical + geo)
- **In:** `{vertical, city, radius, target_count}`
- **Out:** N rows at `discovered`/`qualified` with full score breakdown
- **Order of operations:** Text/Nearby Search → dedupe against existing `place_id`s and suppression list → *then* spend Details calls. Details is the expensive call; filter first.
- **Fails to:** empty batch + dashboard alert. Never returns filler to hit a count.

### Audit Agent
- **Trigger:** business enters `qualified`
- **Out:** finding, gap checklist, revenue range, script → **Approval Queue**
- **Must carry:** `finding_type` enum (for §3.4) plus the raw evidence it came from, so review takes five seconds instead of re-research
- **Fails to:** "insufficient evidence," skip. An enforced code path, not a note.

### Content/Video Agent (VPS B)
- **Trigger:** script approved
- **In:** `AuditVideoProps` — the existing type is already the right contract, unchanged
- **Out:** mp4 + poster frame + TTS voiceover → uploaded, tracked URL written back → **Approval Queue**
- **Build:** the batch render loop from the README. Everything else exists.

### Outreach Agent
- **Trigger:** video approved
- **Out:** send via Gmail API, `activities` row, follow-ups scheduled
- **Sequence:** touch 1 = video. Follow-ups at +3d / +7d / +14d, distinct content each, all auto-cancelled on any reply.
- **Hard rules:** suppression check, per-day cap, no auto-send without approval through Phase 2

### Reply Agent
- **Trigger:** inbound email
- **Out:** classification (`interested` / `question` / `not_now` / `not_interested` / `auto_reply` / `ooo` / `wrong_person`) + drafted response → Approval Queue
- `not_interested` → suppression. `not_now` → `reapproach_after`.

### Lifecycle Agent
Owns transitions, flags stale-in-stage, surfaces what's due. Rules, not judgment.

### Upsell/Retention Agent
- **Trigger:** weekly, `client` stage only
- **Rules:** receptionist-only ≥ N months → website bundle; renewal approaching; no contact in X days; usage decline → churn risk
- **Out:** proposed offer → Approval Queue

### Planner (Phase 4)
Reads `outcomes` + `costs`, proposes the weekly plan, **you approve or edit**. Plus the standing research habit — periodic search on agency marketing tactics and competitor offers → Qdrant → surfaced as plan inputs, not a report nobody reads.

---

## 5. Deployment topology

### VPS A — control plane
Postgres · Qdrant · Hermes · dashboard · all agents · scheduler · Gmail API client · Vapi webhook receiver

Needs to stay responsive. Nothing CPU-saturating runs here.

### VPS B — render and serve
Remotion (headless Chromium + ffmpeg) · render queue worker · nginx · video landing pages · watch-tracking endpoint

**Why split:** a 1080p Remotion render pegs every core it can reach for minutes. Six queued audit videos should not starve Postgres or time out the dashboard. It also isolates the public-facing video host from the box holding client data.

**Comms:** VPS A enqueues render jobs; VPS B pulls, renders, POSTs the resulting URL back. Private network between them if the provider supports it, otherwise an authenticated endpoint over TLS.

**Backups:** nightly `pg_dump` from A → B, retained 30 days. This box holds every client record and the entire outreach history.

*Open: core count and RAM on both boxes. Remotion throughput is a CPU question and determines whether batch rendering is a background job or a coffee break.*

---

## 6. Infrastructure layers

### 6.1 Email sending

**Separate sending domain + Google Workspace.** Not free Gmail, not Mailchimp.

Why not free @gmail.com:
- SPF/DKIM/DMARC are records on a domain you own — you can't set them on gmail.com, so the one deliverability lever available is permanently off
- Credibility: the audit works because it says *we researched your specific business*. A free Gmail address contradicts that before the prospect reads a word
- Google's free-tier terms discourage commercial bulk sending, with no support path if throttled

Why not Mailchimp/Klaviyo/Constant Contact: their AUPs require permission-based lists; cold B2B outreach violates them and gets enforced. Separately, bulk-platform headers and footers make a personalized 1:1 audit email look like a blast, which defeats the point.

**Setup:**
- Buy a domain adjacent to the primary (`example-domain.com` or similar) — **do this now**, warmup runway is the long pole
- Google Workspace, ~$7/mo, one user
- SPF, DKIM, DMARC configured before send #1
- Warm the inbox over 2–4 weeks — normal correspondence, gradually increasing
- Outreach Agent sends via Gmail API (same interface as the existing connector; only the domain changes)
- Per-day cap well under limits — at 15–20/week you're sending 3–4/day, which is trivially safe
- Bounce and complaint handling → auto-suppress
- **CAN-SPAM:** real physical address in footer (PO box or registered agent is fine), working opt-out, honored within 10 days

If volume ever exceeds ~50/day, the right upgrade is cold-outreach tooling with inbox rotation (Instantly, Smartlead) — never a marketing-email platform.

### 6.2 Video hosting and watch tracking

`videos.<sending-or-primary-domain>` → VPS B.

Use a subdomain of a domain you already own rather than files on the existing marketing site: link reputation benefits from brand match, and hosted site platforms generally can't do custom landing pages or tracking anyway. Also keeps audit video bandwidth off the marketing site.

- nginx serves mp4 + poster frame
- Per-business landing page at `/a/{token}` — unguessable token, not sequential
- **Email contains a static thumbnail with a play triangle drawn on it, linking to the page.** Video doesn't embed reliably in email, and this pattern outperforms a bare link regardless
- Tracking handler POSTs `play`, `25/50/75/100%`, `ended` back to VPS A

**Watch-through is the highest-signal, cheapest data point in the system.** Someone who watched 90% and didn't reply needs a completely different follow-up than someone who never clicked. It also measures whether the video approach works at all, independent of close rate. About a day of work.

*Open: what the main site runs on — determines whether this is a DNS record or more involved.*

### 6.3 Suppression list

Checked by every agent before every send, no exceptions:
- Opt-outs and explicit "not interested"
- Hard bounces
- **Existing clients and their direct competitors** — seed before the first run
- Anyone inside a cooldown window
- Manual blocks

### 6.4 Cost governance

Don't invent the ceiling. Instrument cost per action (§3.3), run the first ~10 audits, read the real cost per audit off the dashboard, then set the cap at ~3× expected weekly volume at that measured rate.

Components: Places Details calls, Claude tokens (review scan + script), TTS characters, render compute, Workspace seat. Google's Places pricing has restructured recently and includes a monthly free allowance — pull current numbers at wiring time rather than working from memory.

Alert at 80%, hard stop at 100%.

### 6.5 Secrets

Google Places, Claude, TTS, Gmail API, Vapi, hosting. Central config, rotatable, never in the repo. Do it at Phase 0 while there are five keys instead of nine.

### 6.6 Client health via Vapi

Vapi emits call events and supports webhooks. Build the ingestion endpoint in Phase 0 even though nothing sends to it yet — it's a table and a route, and it means retention data starts accumulating the day the first client goes live instead of starting from zero months later.

Ingest: calls handled, after-hours captures, bookings made, average handle time.

Produces the monthly *"your AI handled 214 calls last month, 61 after hours"* email — simultaneously the best anti-churn artifact, the upsell evidence, and eventually cold-outreach proof.

### 6.7 Owner name enrichment

A wrong owner name in a personalized audit video is worse than no video — it destroys the premise.

- **Colorado Secretary of State business filings are public and searchable**, listing registered agents and principals. Real enrichment source for both verticals.
- Cross-check against the website's about page where one exists
- Store `owner_name_source` and `owner_name_confidence`
- **Where confidence is low, the script uses a graceful fallback that names no one.** Never guess.

### 6.8 Booking link

The `engaged → booked` transition needs something concrete to click, and it's the CTA in the video and the email. Google Calendar is already connected — small build, but it must exist before send #1.

---

## 7. Vapi scoping

**In scope — warm calls only.** Prospects who have already replied, booked, or asked to talk. An AI agent that calls someone who *asked* to be called, confirms details, and books the consultation is genuinely useful and sits on defensible ground.

**Out of scope — cold AI outbound.** The FCC's 2024 ruling treats AI-generated voices as "artificial" under the TCPA, pulling cold AI calling into prerecorded-call consent territory. B2B has some federal DNC carve-outs, but state law varies, several states require disclosure or two-party consent, and enforcement around AI voice has been tightening. Penalties are per-call and statutory.

Cold prospecting stays email-first, which is where the video works best anyway.

*Not legal advice. Worth a real opinion from someone who does this professionally before any outbound dialing, not after.*

**Also in scope, separately:** inbound receptionist for clients. That's the product, no issue.

**Deliverable pending:** warm-call Vapi script — reply-to-booking flow.

---

## 8. Dashboard

### 8.1 Approval Queue — default landing screen
The throttle. Every item shows what the agent produced, the evidence behind it, and Approve / Edit / Reject.
- Audit findings (finding + source review text + estimate + its math)
- Rendered videos (inline player, name and numbers overlaid for at-a-glance check)
- Queued outreach messages
- Reply drafts
- Proposed upsell offers
- Borderline-score leads flagged for a human glance

Batch-approve where safe. **Reject always captures a one-word reason** — free to collect now, becomes Planner training signal later.

### 8.2 Pipeline Board
Kanban by stage. Card = business (name, vertical, score, days in stage, last touch). Manual drag-to-override always available. Red flag on stale. Click through to full record: every activity, the audit, the video, the thread.

### 8.3 Agent Activity
Live: running, queued, failed. Historical: run log by agent with duration, cost, outcome. **Prominent kill switch** — all agents or one, immediately.

### 8.4 Performance
- Funnel conversion by stage with drop-off
- **Score calibration** — conversion rate bucketed by discovery score. Flat line means the weights are wrong. This is the chart that tells you.
- Win rate by `finding_type`, vertical, offer
- Watch-through vs. reply rate
- MRR actual vs. projection, one axis
- HVAC vs. med spa side by side

### 8.5 Client Health
Tenure, MRR, plan, last contact, Vapi usage signal, upsell eligibility, churn flags.

### 8.6 Cost & Budget
Spend this cycle by service, cap and remaining. **Cost per lead, per audit, per client acquired.** Hard stop at ceiling.

**Extend the existing Hermes dashboard.** Don't start a new frontend. If the pipeline board is the only genuinely new UI pattern, that's a good outcome.

---

## 9. Later agents (not v1)

**Proof/Case Study Agent.** Client hits a milestone → generate the case study, numbers, short video in the same Remotion template, one-pager. Every won client makes the next pitch stronger, automatically. Higher value than the Planner.

**Referral Agent.** Triggered on a client health high-water mark. Cold is the most expensive channel; referrals are the cheapest. Nothing currently asks.

**Competitor/Market Watch.** Lives inside the Planner. Don't build standalone.

---

## 10. Build order

### Phase 0 — the spine
- [ ] Postgres schema (§3), seeded `verticals` rows for `hvac` and `medspa`
- [ ] Suppression table, seeded with existing clients + their competitors
- [ ] Cost logging in `activities`
- [ ] Secrets config
- [ ] Google Cloud project + billing + Places API key
- [ ] **Buy sending domain, stand up Workspace, configure SPF/DKIM/DMARC, begin warmup**
- [ ] Physical mailing address for CAN-SPAM footer
- [ ] Vapi webhook ingestion endpoint (built, unused)
- [ ] Nightly `pg_dump` A → B
- [ ] Migrate tracker contents
- [ ] Pick TTS provider
- [ ] Booking link live

Nothing agentic yet. A few days, and every later phase gets easier.

### Phase 1 — discovery + audit, HVAC, the-target-market, manual send
- Discovery + Audit agents, HVAC only
- Owner name enrichment via CO SoS
- Batch Remotion render loop on VPS B
- Approval Queue + Pipeline Board
- **You send by hand**

Goal: 10–15 audits you'd genuinely be willing to send. If the findings aren't good enough, that *is* the finding — and it's far cheaper to learn here than after building sending infrastructure.

### Phase 2 — sending + tracking
- Video hosting + landing pages + watch tracking
- Outreach Agent via Gmail API, follow-up sequences
- Reply Agent
- Approval-gated sends

Funnel closes. `outcomes` starts filling.

### Phase 3 — lifecycle + upsell + med spa
- Lifecycle Agent, Upsell Agent
- Vapi client health ingestion consumed
- Performance + Client Health dashboards
- **Med spa added as config only** — the test of §3.5
- Warm-call Vapi flow for booked prospects

### Phase 4 — Planner
Only once `outcomes` says something. Starts as a proposer — drafts the week, you approve. Autonomy expands only where its proposals have been consistently right.

**Across all phases: nothing auto-sends to a real business until that agent has a track record you can point to.**

---

## 11. Open items

1. Core count and RAM on both VPSs
2. What the main website runs on (determines video subdomain setup)
3. Sending domain name — buy this week
4. TTS provider
5. Physical address for CAN-SPAM footer
6. Which existing clients/competitors seed the suppression list
