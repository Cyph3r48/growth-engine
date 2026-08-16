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
  generator: 'claude' | 'offline-template';
  costUsd: number;
  tokens: number;
  /** Set when Claude was configured but unusable — carries the API's own message. */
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

export async function anthropicConfigured(): Promise<boolean> {
  if (config.fixtureMode) return false;
  return Boolean(await getSetting('ANTHROPIC_API_KEY'));
}

export async function generateScript(input: ScriptInput): Promise<ScriptOutput> {
  if (!(await anthropicConfigured())) return offlineScript(input);

  try {
    return await generateWithClaude(input);
  } catch (err) {
    // A refusal is a judgement about this specific script and has to surface — falling
    // back would quietly send copy Claude declined to write.
    if (err instanceof Error && /declined to write/.test(err.message)) throw err;

    // Everything else — no credit, rate limit, overload, network — is about the account
    // or the service, not this audit. Degrade to the template with the real reason
    // attached: a reviewable draft beats an empty queue, as long as nobody can mistake
    // it for finished copy.
    const reason = err instanceof Error ? err.message.split('\n')[0] : String(err);
    const fallback = offlineScript(input);
    return { ...fallback, fallbackReason: reason };
  }
}

async function generateWithClaude(input: ScriptInput): Promise<ScriptOutput> {
  const provider = (await getSetting('LLM_PROVIDER')) ?? 'anthropic';
  if (provider !== 'anthropic') {
    throw new Error(
      `Provider "${provider}" is configured but only "anthropic" is implemented. ` +
        `The audit's whole contract — structured scene output, the paraphrase rule, the ` +
        `refusal handling — is written against the Claude API.`,
    );
  }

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

  const parsed = JSON.parse(text.text) as Omit<ScriptOutput, 'generator' | 'costUsd' | 'tokens' | 'scenes'> & {
    scenes: Record<string, SceneCopy>;
  };

  const usage = response.usage;
  const costUsd =
    usage.input_tokens * PRICE_PER_TOKEN.input +
    usage.output_tokens * PRICE_PER_TOKEN.output +
    (usage.cache_read_input_tokens ?? 0) * PRICE_PER_TOKEN.cacheRead +
    (usage.cache_creation_input_tokens ?? 0) * PRICE_PER_TOKEN.cacheWrite;

  return {
    findingText: parsed.findingText,
    gapText: parsed.gapText,
    ctaText: parsed.ctaText,
    scenes: {
      hook: parsed.scenes.hook!,
      intro: parsed.scenes.intro!,
      finding: parsed.scenes.finding!,
      gap: parsed.scenes.gap!,
      // Built here, never by the model — the range and its method travel together.
      revenue: revenueScene(input),
      close: parsed.scenes.close!,
    },
    generator: 'claude',
    costUsd,
    tokens: usage.input_tokens + usage.output_tokens,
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
