/**
 * Builds the six narration lines for a business and renders each to its own mp3.
 *
 * One file per scene — not one continuous track. That's what lets scene length
 * follow the narration instead of hoping a fixed timeline happens to fit.
 *
 * Usage:
 *   ELEVENLABS_API_KEY=... npx tsx scripts/generate-voiceover.ts data/businesses.json
 *   ELEVENLABS_API_KEY=... npx tsx scripts/generate-voiceover.ts data/businesses.json --only rocky-mountain-heating-air
 */

import {mkdir, writeFile, access} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import type {AuditVideoProps, SceneKey} from '../src/types';
import {SCENE_ORDER} from '../src/types';

const API_KEY = process.env.ELEVENLABS_API_KEY;
const VOICE_ID = process.env.ELEVENLABS_VOICE_ID;

// Keep this the same voice the Vapi receptionist uses. A prospect who watches the
// audit and then calls the demo line should hear the same person.
const MODEL_ID = process.env.ELEVENLABS_MODEL_ID ?? 'eleven_multilingual_v2';
const OUTPUT_FORMAT = 'mp3_44100_128';

const PUBLIC_DIR = path.resolve(process.cwd(), 'public');

export const slugify = (name: string): string =>
  name
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/**
 * Mirrors Audit_Video_Script_Template.md scene for scene.
 *
 * Tone rules that live here and must not drift:
 *  - findingText is always a paraphrase, never a quoted review
 *  - the estimate is always a range, always with the method named in the same sentence
 *  - no urgency language anywhere
 *  - short sentences — this is spoken, not read
 */
export const buildScript = (b: AuditVideoProps): Record<SceneKey, string> => {
  const greeting = b.ownerName ? `Hey ${b.ownerName} —` : 'Hey —';

  return {
    hook: `${greeting} I put together a quick audit of ${b.businessName}. Took about ten minutes, and I think you'll find it useful. No pitch here, just what I found.`,

    intro: `I look at local ${b.vertical} businesses and check for a few specific gaps that usually cost real money. Here's what I found for you.`,

    finding: `You've got ${b.reviewCount} reviews at ${b.rating} stars — solid reputation. But ${b.findingText}.`,

    gap: `Right now, ${b.gapText}. That means anyone who calls outside business hours — or when the phone's already busy — is going to voicemail, or just hanging up.`,

    revenue: `Based on typical call volume for a ${b.vertical} business your size, that gap is worth somewhere between ${b.revenueLow.toLocaleString()} and ${b.revenueHigh.toLocaleString()} dollars a month in missed business. That's an estimate, not a guarantee — but it's a real range worth knowing.`,

    close: `If it's useful, happy to show you exactly how this would work for ${b.businessName} — no pressure either way. Thanks for the ten minutes.`,
  };
};

const fileExists = async (p: string): Promise<boolean> => {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
};

const synthesize = async (text: string, outPath: string): Promise<void> => {
  const res = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}?output_format=${OUTPUT_FORMAT}`,
    {
      method: 'POST',
      headers: {
        'xi-api-key': API_KEY as string,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text,
        model_id: MODEL_ID,
        voice_settings: {
          stability: 0.5,
          similarity_boost: 0.75,
          style: 0.0,
          use_speaker_boost: true,
        },
      }),
    },
  );

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`ElevenLabs ${res.status} ${res.statusText} — ${detail.slice(0, 400)}`);
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  await writeFile(outPath, buffer);
};

/**
 * Whether narration can be generated at all.
 *
 * When this is false the render still runs: timing.ts falls back to fixed scene
 * durations and the video comes out silent. That is deliberately not an error — it is
 * how the pipeline is built and tested before anyone has paid for TTS. A silent video
 * must never reach a prospect, so callers flag it and the approval queue shows it.
 */
export const narrationConfigured = (): boolean => Boolean(API_KEY && VOICE_ID);

/**
 * Returns the voiceover track map to hand back into AuditVideoProps.
 * Skips scenes whose mp3 already exists so reruns are cheap — TTS is metered.
 */
export const generateVoiceover = async (
  business: AuditVideoProps,
  opts: {force?: boolean} = {},
): Promise<Record<SceneKey, string>> => {
  if (!API_KEY) throw new Error('ELEVENLABS_API_KEY is not set');
  if (!VOICE_ID) throw new Error('ELEVENLABS_VOICE_ID is not set');

  const slug = slugify(business.businessName);
  const relDir = path.join('audio', slug);
  const absDir = path.join(PUBLIC_DIR, relDir);
  await mkdir(absDir, {recursive: true});

  const script = buildScript(business);
  const tracks = {} as Record<SceneKey, string>;

  for (const scene of SCENE_ORDER) {
    const relPath = path.join(relDir, `${scene}.mp3`);
    const absPath = path.join(PUBLIC_DIR, relPath);

    if (!opts.force && (await fileExists(absPath))) {
      console.log(`  · ${scene} — cached`);
    } else {
      console.log(`  · ${scene} — synthesizing`);
      await synthesize(script[scene], absPath);
    }

    // Remotion's staticFile() wants forward slashes on every platform.
    tracks[scene] = relPath.split(path.sep).join('/');
  }

  return tracks;
};

const main = async () => {
  const [, , dataPath, ...rest] = process.argv;
  if (!dataPath) {
    console.error('usage: tsx scripts/generate-voiceover.ts <businesses.json> [--only <slug>] [--force]');
    process.exit(1);
  }

  const onlyIdx = rest.indexOf('--only');
  const only = onlyIdx >= 0 ? rest[onlyIdx + 1] : undefined;
  const force = rest.includes('--force');

  const businesses: AuditVideoProps[] = JSON.parse(
    readFileSync(path.resolve(dataPath), 'utf-8'),
  );

  for (const business of businesses) {
    const slug = slugify(business.businessName);
    if (only && slug !== only) continue;

    console.log(`\n${business.businessName} (${slug})`);
    const tracks = await generateVoiceover(business, {force});
    console.log(`  → ${Object.keys(tracks).length} tracks in public/audio/${slug}/`);
  }
};

// Only run when invoked directly, so render-batch can import generateVoiceover.
if (process.argv[1]?.endsWith('generate-voiceover.ts')) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
