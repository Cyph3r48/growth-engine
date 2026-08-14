# Growth Engine — Audit Video Script Template
### ~2:20 runtime. Fill placeholders per business, review before sending.

Tone rules for whoever/whatever fills this in (Claude, when generating per business):
- Paraphrase review complaints — never quote a review verbatim
- State the revenue estimate as a range with the methodology named in the same breath — never a bare number
- No urgency language, no "act now" — the value is the finding, not pressure
- Keep sentences short — this is spoken, not read

---

## SCENE 1 — Hook (0:00–0:12)
**On screen:** "An audit for {{business_name}}"
**Voiceover:**
> "Hey — I put together a quick audit of {{business_name}}. Took about ten minutes, and I think you'll find it useful. No pitch here, just what I found."

---

## SCENE 2 — What this is (0:12–0:22)
**On screen:** Growth Engine mark + "Free audit · No obligation"
**Voiceover:**
> "I look at local {{vertical}} businesses and check for a few specific gaps that usually cost real money. Here's what I found for you."

---

## SCENE 3 — The finding (0:22–0:50)
**On screen:** Review stat badges ({{review_count}} reviews · {{rating}}★)
**Voiceover:**
> "You've got {{review_count}} reviews at {{rating}} stars — solid reputation. But {{finding_text}}."

*({{finding_text}} = paraphrased pattern, e.g. "a few recent reviews mention trouble getting a callback" — never a direct quote)*

---

## SCENE 4 — The gap (0:50–1:20)
**On screen:** Checklist visual, gap item highlighted
**Voiceover:**
> "Right now, {{gap_text}}. That means anyone who calls outside business hours — or when the phone's already busy — is going to voicemail, or just hanging up."

*({{gap_text}} = e.g. "there's no after-hours call handling in place")*

---

## SCENE 5 — The estimate (1:20–1:55)
**On screen:** Range visual — "${{revenue_low}}–${{revenue_high}}/month"
**Voiceover:**
> "Based on typical call volume for a {{vertical}} business your size, that gap is worth somewhere between ${{revenue_low}} and ${{revenue_high}} a month in missed business. That's an estimate, not a guarantee — but it's a real range worth knowing."

---

## SCENE 6 — Close (1:55–2:20)
**On screen:** "{{cta_text}}" + contact info
**Voiceover:**
> "If it's useful, happy to show you exactly how this would work for {{business_name}} — no pressure either way. Thanks for the ten minutes."

*({{cta_text}} = e.g. "Want to see it in action?")*

---

## Data fields required to generate this script

| Field | Source | Example |
|---|---|---|
| `business_name` | Business intake | "Bright Smile Dental" |
| `vertical` | Business intake | "dental" |
| `review_count` | Google Business Profile | 47 |
| `rating` | Google Business Profile | 4.6 |
| `finding_text` | Review text scan, paraphrased | "a few recent reviews mention trouble getting a callback" |
| `gap_text` | Gap scoring checklist | "there's no after-hours call handling in place" |
| `revenue_low` / `revenue_high` | Revenue impact model | 800 / 1800 |
| `cta_text` | Fixed or lightly varied | "Want to see it in action?" |
