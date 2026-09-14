# Growth Engine — Build Plan

Work packages sized to roughly one Claude Code session each. Each has a goal, the files
it touches, acceptance criteria you can actually check, and an explicit out-of-scope list.

**How to use this with Claude Code:** open a session at the repo root, point it at one WP,
and let it finish that WP before starting the next. Don't hand it three at once — the
acceptance criteria are what keep it honest, and they only work one at a time.

Read `MEMORY.md` (the local journal, beside the clone) for current state, then `docs/ARCHITECTURE.md`. The core/adapter split
there is not a suggestion; several WPs below only make sense in that shape.

**WP-1 through WP-6 are specified in detail — they end at the Phase 1 goal: 10–15 HVAC
audits you would genuinely be willing to send.** WP-7 onward are sketches, deliberately.
The first six will teach you things that would make detailed plans for the rest wrong.

**Numbering changed 2026-08-14.** The old WP-0 (retrofit `workspace_id` onto existing
tables) is gone — the database is empty, so `workspace_id` goes into the first migration
and there is nothing to retrofit. Old numbers do not map to new ones.

---

## Phase 1 — discovery to a reviewable audit

### WP-1 — Data spine and guardrails

**Goal.** The schema from `docs/BUILD_SPEC.md` §3, plus the six guardrail functions that
every later WP depends on. Nothing agentic. This is the session that makes every
subsequent session shorter.

**Files.** `db/migrations/001_init.sql`, `db/migrations/002_seed.sql`,
`packages/core/src/{db,config,activities,suppression,lifecycle,approvals}.ts`,
`packages/core/src/schema.ts`, `packages/core/package.json`, `tsconfig.json`,
`.env.example`.

**Do.**
- `workspaces` table, seeded with one row, slug `workspace`. Default workspace from env.
- `workspace_id` NOT NULL on every core table from the start. `businesses` primary key is
  `(workspace_id, place_id)`; every FK to a business is composite.
- Tables: `workspaces`, `verticals`, `businesses`, `stage_transitions`, `suppression`,
  `audits`, `videos`, `messages`, `scheduled_touches`, `approvals`, `activities`,
  `budget_periods`, `client_call_events`. Plus the `outcomes` view (§3.4) carrying
  `workspace_id` — it can be mostly-null for now, but every column named in §3.4 exists
  from day one or the calibration questions are unanswerable later.
- `verticals` seeded with `hvac` and `medspa`, both `benchmarks_verified = FALSE`, and a
  `revenue_method` text column holding the citation once researched. Global defaults are
  `workspace_id IS NULL`; per-workspace rows override.
- `businesses.owner_name` has a CHECK constraint: non-null requires non-null
  `owner_name_source`. Enforce non-guessing in the schema, not in a code review.
- Guardrails, all in `packages/core`:
  - `tracked(agent, action, fn)` — wraps a unit of work, writes an `activities` row with
    `cost_usd`, `tokens`, `duration_ms` whether `fn` returns or throws.
  - `assertBudget(service)` — reads `budget_periods`, throws over the cap, warns at 80%.
  - `transitionStage(placeId, to)` — validates against the §3.2 transition table and
    writes `stage_transitions` in the same transaction. The only way `stage` changes.
  - `assertNotSuppressed(placeId)` / `filterSuppressedPlaceIds(ids)`.
  - `requireApproved(id, kind)` — throws unless the approval row exists and is `approved`.
  - `withWorkspace(id, fn)`.

**Don't.** No RLS, no users table, no logins, no per-workspace credential vault. One
operator. This is data separation for reuse, not a security boundary. No ORM — `pg` and
SQL files. No Qdrant; nothing reads it until the Phase 4 planner.

**Acceptance.**
- `npm run migrate` applies cleanly from an empty database, twice in a row (idempotent).
- Two workspaces hold the same `place_id` without collision.
- `test_guardrails.ts` passes, asserting each of: an illegal stage transition throws and
  writes nothing; `tracked()` writes an `activities` row when the wrapped fn throws;
  `requireApproved` throws on a pending id; a suppressed `place_id` is filtered out;
  inserting `owner_name` without a source is rejected by the database.

---

### WP-2 — Local dev and fixtures

**Goal.** Build and test the whole pipeline without spending a Places call.

**Files.** `docker-compose.dev.yml` (exists), `packages/core/scripts/seed-fixtures.ts`,
`data/fixtures.example.json`.

**Do.**
- `npm run dev:up` brings up Postgres. (Strip Qdrant from the compose file — nothing uses
  it, and an unused service is one more thing that can fail at 3am.)
- A fixture seeder loading ~10 the-target-market HVAC businesses — name, rating, review
  count, website, a few paraphrased review snippets — straight into `businesses`,
  bypassing Places entirely.
- `FIXTURE_MODE=1` makes the Places integration read fixtures instead of calling Google.
  One env check at the integration boundary, not a parallel code path.

**Acceptance.**
- `npm run dev:up && npm run migrate && npm run seed` gives a working DB with 10 leads.
- ~~With `FIXTURE_MODE=1`, a full discovery run completes and spends nothing.~~
  **Moved to WP-4** — there is no Places client to divert until the discovery agent
  exists, and writing a fake for an interface that doesn't exist yet tests nothing.
  The flag and the fixture loader are in place; WP-4 wires them together.

**Note.** Use the real lead list you already pulled as the fixture source. It's better
data than anything synthesized, and it tells you early whether the audit output is
something you'd actually send — which is the entire point of Phase 1.

---

### WP-3 — Services layer

**Goal.** The single API surface the dashboard, MCP server, and scheduler all call.
Nothing else in this build works properly without it.

**Files.** `packages/core/src/services/*.ts`, `packages/core/src/services/index.ts`.

**Do.** One function per operation, each taking an explicit workspace:
`runDiscovery`, `buildAudit`, `queueOutreach`, `listApprovals`, `approveItem`,
`rejectItem`, `getPipeline`, `getBusiness`, `explainScore`, `getCosts`, `pauseAgents`.

Stub the ones Phase 1 doesn't exercise (`queueOutreach`, `pauseAgents`) — a signature and
a `throw new Error('not implemented')` is enough. Defining them now stops an adapter from
inventing its own.

The WP-1 guardrails are called from *inside* these functions. Adapters must not be able to
skip them.

**Don't.** No HTTP, no MCP, no UI concerns in this package. It must be callable from a
plain Node script.

**Acceptance.**
- A script runs against the services entrypoint importing nothing deeper.
  (`npm run pipeline` is that script, and doubles as the board until WP-6.)
- ~~A script runs the full discovery→audit flow~~ — **deferred to WP-5.** The read
  surface is real; `runDiscovery` and `buildAudit` throw `NotImplementedError` naming
  their WP until the agents exist. The signatures ship now so three adapters can't
  invent three different ones.
- Calling a send path without an approved approval id throws. (`requireApproved` is
  tested; there is no send path to guard until WP-9.)
- `grep -r` finds no suppression, approval, or stage-transition logic outside
  `packages/core`.

---

### WP-4 — Discovery agent

**Goal.** A ranked weekly batch of HVAC leads in the-target-market, scored, with the
breakdown kept so the weights can be calibrated later.

**Files.** `packages/core/src/agents/discovery.ts`,
`packages/core/src/integrations/places.ts`, `packages/core/src/lib/website-check.ts`,
`packages/core/src/lib/scoring.ts`.

**Do.**
- Places Text/Nearby Search → dedupe against existing `place_id`s **and** the suppression
  list → *then* spend Details calls on survivors only. Details is the expensive call.
- `makeDetailsLimiter()` caps Details calls per run. Field mask limited to exactly what
  the scorer and audit consume — nothing speculative, review text is top-tier billing.
- `website-check.ts`: does the URL resolve, is there a chat widget, is it mobile-viewport.
  Shared with the audit agent — build it once.
- Scoring per `docs/archive/Lead_Discovery_Agent_SPEC.md` §5: recency 40%,
  count fit 25% (peaks 20–45), rating quality 20%, website gap 15%. **Weights come from
  the `verticals` row, not from code.** Write the subscores into `score_breakdown`.
- Score ≥ threshold → `qualified`. Below floor → `rejected` with `reapproach_after`.

**Don't.** No filler to hit a target count. An empty batch is a valid result and raises an
alert. No new Places fields without flagging the cost first.

**Acceptance.**
- With `FIXTURE_MODE=1`, `npm run discover hvac` produces ranked, scored, deduped leads
  and spends nothing. (Inherited from WP-2 — the fixture loader and the flag already
  exist; this WP is where they meet the Places client.)
- Running it twice produces no duplicate rows and no second round of Details calls.
- Every lead has a `score_breakdown` you can read and disagree with.
- A suppressed business never reaches a Details call.

---

### WP-5 — Audit agent

**Goal.** Turn a qualified lead into a reviewable case: finding, gap, revenue range,
script. The piece that decides whether this whole approach is worth building out.

**Files.** `packages/core/src/agents/audit.ts`, `packages/core/src/lib/revenue.ts`,
`packages/core/src/integrations/anthropic.ts`.

**Do.**
- Review-text scan via Claude for complaint patterns (unreturned calls, no answer, slow
  follow-up) → a `finding_type` enum value plus a paraphrase.
- Gap checklist reusing `website-check.ts`.
- Revenue model from the `verticals` row: `calls × missed_rate × close_rate × ticket`,
  emitted as a range with every input stored in `revenue_method`.
- Script generation matching `docs/SCRIPT_TEMPLATE.md` scene for scene — six scenes, the
  tone rules at the top of that file are requirements.
- `owner_name` is whatever is in the row, which for the first batch means null or manually
  entered. Null uses the no-name fallback. Do not add an enrichment path here.
- Everything into `approvals` with the evidence attached.

**Hard requirements — each gets a test.**
- **Refuses to emit a revenue range when `benchmarks_verified = false`.** Both seeded
  verticals are false, so this is the default path until the research is done.
- **Refuses and marks `insufficient_evidence` when the review sample supports no finding.**
  A weak audit is worse than none.
- Findings are paraphrases. A quoted review substring is a failure.

**Acceptance.**
- Against an unverified vertical, audit generation fails loudly rather than guessing.
- Every produced audit carries evidence a human can verify in seconds.
- A business with no usable review signal produces `insufficient_evidence`, not a stretch.
- Cost per audit is readable from `activities` afterward — this is the number that sets
  the budget ceiling.

---

### WP-6 — Approval surface

**Goal.** Review and approve an audit without touching a terminal. This is the throttle
and the reason the app exists.

**Files.** `packages/api/src/{server,routes/*}.ts`, `packages/dashboard/*`.

**Do.**
- Fastify API, thin. Routes call service functions and nothing else.
- `packages/dashboard` — a new frontend, per `docs/ARCHITECTURE.md`. **Approval Queue
  only.** Item, its evidence, Approve / Edit / Reject. Rejection captures a one-word
  reason, always — free to collect now, it's the planner's training signal later.
- Edit means editing the audit copy before approving. That is the most-used control in
  Phase 1 and it is not optional.
- A read-only list view of the pipeline is fine. The kanban board is not this WP.

**Don't.** No auth beyond a single shared secret on localhost — one operator, and it isn't
public yet. No pipeline drag-and-drop, no charts, no cost dashboard, no video player
(there are no videos yet). Those arrive when there's data to put in them.

**Acceptance.**
- You can go from `npm run discover hvac` to an approved, edited audit entirely in the
  browser.
- The API contains no business logic — every route is a call into services.

---

**Phase 1 is done when you have 10–15 HVAC audits you would genuinely be willing to send.**
If the findings aren't good enough, that *is* the finding, and it's far cheaper to learn
here than after building sending infrastructure. Stop and fix the audit before WP-7.

---

## Beyond Phase 1 — sketches, respec before building

### WP-7 — Video pipeline and job queue
Move the existing Remotion project (v1.1, currently outside the repo — see `MEMORY.md`)
into `packages/video`. Add a `jobs` table claimed with `SELECT ... FOR UPDATE SKIP LOCKED`,
a worker with heartbeat and backoff, and a `render_video` handler: narration → batch
render → upload → `videos` row → `audit_video` approval. Workers are capability-limited so
only render-capable boxes claim renders; the desktop is optional, never required.

### WP-8 — Video hosting and watch tracking
`videos.<domain>` on VPS2, nginx. Landing page at `/a/{token}`, unguessable token. Poster
frame with a play triangle for the email body. Tracking events: `open`, `play`,
`25/50/75/100`, `ended`. Hash IPs, never store raw. Watch-through is the cheapest
high-signal data point in the system.

### WP-9 — Outreach and reply (Phase 2)
Gmail API sending on the warmed domain. Follow-ups at +3d/+7d/+14d, distinct content,
cancelled on any reply. Reply classification and drafting into the approval queue. Bounces
and opt-outs into suppression. **Blocked on email infrastructure — see below.**

Three additions from `Outreach_Agent_SPEC.md` (see `docs/AGENT_COMPLIANCE.md`):
- **Cal.com booking detection**, so `engaged → booked` is an observed fact rather than a
  self-reported status. The spec asks for this explicitly.
- **Pace first touches at 2–4/day**, not a weekly dump. The follow-up cadence is already
  specified; the initial send spread is not.
- **Draft-only, never auto-send.** The spec names this as a decision to make explicitly
  before building. It is made: nothing auto-sends. Recorded here so it is not reopened.

### WP-10 — MCP server
Thin wrappers over `@growth-engine/core/services`, bearer-token auth, served so Hermes on
VPS2 can reach VPS1. Exposed: `run_discovery`, `build_audit`, `list_approvals`,
`get_pipeline`, `get_business`, `explain_score`, `get_costs`, `queue_outreach`,
`pause_agents`. **Never exposed:** `send_email`, `approve`, `delete_*`. Approval stays a
human action in the dashboard — that separation is the whole point. Every tool under 20
lines, calling one service function.

**This is the only way Hermes ever reaches the Growth Engine.** The VISION is explicit:
Hermes is a client that queues tasks and pulls results, never the thing storing the data,
so its own memory never fills with client and campaign records. Same relationship it
already has with the Cyph3r MCP server.

Also carries the **notification path** the Client Lifecycle spec asks for (§6): stalled
leads and churn-risk clients have to reach a person, not sit silently in a dashboard
nobody opens. Push through Hermes rather than building a second alerting system.

### WP-11 — Lifecycle, upsell, med spa (Phase 3)
Lifecycle sweeps, upsell rules against active clients, Vapi client-health ingestion
consumed, full dashboard (pipeline kanban, score calibration chart, cost, client health).
Med spa added **as config rows only** — if it needs code changes, the `verticals` table is
wrong, fix that instead.

### WP-12 — Deployment and ops
systemd units for api/worker/mcp with `Restart=on-failure`. nginx + certbot on both boxes.
Nightly `pg_dump` VPS1 → VPS2, 30-day retention, **plus a restore test you have actually
run once**. `.env` at `/etc/growth-engine/`, mode 0600. One-command deploy. CI running
`npm run typecheck` on push — cheap, and it catches the error class Claude Code produces
most often. No Kubernetes, no Swarm, no mesh; Compose is local-dev only.

### WP-13 — Owner name enrichment
CO Secretary of State match on name + address, cross-checked against the site's about
page. `owner_name_source` and `owner_name_confidence` on every result; **only `verified`
reaches the script.** No guessing from the business name, no inferring from review replies,
no LLM extraction without a source URL.

**Decide before building:** CO SoS has no clean public API. For 15–20 leads a week, manual
entry in the dashboard costs about ten minutes and is a legitimate answer. Do not build a
fragile scraper before the pipeline has proven it's worth automating.

### WP-14 — Spec compliance (do before WP-12)

Four things the agent specs ask for that the build either half-did or got wrong. All small,
all found by `docs/AGENT_COMPLIANCE.md`, and all cheaper to fix before deployment than
after.

- **Consume `regularOpeningHours` or drop it from the field mask.** It is requested on
  every Details call and read nowhere. Paying for a field we ignore breaks the cost rule in
  CLAUDE.md.

  *(Corrected during the build.* The first draft of this said hours would strengthen the
  after-hours inference by checking whether a review's timestamp fell outside them. That is
  wrong: a review's publish time is when someone sat down to write it, not when they
  called — someone who got voicemail at 9pm may well post about it at lunchtime the next
  day. Inferring call time from post time reads as rigour and is guesswork.

  What hours are actually for is **stopping a claim the audit cannot support.** "There's no
  after-hours call handling in place" said to a business whose listing reads *Open 24
  hours* is false, the owner knows it in three seconds, and every other finding in the
  video is now suspect.*)
- **Detect online booking.** `online_booking` is a declared `gap_types` entry on the seeded
  `hvac` row, so the audit may name a gap it cannot observe. Same shape as the existing
  chat-widget check, same file: look for Calendly, Acuity, Square Appointments, Booksy,
  Vagaro, Mindbody, Boulevard. Med spa needs it more than HVAC.
- **Queue borderline leads.** Scores between `reject_floor` and `qualify_threshold` stay at
  `discovered` with a comment saying they are worth a human glance, and nothing ever asks
  for one. Create the `borderline_lead` approval the kind already exists for.
- **Correct the stage order in the two agent specs.** `Client_Lifecycle_Agent_SPEC.md`
  and the VISION both list `Outreached → Audited`. The audit video *is* the first outreach
  touch, so `audited → outreached` is correct — as BUILD_SPEC §3.2 and the code have it.
  Fix the specs, not the code.

**Decide, don't build: review response rate.** The Audit spec asks for it in §2 and §3. The
Places API (New) `Review` resource has no owner-reply field, and owner responses are only
exposed through the Google Business Profile API, which requires owning the listing. It
cannot be read for a business we do not own. Either drop it from the spec or name a source.
Do not ship an approximation of it — a gap check that guesses is worse than one that is absent.

Same call on **page load speed** (Audit spec §2): low value against an AI receptionist
pitch, recommend dropping it from the spec.

### WP-15 — Account record, churn signals, and the rest of the upsell rules

The Client Lifecycle spec asks for an *account* record and the build only has a *sales*
record. That gap is why three-quarters of the Upsell spec cannot be implemented.

- **`billing_status` and `renewal_at` on `businesses`** (spec §4: package, start date,
  billing status, renewal/anniversary date). Manual entry is fine — do not wire a payment
  processor for this.
- **The two churn signals that need them**: cancellation request, failed payment. The
  third, reduced engagement, is built.
- **The three upsell rules that need them**: tenure milestone, renewal approaching,
  gone-quiet check-in. Only receptionist-only-past-tenure exists today.
- **Offer outcome tracking** — accepted / declined / no response, per offer. Today
  `approvals.status` records whether *we* chose to send an offer, not what the client said
  about it, and the Planner would read the one as the other. This is a distinct field.
- **Claude drafts the offer copy** (Upsell spec §3). It is string interpolation now. The
  usage numbers in it are real and must stay computed, not generated — same split as the
  audit, where Claude writes prose and never touches the arithmetic.
- **Average time-in-stage**, for the Planner's Cycle Review. Per-card `days_in_stage`
  exists; the stage-to-stage averages do not.

---

## Related, not code — start these now, they have clocks

**Email infrastructure.** Sending domain, Google Workspace, SPF/DKIM/DMARC, 2–4 week
inbox warmup. Blocks WP-9 entirely. The warmup clock can't be compressed, so start it
during WP-1, not when WP-9 comes up.

**Vertical benchmark research.** Six numbers per vertical with a citable source, then flip
`benchmarks_verified`. Blocks emitting any revenue range — which means it blocks sending a
single audit, even though it blocks no code. See `docs/VAPI_WARM_CALL_SCRIPT.md` for the
parallel constraint on voice.

**Suppression seed.** Existing clients and their local competitors, before the first
discovery run.

---

## Deferred deliberately

Planner agent (nothing to learn from until `outcomes` has rows), case study agent,
referral agent, Qdrant, billing, signup, plan tiers, RLS, multi-user auth, mobile app.
