# Agent specs vs. what is built

**WP-14 closed the four defects below on 2026-08-21** — opening hours, online booking,
borderline leads, and the stage-order error in two specs. They are left described here
rather than deleted, because the reasoning is what stops them coming back. Everything
still marked *Gap* is open and lives in WP-15 or a later WP.

Audit date **2026-08-21**, against the seven specs in `Growth_Engine_Build/Agents/`
(outside the repo). Read with `MEMORY.md` (the local journal, beside the clone) — that says what exists, this says whether what
exists matches what was asked for.

Verdicts are evidence-backed: every gap below was checked against code, not recalled.

---

## Summary

| Agent | Spec | Verdict |
|---|---|---|
| Lead Discovery | `Lead_Discovery_Agent_SPEC.md` | **Built to spec**, one half-finished item (borderline leads) |
| Audit | `Audit_Agent_SPEC.md` | **Mostly to spec**, 2 of 5 gap checks missing, 1 unobtainable |
| Content/Video | `Content_Video_Agent_SPEC.md` | **Fully to spec** |
| Outreach | `Outreach_Agent_SPEC.md` | **Not built** — WP-9, blocked on email infrastructure |
| Client Lifecycle | `Client_Lifecycle_Agent_SPEC.md` | **Partly built** — stage engine yes, account record no |
| Upsell/Retention | `Upsell_Agent_SPEC.md` | **Partly built** — 1 of 4 rules, offer copy is a template not Claude |
| Planner | `Planner_Agent_SPEC.md` | **Not built** — Phase 4, correctly deferred |

---

## Lead Discovery

Scoring weights match the spec exactly: recency 40, count fit 25 (peaking 20–45), rating
quality 20, website gap 15, output 0–100. Target definition, Places search → dedupe →
Details on survivors, website gap check, ranked batch sized to capacity — all present.

Two things beyond spec, both deliberate and recorded in the local `MEMORY.md` journal: site-age scoring, and
the disqualifying veto on rating quality (the spec asks that a business with recent 1–2
star complaints be caught; a 20% weighted deduction let one qualify at 77, so it became a
veto).

**~~Gap~~ — fixed in WP-14. Borderline leads are dropped on the floor.** `discovery.ts:194` leaves anything
between `reject_floor` and `qualify_threshold` at `discovered` with the comment *"borderline,
worth a human glance"*. Nothing ever asks for that glance: `borderline_lead` exists in
`APPROVAL_KINDS` and is created nowhere. Those leads sit at `discovered` forever. The
Discovery spec asks for the human glance explicitly, and BUILD_SPEC §8.1 lists the queue
item.

**Gap — verticals.** The spec names dentist, med spa, HVAC/plumbing, gym, salon,
chiropractor. Two are seeded. This is an INSERT per vertical plus benchmark research, not
code — which is the design working, not a defect.

---

## Audit

Range-not-a-number, method in the same sentence, paraphrase-never-quote, refusal until
benchmarks are verified, human review before send — all present and all tested.

The spec's §3 gap checklist has five items. Three are checked:

| Gap check | Status |
|---|---|
| AI receptionist / after-hours handling | detected from review text |
| Website chat / lead capture | `website-check.ts` |
| Mobile-friendly site | `website-check.ts` |
| **Online booking** | **not detected** |
| **Review response rate** | **not obtainable — see below** |

**~~Gap~~ — fixed in WP-14. `online_booking` was a declared gap type with no detector.** The seeded `hvac` row
lists it in `gap_types`, so the audit is allowed to name a gap it has no way to observe.
Detecting it is a website scan for the usual booking widgets (Calendly, Acuity, Square
Appointments, Booksy, Vagaro, Mindbody, Boulevard) — the same shape as the existing chat
widget check, in the same file. Med spa needs this more than HVAC does.

**Blocked — review response rate is not available from the Places API.** The Places API
(New) `Review` resource carries no owner-reply field; owner responses are only exposed
through the Google Business Profile API, which requires ownership of the listing. It cannot
be read for a business we do not own. This is a spec item that the chosen data source
cannot satisfy — it needs dropping from the spec, or a different source, not a fake
implementation.

**~~Defect~~ — fixed in WP-14. We paid for opening hours and never read them.** `regularOpeningHours` is in the
Details field mask (`places.ts:43`) and is consumed nowhere in the codebase. `afterHours` is
decided purely by a regex over review text (`findings.ts:141`). This breaks the repo's own
rule — *"Always use a field mask limited to what the scorer and audit actually consume"* —
and it is the more accurate signal of the two: a review saying "called in the evening" is
weaker evidence than that review's timestamp falling outside the hours Google publishes for
that business. Either consume it or drop it from the mask; paying for it and ignoring it is
the one option that is wrong either way.

**Still open — page load speed** (spec §2) is not measured. Low value against an AI receptionist
pitch; recommend dropping it from the spec rather than building it.

---

## Content/Video

Every stage the spec names is built: props from the Audit Agent matching `types.ts`, script
assembly, TTS, render with injected props, output path written back to the shared record
(`videos.url`), handoff to the next step as an `audit_video` approval.

The spec calls this "the most already-built of any agent in the roster — what's left is
wiring, not design." That reading was correct and the wiring is done.

One thing the spec did not anticipate and that was added deliberately: with no TTS
credentials a render degrades to silent on fallback timings and carries a `silent` flag to
the approval queue, rather than failing. That is what made the whole pipeline testable
before any API was paid for.

---

## Outreach

Not built. WP-9, blocked on email infrastructure (domain, Workspace, SPF/DKIM/DMARC, 2–4
week warmup). Nothing here is wrong; it is waiting on a clock that cannot be compressed.

Three spec items to carry into WP-9 that are **not** currently in `BUILD_SPEC`:

- **Cal.com booking detection.** The spec asks for it explicitly, "rather than relying on
  self-reported status". BUILD_SPEC §6.8 mentions a booking link but no integration.
  This is what makes `engaged → booked` an observed fact instead of a manual claim.
- **Pacing at 2–4/day**, not a weekly dump. BUILD_SPEC has the +3/+7/+14 follow-up cadence
  but nothing about spreading first touches.
- **Send vs. draft-only is called out in the spec as a decision to make explicitly before
  building.** It is already made and it is not negotiable here: nothing auto-sends. Worth
  recording in the spec so it is not re-litigated.

---

## Client Lifecycle

Built: the stage machine, transition validation, `stage_transitions` history, stalled-lead
flagging, the sweep, and stage-count reporting for the Planner (`getFunnel`).

**Gap — there is no account record.** Spec §4 asks for package, start date, **billing
status**, and **renewal/anniversary date**. `businesses` has `plan`, `client_since` and
`mrr`; there is no billing status and no renewal date column. Nothing can therefore fire
the spec's "renewal approaching" upsell rule, or its failed-payment churn signal.

**Gap — churn detection covers one of three signals.** Built: a long stretch of reduced
engagement (call-volume collapse). Not built: cancellation request, failed payment. Both
need the billing fields above.

**Gap — nothing notifies.** Spec §6 asks for "a notification path (e.g. via Hermes) for
anything flagged as stalled or at churn risk, so it reaches you rather than sitting
silently in a dashboard nobody checks." Stalled and churn-risk leads currently sit silently
in a dashboard. This depends on the MCP server (WP-10).

**Gap — average time-in-stage** is not computed. Per-card `days_in_stage` exists; the
spec's stage-to-stage averages for the Planner do not.

**~~Doc defect~~ — corrected in WP-14. The stage order in the spec was wrong.** Both this spec and the VISION list
`Discovered → Qualified → Outreached → Audited → Engaged`. The Audit Agent spec's whole
premise is that the audit video *is* the first outreach touch, which makes `audited` come
before `outreached` — which is what `BUILD_SPEC` §3.2 and the code do. The two agent specs
should be corrected to match; the code is right.

---

## Upsell/Retention

Built: segmentation by package and tenure, one opportunity rule, a mandatory human review
checkpoint, and offer evidence drawn from the client's own Vapi usage.

**Gap — one rule of four.** Built: receptionist-only past a tenure threshold. Not built:
tenure milestone, renewal approaching (needs the renewal date above), and the
gone-quiet check-in. The single rule was a deliberate call — with no clients there is
nothing to tune the others against — but it is a gap against the spec and should be named
as one rather than left implicit.

**Gap — the offer copy is a template, not Claude.** Spec: "Claude for offer drafting."
`upsell.ts` builds `talkingPoint` by string interpolation. The numbers in it are real and
that is the important half, but the drafting the spec asks for is not there.

**Gap — offer outcomes are not tracked.** Spec §6 wants accepted/declined/no-response fed
back to the Planner. `approvals.status` records whether *we* chose to send an offer, not
what the client said about it. As it stands the Planner would read approval decisions as if
they were client responses, which is the wrong signal entirely.

**Not built, correctly:** reuse of the Content/Video agent for offer videos, and sending
through the Outreach agent's mechanism — both wait on WP-9.

---

## Planner

Not built. Phase 4. The spec says to build it last because it needs the other agents'
outcome data to reason about, and that is right — the `outcomes` view exists and is
currently almost entirely null.

Worth noting now, because it is cheap now and expensive later: the Planner's Cycle Review
reads *outcomes*, and two of its inputs do not yet exist in a usable form — upsell offer
outcomes (above) and reply sentiment (WP-9). Everything else it needs is already being
recorded.
