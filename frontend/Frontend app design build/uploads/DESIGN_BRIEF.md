# Growth Engine — Design Brief

For Claude Design. Hand over this whole file.

---

## What this is

A customer-acquisition command center for Growth Engine, a one-person AI receptionist
agency in the-target-market. The operator opens it every morning, clears a queue of
audits and messages awaiting approval, and watches leads move through a pipeline.

**Audience: one person. Daily. For years.** Not a landing page, not a demo, not a
product tour. Design for the hundredth session, not the first.

That framing drives every decision below.

---

## The core tension, and how to resolve it

The direction asked for is glass panels, a color-fading background, 3D scroll, and
animation. That language is beautiful and it is also the language of marketing sites —
where a visitor stays ninety seconds and never returns. Applied uniformly to a tool
someone works in daily, it becomes friction: dense data over a moving gradient is hard
to read, and an animation you love on day one you resent on day forty.

So don't apply it uniformly. **Split the aesthetic by surface.**

**Ambient surfaces — full expression.** Sign-in, the overview screen, empty states,
the cost and performance views, page shell and navigation. These are glanced at, not
worked in. Give them the mesh gradient, the glass, the depth, the motion.

**Working surfaces — calm and dense.** Approval queue, pipeline board, activity log,
business detail. These get the same palette and the same type, but flat panels, high
contrast, hairline borders, and motion only where it communicates state. The
gradient continues underneath at low intensity so the app still feels like one thing.

The visual identity lives in the shell, the palette, the type, and one signature
element. Not in decorating every row of a data table.

---

## Palette

Two corrections to the requested colors, both technical.

**Blue and yellow are near-complementary.** Interpolated directly in a gradient they
pass through olive and gray — the muddy band you see in bad mesh gradients. Route the
gradient through the purple instead (blue → violet → light purple), and let yellow do
its work as an accent rather than a background stop. You still get all three colors;
they just stop fighting.

**Reuse the existing brand palette.** The audit videos this system sends out use navy
`#16213A`, amber `#FFB648`, and mint `#7FE3C6`. A prospect watches that video, books a
call, becomes a client. Carrying amber and mint into the dashboard means the tool and
the artifact it produces look like the same company. That's free coherence.

```
--void        #070B18   page base, near-black with blue in it
--ink         #16213A   panel base (from the video palette)
--signal      #2B5FE3   gradient stop 1 — blue
--violet      #7B5CFF   gradient stop 2 — the bridge
--lilac       #B98CFF   gradient stop 3 — light purple
--amber       #FFB648   accent, CTAs, focus, the requested yellow
--mint        #7FE3C6   positive state: approved, healthy, booked
--paper       #F5F3EC   primary text
--slate       #8A93A6   secondary text
```

Semantics: amber is the only call-to-action color, so it always means "you can act on
this." Mint means approved or healthy. Reject and churn-risk use a desaturated rose
(`#E86A7C`) — never pure red, which reads as system error rather than human decision.

**Background.** Three or four soft radial blobs in signal/violet/lilac over `--void`,
heavily blurred, drifting slowly. Add a fine grain overlay (2–3% opacity noise) —
without it, large gradients band visibly on cheap monitors and the glass has nothing
to refract.

---

## Typography

Avoid Inter. It's the default in every AI-generated dashboard and it reads as one.

- **Display** — `Archivo Expanded`, 500/600. Wide, technical, confident. Used only for
  page titles, key numbers, and the sign-in mark. Its width is the personality.
- **Body / UI** — `Instrument Sans`, 400/500. Quiet, legible at 13–15px, doesn't
  compete.
- **Data** — `JetBrains Mono`, 400/500. Scores, currency, place IDs, timestamps,
  durations. Anything that should align in a column or be recognized as a machine
  value.

All three are on Google Fonts.

Scale: 11 / 13 / 15 / 18 / 24 / 40. Two weights per face maximum. Sentence case
everywhere — no ALL CAPS labels except the mono eyebrow labels on stat blocks, where
letterspacing does the work.

---

## Signature element — the score arc

The one thing this interface should be remembered by.

Every lead carries a 0–100 discovery score built from four weighted components:
recency 40%, review-count fit 25%, rating quality 20%, website gap 15%. Render it as a
**segmented arc** where each segment's *angular width* is its weight and its *fill*
is its earned points. The number sits in the center in Archivo.

One glance gives you the score and the reason for it. A lead scoring 71 on strong
recency reads completely differently from a lead scoring 71 on website gap alone, and
the arc shows that difference without a tooltip.

This is the right signature because the entire product is a claim about defensible
scoring. Make the visual encode the argument. It appears on lead cards, approval
items, board cards, and the business detail header — the same shape at three sizes.

Faint echo of the range bar in the audit videos. Keep that relationship visible.

---

## Glass, done properly

Glass over flat color is just a translucent rectangle. It only reads as glass when
there's something behind it worth refracting — hence the mesh and the grain.

```
background: rgba(22, 33, 58, 0.55);
backdrop-filter: blur(24px) saturate(140%);
border: 1px solid rgba(255, 255, 255, 0.09);
border-top-color: rgba(255, 255, 255, 0.16);   /* light from above */
border-radius: 16px;
```

The asymmetric border is what sells it — real glass catches light on its top edge.

**Hard performance ceiling: no more than six `backdrop-filter` surfaces on screen at
once.** It's a genuinely expensive compositing operation and it's the fastest way to
make a dashboard feel sluggish. On the pipeline board, the *columns* are glass and the
*cards inside them* are flat with hairline borders. On the approval queue, the panel
is glass and the rows are not.

---

## Motion

Every rule here is subordinate to one: `prefers-reduced-motion: reduce` disables
ambient drift, parallax, and all decorative transitions. Non-negotiable.

**Ambient.** Gradient blobs drift on 40–70 second loops, offset so the pattern never
visibly repeats. Slow enough to be subliminal.

**3D and scroll depth — ambient surfaces only.** On sign-in and overview, layers
translate on Z at different rates as content scrolls, with a slight blur on the far
layer. Small amounts: 20–40px of differential, not a rollercoaster.

**Never on working surfaces.** No parallax on the board or the queue. No scroll-jacking
anywhere in the app — it breaks keyboard navigation and it makes long lists miserable.

**Micro-interactions.** 120–180ms, `cubic-bezier(0.2, 0, 0, 1)`. Hover lifts a card 2px
and brightens its top border. Focus is a 2px amber ring, always visible, never removed.

**The one orchestrated moment:** approving or rejecting an item in the queue. The card
exits with a directional wipe — right and mint for approve, left and rose for reject —
while the queue count decrements and the next card rises into place. That action
happens dozens of times a week and is the emotional center of the tool. Make it
satisfying and make it fast. 200ms, not 600.

**Page load:** content appears. No staggered fade-in cascade on a tool someone opens
fifteen times a day.

---

## Layout

Persistent left rail, 68px collapsed to icons, expanding on hover to 220px with
labels. Rail is glass and sits above the gradient.

Top bar carries three things and nothing else: the **budget meter** (spend against the
weekly ceiling, turning amber past 80%), the **pending approvals count**, and the
**kill switch** — a single control that halts all agents. The kill switch should be
findable in one second by someone who is worried. Don't bury it in settings, and don't
style it as an emergency-red panic button either; it's a normal control that happens
to matter.

Content area max-width 1440px, centered, 24px gutters.

---

## Screens, in build order

**1. Approval queue — the default landing screen.** One item at a time, large, with
the evidence beside it. An audit shows the finding, the review text it came from, the
revenue range and the inputs that produced it. Approve and Reject are large and far
apart — accidental approval sends a wrong claim to a real business. Rejection requires
a one-word reason before the button enables. Empty state is the reward: "Queue clear."

**2. Pipeline board.** Kanban by lifecycle stage. Glass columns, flat cards, score arc
on each. Stale cards get a thin amber left edge. Drag to override stage manually,
always allowed.

**3. Agent activity.** Run log, monospace, dense. Live rows for what's executing now.

**4. Performance.** The one chart that matters: conversion rate bucketed by discovery
score. If that line is flat, the scoring weights are wrong. Give it the whole width.

**5. Client health. 6. Cost and budget.**

---

## Voice

Sentence case, active voice, no exclamation marks. Buttons say exactly what happens:
"Approve and queue for send," not "Confirm."

Errors say what broke and what to do, without apologizing. Empty states are
invitations, not apologies — "No leads qualified this week. Widen the radius or check
the scoring weights," not "Nothing here yet."

Never call a business a "target." They're leads and clients.

---

## Quality floor

Keyboard navigable end to end, with visible focus. Reduced motion respected. Legible
at 1280px wide. Every text color passing 4.5:1 against the glass panel it sits on —
check this specifically for `--slate` on glass, which is where it will fail.

---

## What to avoid

Neon glow and cyberpunk edge-lighting — this is a business tool, not a synthwave
album. Purely decorative 3D objects. Animated counters that tick up on load. Skeleton
loaders that shimmer longer than the actual fetch. Icons in every row. More than one
accent color competing for the same click.

Chanel's rule applies: build the whole thing, then remove one accessory.
