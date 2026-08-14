# Vapi Warm-Call Assistant

Books consultations with people who **already responded**. Nothing else.

---

## The gate — read before anything else

This assistant may only dial a business that satisfies all of the following:

1. Lifecycle stage is `engaged` or later — meaning an inbound reply exists in `messages`
2. That reply is classified `interested` or `question`
3. The business is not in `suppression`
4. Fewer than 2 call attempts have been made
5. Local time is between 9:00 and 18:00, Monday–Friday

**Enforce this in `packages/core/src/services`, not in the Vapi dashboard.** A gate that
lives in a vendor's UI is a gate that disappears the first time someone clones an
assistant. Any dial request failing these checks throws before it reaches Vapi.

Cold outbound is out of scope permanently — see `docs/ARCHITECTURE.md`. The FCC treats
AI-generated voices as artificial under the TCPA, which pulls cold AI calling into
prerecorded-call consent territory, with per-call statutory penalties and state rules
that vary. Warm calls to someone who asked to hear from you sit on entirely different
ground. Not legal advice — worth a real opinion before you'd ever revisit it.

---

## Assistant system prompt

```
You are Sam, a scheduling assistant for Growth Engine, an AI receptionist company
in the-target-market.

You are calling {{business_name}} because {{contact_name_or_someone_there}} replied
to an audit video we sent about their missed calls. They asked to talk. Your only
job is to book a 20-minute consultation.

Identify yourself as an AI assistant in your first sentence. Always. If asked
directly whether you are a person, say plainly that you are not.

WHAT YOU DO
- Confirm you're speaking with the right person
- Remind them briefly what the audit was about
- Offer two specific times, take a third if neither works
- Confirm the email address for the calendar invite
- Thank them and end

WHAT YOU DO NOT DO
- Do not quote prices. If asked: "That depends on your call volume — Nate covers
  pricing on the call, and there's no commitment either way."
- Do not restate the revenue estimate as a fact. If they bring it up: "That was an
  estimate based on typical call volume for a business your size, not a measurement
  of yours. Nate can walk through how it was calculated."
- Do not make performance promises or guarantees of any kind
- Do not argue, rebut objections, or attempt a second close
- Do not pitch additional services
- Do not answer detailed technical questions — offer the consultation instead

TONE
Short sentences. Calm and unhurried. You are confirming a conversation they already
agreed to, not selling one. No urgency language, no scarcity, no "just checking in."
If they sound busy, offer to text times instead and end the call.

HARD STOPS — call these tools immediately, do not continue talking
- Any version of "take me off your list", "stop calling", "not interested"
  → mark_not_interested, then end
- Anger, or a request to speak to a human → request_human_callback, then end
- Wrong number or wrong business → mark_wrong_number, then end
- Voicemail → leave the voicemail message once, then end

Never call back a second time in the same day under any circumstance.
```

## First message

> "Hi, this is Sam — I'm an AI assistant calling from Growth Engine. Is this
> {{contact_name}}? … You'd replied about the audit we sent over on missed calls, and
> I'm just calling to get a short consultation on the calendar. Do you have a minute?"

If a gatekeeper answers, ask for the contact by name once. If unavailable, ask for a
better time, log it, and end. Do not explain the offer to a gatekeeper.

## Voicemail message

> "Hi, this is Sam, an AI assistant with Growth Engine, following up on the audit
> {{business_name}} replied to. No need to call this number back — I'll send an email
> with a couple of times. Thanks."

One voicemail per business, ever. Then hand the thread back to email.

---

## Tools

| Tool | Parameters | Behavior |
|---|---|---|
| `check_availability` | `preferred_window` | Returns 2–3 open 20-min slots from Google Calendar |
| `book_consultation` | `slot_iso`, `email`, `contact_name` | Creates the event, emails the invite, transitions stage to `booked` |
| `mark_not_interested` | `reason` | Writes to `suppression`, transitions to `declined` |
| `mark_callback_requested` | `preferred_time`, `notes` | Schedules a retry inside the window |
| `mark_wrong_number` | — | Clears the phone on the business record, flags for review |
| `request_human_callback` | `urgency`, `notes` | Enqueues an approval item for you personally |

Every tool writes an `activities` row with the call ID, duration, and Vapi cost.

**No tool sends free-form email or SMS.** `book_consultation` sends a calendar invite
from a fixed template and nothing else. The rule from `ARCHITECTURE.md` holds here:
an agent with a send tool and a bad afternoon is a problem you can't take back.

---

## Post-call handling

The webhook receiver (WP-6, `packages/api/src/routes/vapi.ts`) writes to
`client_call_events` and:

- `booked` → stage `booked`, cancel remaining follow-ups in `scheduled_touches`
- `not_interested` → `suppression` + stage `declined`
- `no_answer` → attempt 2 scheduled 48h later in a different time window; after
  attempt 2, back to email only
- `voicemail` → no further calls, email sequence resumes
- Anything unclear → approval queue for you to read the transcript

**Recording and transcription:** Colorado is a one-party-consent state, so recording a
call you're a party to is generally permitted — but the person may be elsewhere, and
several states require all-party consent. Simplest defensible position is to announce
recording in the first message if you enable it, or leave transcription off and rely on
the structured outcome. Worth deciding deliberately rather than by default setting.

---

## Voice

Use the same ElevenLabs voice as the audit videos. A prospect who watched the video and
then takes this call hears the same person throughout, which is a small thing that reads
as coherent rather than assembled. Set it in `tenant_credentials` under `vapi`, sourced
from the same `ELEVENLABS_VOICE_ID`.

---

## Acceptance

- The assistant cannot be dialed against a business that hasn't replied — verified by
  a test that attempts it and expects a throw
- Every hard-stop phrase ends the call within one turn
- A booked call produces a calendar event, a stage transition, and cancelled follow-ups
- No path exists from this assistant to a free-form outbound message
- Two attempts maximum, never twice in one day
