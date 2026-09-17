/**
 * Claude — script generation for the audit video.
 *
 * Scope is deliberately narrow. Claude is **not** asked whether a finding exists (the
 * deterministic detector in lib/findings.ts decides that, for free, before a token is
 * spent) and it is **not** asked to write the revenue sentence (lib/revenue.ts builds
 * that, so the range and its method can never drift apart). Claude writes prose for
 * five scenes and polishes one paraphrase. That's it.
 *
 * Without an API key the same shape is produced from the template. The result is marked
 * `generator: 'offline-template'` in the audit's evidence so a human reviewing the queue
 * can see which path produced it.
 */
import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';
import { getSetting } from '../settings.js';
import type { FindingType } from '../lib/findings.js';

/** Default when Settings doesn't name one. */
const DEFAULT_MODEL = 'claude-opus-5';

/** claude-opus-5: $5 / $25 per million. Cache reads ~0.1x, writes ~1.25x. */
const PRICE_PER_TOKEN = {
  input: 5 / 1_000_000,
  output: 25 / 1_000_000,
  cacheRead: 0.5 / 1_000_000,
  cacheWrite: 6.25 / 1_000_000,
} as const;

export interface ScriptInput {
  businessName: string;
  verticalName: string;
  reviewCount: number | null;
  rating: number | null;
  findingType: FindingType;
  /** The deterministic paraphrase. Claude may polish the wording, never the claim. */
  findingSummary: string;
  gapText: string;
  /** Built by lib/revenue.ts. Rendered verbatim — Claude never sees a number to restate. */
  revenueStatement: string;
  /** Only when verified. Null means the script uses the no-name opening. */
  ownerName: string | null;
  toneNotes: string | null;
}

export interface SceneCopy {
  onScreen: string;
  voiceover: string;
}

export interface ScriptOutput {
  findingText: string;
  gapText: string;
  ctaText: string;
  scenes: Record<'hook' | 'intro' | 'finding' | 'gap' | 'revenue' | 'close', SceneCopy>;
  generator: 'claude' | 'ollama' | 'offline-template';
  costUsd: number;
  tokens: number;
  /** Set when an LLM was configured but unusable — carries the API's own message. */
  fallbackReason?: string;
}

const SYSTEM = `You write short audit videos that a local-business owner will watch once, on a phone, without being sold to.

The finding, the gap, and the revenue range are given to you and are already verified. Your job is wording, not judgement. Never introduce a claim, number, statistic, or detail that isn't in the input.

Rules that matter more than style:
- Paraphrase the review pattern. Never quote a review, and never imply you are quoting one.
- Never invent an owner's name, a competitor, a timeframe, or a dollar figure.
- No urgency, no scarcity, no "act now". The finding is the value.
- Short sentences. This is spoken aloud, not read.
- Warm and direct, like a person who spent ten minutes looking and thought it was worth passing on.`;

/** The JSON Schema the response is constrained to. Structured outputs, not a prefill. */
const SCHEMA = {
  type: 'object',
  properties: {
    findingText: {
      type: 'string',
      description:
        'The review pattern, paraphrased for the voiceover. A summary of what several reviews suggest — never a quoted or near-quoted sentence.',
    },
    gapText: {
      type: 'string',
      description: 'The gap, stated plainly, e.g. "there\'s no after-hours call handling in place".',
    },
    ctaText: { type: 'string', description: 'A short, low-pressure closing line for the screen.' },
    scenes: {
      type: 'object',
      properties: Object.fromEntries(
        ['hook', 'intro', 'finding', 'gap', 'close'].map((key) => [
          key,
          {
            type: 'object',
            properties: {
              onScreen: { type: 'string' },
              voiceover: { type: 'string' },
            },
            required: ['onScreen', 'voiceover'],
            additionalProperties: false,
          },
        ]),
      ),
      required: ['hook', 'intro', 'finding', 'gap', 'close'],
      additionalProperties: false,
    },
  },
  required: ['findingText', 'gapText', 'ctaText', 'scenes'],
  additionalProperties: false,
} as const;

export async function llmConfigured(): Promise<boolean> {
  const provider = (await getSetting('LLM_PROVIDER')) ?? 'anthropic';

  // Ollama Cloud's flash tier is free and the key is an explicit opt-in, so it works
  // from inside FIXTURE_MODE: wording five scenes for a fixture business spends
  // nothing and sends nothing. Anthropic stays fixture-gated — it costs money, and a
  // test run must never touch a metered API.
  if (provider === 'ollama') return Boolean(await getSetting('OLLAMA_API_KEY'));

  if (config.fixtureMode) return false;
  return Boolean(await getSetting('ANTHROPIC_API_KEY'));
}

export async function generateScript(input: ScriptInput): Promise<ScriptOutput> {
  if (!(await llmConfigured())) return offlineScript(input);

  const provider = (await getSetting('LLM_PROVIDER')) ?? 'anthropic';
  if (provider !== 'anthropic' && provider !== 'ollama') {
    throw new Error(
      `Provider "${provider}" is configured but only "anthropic" and "ollama" are ` +
        `implemented. The audit's whole contract — structured scene output, the paraphrase ` +
        `rule, the refusal handling — is written against those two APIs.`,
    );
  }

  try {
    return provider === 'ollama' ? await generateWithOllama(input) : await generateWithClaude(input);
  } catch (err) {
    // A refusal is a judgement about this specific script and has to surface — falling
    // back would quietly send copy a model declined to write.
    if (err instanceof Error && /declined to write/.test(err.message)) throw err;

    // Everything else — no credit, rate limit, overload, malformed output, network —
    // is about the account or the service, not this audit. Degrade to the template with
    // the real reason attached: a reviewable draft beats an empty queue, as long as
    // nobody can mistake it for finished copy.
    const reason = err instanceof Error ? err.message.split('\n')[0] : String(err);
    const fallback = offlineScript(input);
    return { ...fallback, fallbackReason: reason };
  }
}

async function generateWithClaude(input: ScriptInput): Promise<ScriptOutput> {
  const apiKey = await getSetting('ANTHROPIC_API_KEY');
  const model = (await getSetting('ANTHROPIC_MODEL')) ?? DEFAULT_MODEL;
  const client = new Anthropic({ apiKey: apiKey! });

  const response = await client.messages.create({
    model,
    max_tokens: 4000,
    system: SYSTEM,
    output_config: {
      effort: 'medium',
      format: { type: 'json_schema', schema: SCHEMA },
    },
    messages: [{ role: 'user', content: userPrompt(input) }],
  });

  if (response.stop_reason === 'refusal') {
    throw new Error(`Claude declined to write this script: ${response.stop_details?.explanation ?? 'no reason given'}`);
  }

  const text = response.content.find((b) => b.type === 'text');
  if (!text || text.type !== 'text') throw new Error('Claude returned no text block');

  const usage = response.usage;
  const costUsd =
    usage.input_tokens * PRICE_PER_TOKEN.input +
    usage.output_tokens * PRICE_PER_TOKEN.output +
    (usage.cache_read_input_tokens ?? 0) * PRICE_PER_TOKEN.cacheRead +
    (usage.cache_creation_input_tokens ?? 0) * PRICE_PER_TOKEN.cacheWrite;

  return toScriptOutput(JSON.parse(text.text), input, 'claude', costUsd, usage.input_tokens + usage.output_tokens);
}

/**
 * Ollama Cloud, OpenAI-compatible: https://ollama.com/v1/chat/completions. No SDK —
 * one fetch, so no new dependency and nothing hoisted toward VPS1.
 *
 * The flash tier is free, so there is no price map: cost is honestly 0 and tokens are
 * still recorded, because tuning later wants to know how much a script costs in tokens
 * even when it costs nothing in dollars.
 */
const OLLAMA_BASE = 'https://ollama.com/v1';
/** Default when Settings doesn't name one. The :cloud suffix is only for the local client. */
const DEFAULT_OLLAMA_MODEL = 'glm-5.3-flash';
/**
 * The Ollama models known to sit on the free tier. FIXTURE_MODE refuses anything else
 * before the call: "a test run must never touch a metered API" is an invariant, and
 * OLLAMA_MODEL is free-form text anyone can point at a metered endpoint.
 */
const OLLAMA_FREE_TIER = [DEFAULT_OLLAMA_MODEL];

async function generateWithOllama(input: ScriptInput): Promise<ScriptOutput> {
  const apiKey = await getSetting('OLLAMA_API_KEY');
  const model = (await getSetting('OLLAMA_MODEL')) ?? DEFAULT_OLLAMA_MODEL;

  if (config.fixtureMode && !OLLAMA_FREE_TIER.includes(model)) {
    throw new Error(
      `FIXTURE_MODE refuses the Ollama model "${model}" — only the free tier ` +
        `(${OLLAMA_FREE_TIER.join(', ')}) may run a test. Point OLLAMA_MODEL back at ` +
        `${DEFAULT_OLLAMA_MODEL}, or lift FIXTURE_MODE deliberately.`,
    );
  }

  const response = await fetch(`${OLLAMA_BASE}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      max_tokens: 4000,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: userPrompt(input) },
      ],
    }),
    signal: AbortSignal.timeout(60_000),
  });

  if (!response.ok) {
    throw new Error(`Ollama Cloud ${model}: ${response.status} ${(await response.text()).slice(0, 200)}`);
  }

  const json = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
    usage?: { total_tokens?: number };
  };
  const content = json.choices?.[0]?.message?.content;
  if (!content) throw new Error('Ollama returned no message content');

  // A refusal under json_object mode arrives as prose with no JSON object in it.
  // Loud by contract: generateScript rethrows "declined to write" instead of degrading
  // to the template, so a model's judgement call never masquerades as a technical
  // failure with a cryptic parse-error reason.
  if (!content.includes('{')) {
    throw new Error(`The model declined to write this script: ${content.slice(0, 200)}`);
  }

  // json_object keeps it parseable; toScriptOutput below checks the shape. A model
  // that returns the wrong shape falls back to the template with this as the reason.
  return toScriptOutput(JSON.parse(content), input, 'ollama', 0, json.usage?.total_tokens ?? 0);
}

/**
 * The one place a model's output becomes a ScriptOutput, whatever produced it.
 * A missing scene or field throws rather than being patched — a silently filled-in
 * scene is copy nobody chose, and the audit's premise is that a person looked.
 * The revenue scene is built here, never by the model: the range and its method
 * travel together.
 */
export function toScriptOutput(
  parsed: {
    findingText?: unknown;
    gapText?: unknown;
    ctaText?: unknown;
    scenes?: Record<string, unknown>;
  },
  input: ScriptInput,
  generator: 'claude' | 'ollama',
  costUsd: number,
  tokens: number,
): ScriptOutput {
  for (const field of ['findingText', 'gapText', 'ctaText'] as const) {
    // Empty or whitespace-only counts as missing — a hollow field is copy nobody wrote.
    if (typeof parsed[field] !== 'string' || !parsed[field]!.trim()) {
      throw new Error(`model output is missing ${field}`);
    }
  }
  const scenes = parsed.scenes ?? {};
  for (const key of ['hook', 'intro', 'finding', 'gap', 'close'] as const) {
    const scene = scenes[key] as { onScreen?: unknown; voiceover?: unknown } | undefined;
    if (
      !scene ||
      typeof scene.onScreen !== 'string' || !scene.onScreen.trim() ||
      typeof scene.voiceover !== 'string' || !scene.voiceover.trim()
    ) {
      throw new Error(`model output is missing the ${key} scene`);
    }
  }

  return {
    findingText: parsed.findingText as string,
    gapText: parsed.gapText as string,
    ctaText: parsed.ctaText as string,
    scenes: {
      hook: scenes.hook as SceneCopy,
      intro: scenes.intro as SceneCopy,
      finding: scenes.finding as SceneCopy,
      gap: scenes.gap as SceneCopy,
      revenue: revenueScene(input),
      close: scenes.close as SceneCopy,
    },
    generator,
    costUsd,
    tokens,
  };
}

function userPrompt(input: ScriptInput): string {
  const greeting = input.ownerName
    ? `The owner's name is ${input.ownerName} and it is verified — you may use it once, in the opening.`
    : `The owner's name is NOT known. Open without a name. Do not guess one, and do not write a placeholder.`;

  return [
    `Business: ${input.businessName} (${input.verticalName})`,
    input.rating !== null && input.reviewCount !== null
      ? `Public reputation: ${input.rating} stars from ${input.reviewCount} reviews.`
      : 'Public reputation: not available.',
    ``,
    `The finding (already verified, paraphrase only): ${input.findingSummary}`,
    `The gap: ${input.gapText}`,
    ``,
    greeting,
    input.toneNotes ? `\nTone notes for this vertical: ${input.toneNotes}` : '',
    ``,
    `Write five scenes. The sixth — the revenue estimate — is written for you and inserted after, so do not mention any dollar figure anywhere.`,
    `  hook    — name the business, say you put together a quick audit, no pitch.`,
    `  intro   — one line on what you check for and why it costs money.`,
    `  finding — acknowledge the reputation, then the finding.`,
    `  gap     — what that means in practice for someone trying to reach them.`,
    `  close   — offer to show how it would work for them specifically. No pressure.`,
    ``,
    `onScreen is a few words on a slide. voiceover is what's spoken.`,
    ``,
    `Respond with a single JSON object: findingText, gapText, ctaText, and scenes with keys hook, intro, finding, gap, close — each an object of onScreen and voiceover strings. Nothing else.`,
  ].join('\n');
}

function revenueScene(input: ScriptInput): SceneCopy {
  return { onScreen: 'A range, not a promise', voiceover: input.revenueStatement };
}

/**
 * The no-key path. Produces the same shape from docs/SCRIPT_TEMPLATE.md so the pipeline
 * is testable end to end offline. Marked as template-generated in the evidence — it is a
 * draft for a human to edit in the queue, not finished copy.
 */
export function offlineScript(input: ScriptInput): ScriptOutput {
  const name = input.businessName;
  const opening = input.ownerName ? `Hey ${input.ownerName} — ` : 'Hey — ';
  const reputation =
    input.rating !== null && input.reviewCount !== null
      ? `You've got ${input.reviewCount} reviews at ${input.rating} stars — solid reputation. But ${input.findingSummary}.`
      : `${capitalize(input.findingSummary)}.`;

  return {
    findingText: input.findingSummary,
    gapText: input.gapText,
    ctaText: 'Want to see it in action?',
    scenes: {
      hook: {
        onScreen: `An audit for ${name}`,
        voiceover: `${opening}I put together a quick audit of ${name}. Took about ten minutes, and I think you'll find it useful. No pitch here, just what I found.`,
      },
      intro: {
        onScreen: 'Free audit · No obligation',
        voiceover: `I look at local ${input.verticalName.toLowerCase()} businesses and check for a few specific gaps that usually cost real money. Here's what I found for you.`,
      },
      finding: {
        onScreen:
          input.reviewCount !== null && input.rating !== null
            ? `${input.reviewCount} reviews · ${input.rating}★`
            : 'What I found',
        voiceover: reputation,
      },
      gap: {
        onScreen: 'The gap',
        voiceover: `Right now, ${input.gapText}. That means anyone who calls outside business hours — or when the phone's already busy — is going to voicemail, or just hanging up.`,
      },
      revenue: revenueScene(input),
      close: {
        onScreen: 'Want to see it in action?',
        voiceover: `If it's useful, happy to show you exactly how this would work for ${name} — no pressure either way. Thanks for the ten minutes.`,
      },
    },
    generator: 'offline-template',
    costUsd: 0,
    tokens: 0,
  };
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// --- offer copy (WP-15) ------------------------------------------------------------
//
// The Upsell spec's split, same as the audit's: the model writes prose, the numbers
// stay computed. The fact sentence (real usage, real dates) is built by the upsell
// agent and never passes through the model; the model writes only the sentences
// around it. Any failure — refusal included — degrades to the fact sentence with the
// reason recorded: an offer is a draft for a human, and the fact is the part that
// works. A model's judgement call on a script is loud; on an offer draft it is a note.
// Cost and tokens travel with the copy, same as the audit's: the free tier is
// honestly $0 with tokens still recorded, and a metered path carries real numbers.

export interface OfferCopyInput {
  businessName: string;
  offerKind: 'website_bundle' | 'renewal_check_in' | 'check_in';
  plan: string | null;
  /** The computed fact sentence with the client's own numbers. Built by the caller. */
  factSentence: string;
}

export interface OfferCopyOutput {
  /** The prose around the fact sentence; empty when no provider produced copy. */
  text: string;
  generator: 'claude' | 'ollama' | 'template';
  /** What the provider's tokens cost, by the audit's price map — honestly 0 on the free tier. */
  costUsd: number;
  tokens: number;
  fallbackReason?: string;
}

const OFFER_COPY_SYSTEM = `You draft one short paragraph for an existing client of a small local-business agency.
The paragraph goes to the business owner, by email, from a person they know. It is warm,
specific and brief — two or three sentences at most. You are given one fact sentence
that already contains the client's real numbers. NEVER restate, alter or invent numbers,
percentages, dates or prices. Write around the fact sentence: acknowledge what the fact
shows, connect it to why you are reaching out now, and close with a soft no-pressure
ask. No marketing language, no exclamation marks, no "we value your business".`;

function offerCopyPrompt(input: OfferCopyInput): string {
  const goal =
    input.offerKind === 'website_bundle'
      ? 'the owner is on a receptionist-only plan; the agency also builds websites that let callers self-serve after hours, and this is the natural moment to raise it because of the fact below'
      : input.offerKind === 'renewal_check_in'
        ? 'the owner\u2019s renewal is coming up; the agency wants a human check-in before it, informed by the fact below'
        : 'things have gone quiet; the agency wants a check-in that shows it noticed and does not pretend otherwise, informed by the fact below';
  return [
    `Client: ${input.businessName}`,
    input.plan ? `Current plan: ${input.plan}` : null,
    `Why reaching out: ${goal}`,
    `The fact sentence (yours to reference, never to restate or modify): "${input.factSentence}"`,
    '',
    'Write the paragraph. Plain text, no subject line, no sign-off.',
  ]
    .filter((l) => l !== null)
    .join('\n');
}

export async function draftOfferCopy(input: OfferCopyInput): Promise<OfferCopyOutput> {
  if (!(await llmConfigured())) {
    return { text: '', generator: 'template', costUsd: 0, tokens: 0, fallbackReason: 'no provider configured' };
  }
  const provider = (await getSetting('LLM_PROVIDER')) ?? 'anthropic';

  const fail = (reason: string): OfferCopyOutput => ({
    text: '',
    generator: 'template',
    costUsd: 0,
    tokens: 0,
    fallbackReason: reason,
  });

  try {
    if (provider === 'ollama') {
      const apiKey = await getSetting('OLLAMA_API_KEY');
      const model = (await getSetting('OLLAMA_MODEL')) ?? DEFAULT_OLLAMA_MODEL;
      if (config.fixtureMode && !OLLAMA_FREE_TIER.includes(model)) {
        return fail(`FIXTURE_MODE refuses the Ollama model "${model}" (not free tier)`);
      }
      const response = await fetch(`${OLLAMA_BASE}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          max_tokens: 400,
          messages: [
            { role: 'system', content: OFFER_COPY_SYSTEM },
            { role: 'user', content: offerCopyPrompt(input) },
          ],
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        return fail(`Ollama Cloud ${model}: ${response.status}`);
      }
      const json = (await response.json()) as {
        choices?: { message?: { content?: string } }[];
        usage?: { total_tokens?: number };
      };
      const content = json.choices?.[0]?.message?.content?.trim();
      if (!content) return fail('Ollama returned no message content');
      // The flash tier is free: cost is honestly 0 and tokens are still recorded,
      // same as the audit path.
      return { text: content, generator: 'ollama', costUsd: 0, tokens: json.usage?.total_tokens ?? 0 };
    }

    const apiKey = await getSetting('ANTHROPIC_API_KEY');
    const client = new Anthropic({ apiKey: apiKey! });
    const response = await client.messages.create({
      model: (await getSetting('ANTHROPIC_MODEL')) ?? DEFAULT_MODEL,
      max_tokens: 400,
      system: OFFER_COPY_SYSTEM,
      messages: [{ role: 'user', content: offerCopyPrompt(input) }],
    });
    const block = response.content.find((b) => b.type === 'text');
    if (!block || block.type !== 'text') return fail('Claude returned no text block');
    const text = block.text.trim();
    if (!text) return fail('Claude returned empty copy');
    const usage = response.usage;
    const costUsd =
      usage.input_tokens * PRICE_PER_TOKEN.input +
      usage.output_tokens * PRICE_PER_TOKEN.output +
      (usage.cache_read_input_tokens ?? 0) * PRICE_PER_TOKEN.cacheRead +
      (usage.cache_creation_input_tokens ?? 0) * PRICE_PER_TOKEN.cacheWrite;
    return { text, generator: 'claude', costUsd, tokens: usage.input_tokens + usage.output_tokens };
  } catch (err) {
    // Refusals included: an offer draft degrades with the reason, it does not block.
    return fail(err instanceof Error ? (err.message.split('\n')[0] ?? err.message) : String(err));
  }
}
