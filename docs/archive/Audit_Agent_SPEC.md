# Growth Engine — Audit Agent Spec

Goal: an agent that pulls public signals on a target business, scores what it's missing (AI receptionist, chatbot, review responsiveness, etc.), estimates the revenue impact, and generates a short personalized video walking the owner through the findings — used as the first outreach touch instead of a cold pitch.

## Why this works better than the current outreach templates

A cold message saying "you're losing money on missed calls" is a claim. A 2-3 minute video that shows *their actual business* — their real reviews, their real hours, a specific finding — is evidence. It also reframes the ask: the owner isn't being sold to, they're being handed something that's already finished and free. That's a much lower-friction first touch than anything in the current template set.

## Pipeline stages

### 1. Business Intake
Input: business name + location (pulled from the same outreach list already feeding the tracker — no separate list-building needed).

### 2. Data Collection (public signals only)
- **Google Business Profile:** hours, review count, average rating, how recently they've responded to reviews (or whether they respond at all)
- **Website scan:** does it have a chat widget already? Contact form only, or a phone number as the only CTA? Mobile-friendly? Page load speed?
- **Review text scan:** search review text for specific complaint patterns — "never called back," "couldn't get through," "left a message, no response," "no one answered." These are the strongest evidence in the whole audit, because it's the business's own customers describing the exact problem you're about to solve. (Paraphrase these in the video rather than quoting directly — keeps it accurate without lifting someone else's review word-for-word.)

**Use official APIs where they exist** (Google Places API / Google Business Profile API) rather than unofficial scraping — cleaner data, and avoids ToS problems with Google directly.

### 3. Gap Scoring
Simple checklist, each item present/absent:
- [ ] AI receptionist or after-hours call handling
- [ ] Website chat/lead capture
- [ ] Online booking
- [ ] Review response rate (below/above a reasonable threshold, e.g. responds to <50% of reviews)
- [ ] Mobile-friendly site

### 4. Revenue Impact Estimate — the part to be most careful with
Build this as a **range, not a fake-precise number**. "$800–$1,800/month" reads as an honest estimate; "$1,247.33/month" reads as fabricated precision about data you don't actually have.

Model: `estimated missed calls/month × close rate × average ticket for that vertical`, using published industry benchmarks per vertical (dentist, HVAC, med spa, gym each have different call volume and ticket size norms). State the assumption in the video itself ("based on typical call volume for a business your size") rather than presenting it as verified fact about them specifically.

**Compliance note — not legal advice, but worth flagging:** making specific dollar-loss claims about a business to induce a sale can run into deceptive-advertising rules if the claim is unsubstantiated or misleadingly precise. The range format plus a stated methodology is both more honest and safer than a hard number presented as fact.

### 5. Script Generation
Claude generates a short script per business, structured as:
1. Open with the specific finding (e.g., "I noticed a few recent reviews mention trouble getting a callback")
2. State the gap plainly (no AI system currently handling after-hours calls)
3. Give the estimated range and how it was calculated
4. Close with a soft, no-pressure offer — "happy to show you how this would work for [Business Name] specifically if useful"

### 6. Video Rendering
This is exactly what your Remotion setup is good for — a template composition with the business name, a couple of real data points (review count, the missed-call finding), and the revenue range dropped in as dynamic data per business, paired with a TTS voiceover of the generated script. 2-3 minutes, one template, swap the data per business.

### 7. Human review checkpoint (same principle as the grant agent spec)
Review each video before sending — check the finding is accurate and the estimate range is defensible — before it goes out. A wrong or embarrassing claim about a specific business (wrong owner name, misread review, inflated number) undermines the whole "we did our homework" pitch this is built on. Given the volume (matching your ~15-20 outreach touches/week, not a mass-blast), a quick review per video is realistic to actually do.

### 8. Delivery
Video link becomes the first outreach touch — replaces the current cold templates for businesses that get audited, logged in the same Outreach Log tab as everything else.

## What this needs technically
- Google Places/Business Profile API access
- Simple web scraper for the target's own site (chat widget detection, mobile check)
- Claude for review-text pattern scanning + script generation
- Remotion template with data-injection points (business name, finding, range, voiceover)
- TTS (ElevenLabs or similar) for narration
- Manual review step before send — no auto-send

## Scale
Match this to your actual outreach volume (~15-20/week per the existing marketing plan) rather than trying to mass-produce hundreds — the value of this whole approach is that each one is accurate and specific. A wrong "audit" sent to a business is worse than no audit at all.

## Status
Spec only. Natural build order once ready: prototype the data collection + scoring for one vertical first (reuse whichever vertical your existing chatbot demo already covers — dentist or HVAC), prove the finding-to-video pipeline works end to end, then generalize.
