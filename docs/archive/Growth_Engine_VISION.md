# Growth Engine Growth Engine — Vision Spec
### Internal tool. Not a product yet — see Status at bottom before treating this as anything else.

## What this actually is

Every agent we've spec'd so far (Lead Discovery, Audit, Voice/Savannah) plus the CRM-style tracker and the video pipeline are currently separate pieces you're stitching together by hand. This is the spec for bringing them into one environment: a multi-agent pipeline with a planning agent on top, running the full client lifecycle from "found this business" to "actively retained, being upsold" — for Growth Engine's own use first.

## Where this actually sits

This isn't a new system built from nothing — it's the marketing/growth module of the agentic OS you've already built. Hermes is already the orchestrator tying your tools together; SMC (the Postgres + Qdrant + LangGraph memory architecture you built earlier) is already the right backing store for exactly this kind of multi-agent state — client records, campaign history, agent outputs. The realistic build path is "extend what exists," not "start a fourth system."

## The agent roster

**Planner (orchestrator)**
Sits on top, decides the weekly plan: how many new leads to pursue (matched to real capacity, not unlimited), which campaign/offer is currently active, which existing clients look upsell-ready this week. Delegates to the agents below, reads their results back, adjusts the next cycle based on what actually worked — this is what makes campaigns improve over time instead of staying static.

Needs a standing research habit — periodic search on current AI-agency marketing tactics, competitor offers, what's working in the space — so its suggestions don't go stale. This is the piece that "stays up to date," and it should feed the Planner's own campaign ideation, not operate as a separate report nobody reads.

**Lead Discovery Agent** *(already spec'd)*
Finds and ranks businesses by health/momentum, not just existence.

**Audit Agent** *(already spec'd)*
Builds the specific case (finding + revenue estimate + video) per qualified lead.

**Outreach/Sequencing Agent**
Owns what the current Outreach Tracker does manually — logs every touch, tracks follow-up timing, moves a lead through pipeline stages. Should absorb the tracker's existing Summary/MRR logic rather than duplicate it.

**Client Lifecycle Agent**
Owns the pipeline stages once someone's a lead (see Data Model below) — tracks where every business currently sits, flags what stage-appropriate action is due.

**Upsell/Retention Agent**
Looks at the active client base specifically — who's been on the receptionist-only plan for N months without the website bundle, who's approaching a renewal point, who hasn't been contacted in a while — and proposes specific offers per client or segment, the same way you're already thinking about running the September promo, just systematized and ongoing instead of one-off.

**Content/Video Agent**
Owns the Remotion rendering pipeline — audit videos now, potentially ongoing client-facing or prospect-facing content later.

## Data model — client lifecycle stages

A single pipeline every lead/client moves through, replacing the current flat "Status" column with actual stages:

```
Discovered → Qualified → Outreached → Audited → Engaged
  → Consultation Booked → Proposal → Client (Active)
  → Upsell Targeted → Expanded
  (branch at any point: Churn Risk → Churned)
```

Every agent above reads and writes against this shared record rather than keeping its own separate list — this is the actual fix for the fragmentation problem you felt.

## How a cycle works (weekly, roughly)

1. Planner reviews last week's outcomes (close rate, which finding types landed, which promo performed) and sets this week's targets
2. Discovery Agent surfaces this week's ranked batch, sized to capacity
3. Audit Agent builds the case + video for each
4. Outreach Agent sends, logs, tracks follow-ups
5. Client Lifecycle Agent updates stage as responses come in
6. Upsell Agent runs against the existing client base in parallel, independent of new-lead volume
7. Everything logs back to the shared record; Planner reads it next cycle

## Technical direction

- **Backing store:** SMC (Postgres + Qdrant + LangGraph) — reuse, don't rebuild
- **Orchestration:** Hermes, extended rather than replaced
- **Outputs saved locally/on-device** per your requirement — videos, scripts, campaign plans land in your filesystem, not locked in a hosted-only tool
- **Interface:** whatever your Hermes dashboard already is, extended with the client-lifecycle view — not a new UI framework to learn

## Before this becomes a product (not now — a later decision)

You already know this instinct is right, you named it yourself with the Grant Agent: dogfood before selling. Concrete signal to watch for, not a deadline to hit: Growth Engine closes and retains real clients using this system, and you can point to specific cycles where the Planner's adjustment actually improved a following week's results. That's the point where "I built a tool that works" becomes a claim you can back up to another agency owner, instead of a hypothesis.

## Status
**Active build target, internal use only.** Not backlogged like the Grant Agent — this is meant to actually get used. Productization is an explicit later decision, not a current goal.
