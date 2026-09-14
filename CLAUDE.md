# Growth Engine

Internal multi-agent system for Growth Engine (AI receptionist / chatbot agency, the-target-market).
Runs the client lifecycle end to end: find local businesses → audit them from public signals →
generate a personalized video → outreach → track → upsell.

Subject to Change: Not a product. Internal use only. Do not add multi-tenancy, billing, or public signup.

**Read the local journals first if present.** `MEMORY.md` (beside the clone, gitignored —
never committed, it carries session state about real leads) records what actually exists right
now, which is much less than this file describes. `STATUS.md` is its one-screen summary —
build status, blockers, what's next — and MEMORY.md wins wherever they disagree. On a fresh
clone with no journals beside it, treat `docs/BUILD_SPEC.md` as the architecture and the
README as the entry point. Then `docs/BUILD_SPEC.md` for the architecture and
`docs/BUILD_PLAN.md` for the current work package. Don't infer the architecture from the
code — it's barely built.

Two workspaces, separate installs:
- root — the engine (Postgres, agents, orchestration). `npm i` at root.
- `packages/video` — the Remotion project. Runs on VPS B / the desktop render worker.

## Non-negotiables

These are the rules that get silently broken by reasonable-looking code. Enforce them at the
code level, not by convention.

1. **Nothing auto-sends to a real business.** Every outbound artifact — audit video, email,
   reply, upsell offer — lands in the approval queue and waits for a human. There is no
   `--yes` flag, no "trusted" bypass. If you're writing a send path, it takes an
   `approvalId` that must already be in `approved` state.

2. **Never invent an owner name.** `ownerName` is null unless verified from a CO Secretary of
   State filing or the business's own site. Null is correct and the script has a no-name
   fallback. A wrong name in a personalized audit destroys the entire premise.

3. **Revenue estimates are ranges, always with the method stated in the same sentence.**
   Never a single number. Never presented as measured fact about that business. This is both
   an honesty rule and a deceptive-advertising exposure.

4. **Review complaints are paraphrased, never quoted.** `findingText` is a summary of a
   pattern ("a few recent reviews mention trouble getting a callback"), not review text.

5. **Check the suppression list before any send.** Opt-outs, bounces, existing clients, their
   local competitors, cooldown windows. No agent may bypass it.

6. **No cold AI voice calls.** Vapi is warm-only — people who already replied or booked.
   Inbound receptionist for clients is fine. If a task implies cold outbound dialing, stop
   and flag it.

7. **Agents never call each other.** Read state → act → write state → emit event. The
   orchestrator dispatches. Direct agent-to-agent calls are a bug.

8. **Every agent action writes an `activities` row** with cost and duration. This is the
   dashboard's data source and the basis for all later tuning. An untracked action is a bug.

## Stack

TypeScript throughout. Postgres + Qdrant (SMC) for state. Hermes orchestrates.
Remotion for video. ElevenLabs for TTS. Google Places API (New) for discovery.
Gmail API for sending. Vapi webhooks for client health.

Two Hostinger VPSs:
- **VPS A** (KVM 2 — 2 vCPU / 8 GB): Postgres, Qdrant, Hermes, dashboard, agents
- **VPS B** (KVM 4 — 4 vCPU / 16 GB): Remotion renders, nginx, video landing pages

Render work never runs on VPS A. A 1080p render will starve Postgres.

## Conventions

- `place_id` is the canonical business key everywhere. Dedupe on it before spending API calls.
- A `place_id` starting `fixture:` is seeded test data. Every send path must refuse it —
  a fixture reaching a real inbox is the one bug that can't be walked back.
- Lifecycle `stage` is an enum with defined transitions (see `docs/BUILD_SPEC.md` §3.2).
  Never write a stage that isn't a legal transition from the current one.
- Vertical-specific values (ticket size, call volume, close rate, scoring weights, tone) live
  in the `verticals` table, never in code. Adding a vertical must be an INSERT.
- **Benchmarks are inherited at read time.** A workspace override created by
  `tune-vertical` snapshots benchmarks as they were that day; `getVertical()` fills them
  from the global row when the override has no `monthly_calls` of its own, so researching
  a vertical reaches every market. A market with its own numbers keeps them.
- Dead leads get `reapproach_after`, not deletion.
- Costs in `activities.cost_usd`, written by the agent that incurred them.
- Secrets from env only. Never commit a key, never log one.

## Money and safety guardrails

**These are the spec, not a description of existing code.** Check `MEMORY.md` (the local
journal, beside the clone) for which
are built. Every one lives in `packages/core`, below the adapter fork — never in a route
handler, a React component, or an MCP tool. Don't work around them; extend them if
they're wrong.

- `assertBudget()` before any metered work; `tracked()` wraps a unit of agent work and
  logs cost/duration whether it succeeds or throws.
- `makeDetailsLimiter()` caps Places Details calls per run.
- `verticals.benchmarks_verified` gates revenue claims. It is FALSE for both seeded rows
  on purpose — the audit agent must refuse to emit a range until each vertical's
  benchmarks are researched, sourced, and flipped to TRUE.
- `transitionStage()` is the only supported way to change `stage`. It validates the
  transition and writes `stage_transitions` in the same tx.
- `assertNotSuppressed()` / `filterSuppressedPlaceIds()` before contact or enrichment.
- `requireApproved(id, kind)` at the top of every send path.

## Places API cost discipline

Billed at the highest tier among requested fields, and review text lands in the top tier.
So: search first, filter and dedupe, *then* spend Details calls only on survivors. Always
use a field mask limited to what the scorer and audit actually consume. Quota caps are set
below the free monthly allowance — if you need a new field, flag the cost, don't just add it.

## Remotion pitfalls

The pipeline lives in `packages/video`. It is a **separate npm install** — deliberately
not a root workspace, so Remotion and Chromium never get hoisted onto VPS1.

- **Scene durations are derived from audio length, not hardcoded.** `calculateMetadata` in
  `src/Root.tsx` measures the six narration mp3s and sets scene frames. Do not reintroduce
  fixed scene timings — TTS length varies per business and the video will drift out of sync.
- Six separate mp3s per business (one per scene), not one continuous track.
- `staticFile()` paths use forward slashes on every platform.
- Props are passed via `--props=<file>`, never inline. Business names contain `&` and quotes.
- Renders are sequential; parallelism comes from `--concurrency` within a single render.
  On VPS B use 3. Higher thrashes RAM (~1.5–2 GB per Chromium instance).
- **No ElevenLabs credentials renders a silent video rather than failing.** Scene lengths
  fall back to the fixed defaults and the result is flagged `silent` all the way into the
  approval queue. That is how the pipeline is developed before TTS is paid for — a silent
  video is never sendable, and the flag is what stops one being sent by accident.

## Commands

Engine (root):
```bash
npm run migrate                 # apply db/migrations in order, idempotent
npm run discover hvac           # weekly discovery run, the-target-market
npm run discover medspa --radius 20000 --target 15
npm run worker                  # claims unrestricted jobs only
WORKER_CAPABILITIES=render npm run worker   # a render box
npm run web                     # public video host, landing pages at /a/{token}
npm run mcp                     # MCP server — how Hermes reaches this (needs MCP_TOKEN)
npm run sweep                   # lifecycle rules once; --upsell also proposes offers
npm run typecheck
```

**Three processes, three threat models.** `npm run api` is the operator's console;
`npm run web` is the prospect-facing video host; `npm run mcp` is the machine surface
Hermes calls. No MCP tool may approve, send, suppress, move a stage, or read a setting —
a test reads `packages/mcp/src/tools.ts` and fails if one does. Approval is a human
action in the dashboard, and that separation is the point.

`npm run api` and `npm run web` are **two different processes with two different threat
models**. The API is the operator's console — it can approve sends and it runs
unauthenticated on loopback. The web host faces the open internet and can only resolve
one unguessable token to one video. Never merge them, and never add an operator route to
`packages/web`.

Renders are dispatched by the worker, never called directly: approving an audit queues a
`render_video` job, and only a worker advertising the `render` capability claims it. A box
without that capability never renders, which is what keeps 1080p work off VPS A.

Video (`cd packages/video`, its own `npm i`):
```bash
npm run start                          # Remotion Studio, live preview
npm run voiceover data/businesses.json # narration only
npm run batch data/businesses.json     # narration + render per business
```

Config is env-only, via `.env` (see `.env.example`). Existing mp3s are reused unless
`--force` — TTS is metered.

## Build order

Phase 0 (data spine) → Phase 1 (discovery + audit, HVAC only, manual send) →
Phase 2 (sending + watch tracking) → Phase 3 (lifecycle + upsell + med spa) →
Phase 4 (planner). Don't build Phase 4 early; it has nothing to learn from yet.

Med spa is added as config rows only. If it needs code changes, the `verticals` table is
wrong — fix that instead.
