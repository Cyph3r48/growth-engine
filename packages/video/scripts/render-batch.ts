/**
 * Renders one audit video per business: generate narration, then render with props.
 *
 * Usage:
 *   ELEVENLABS_API_KEY=... ELEVENLABS_VOICE_ID=... npx tsx scripts/render-batch.ts data/businesses.json
 *
 * Concurrency: set RENDER_CONCURRENCY to roughly your core count, capped by RAM
 * (each Chromium instance wants ~1.5–2 GB). KVM 2 → 2. KVM 4 → 3.
 */

import {spawn} from 'node:child_process';
import {mkdir, writeFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import type {AuditVideoProps} from '../src/types';
import {generateVoiceover, narrationConfigured, slugify} from './generate-voiceover';

const OUT_DIR = path.resolve(process.cwd(), 'out');
const TMP_DIR = path.resolve(process.cwd(), '.tmp');
const CONCURRENCY = process.env.RENDER_CONCURRENCY ?? '2';

const run = (cmd: string, args: string[]): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {stdio: 'inherit', shell: process.platform === 'win32'});
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${cmd} exited with code ${code}`)),
    );
  });

export interface RenderedVideo {
  businessName: string;
  slug: string;
  out: string;
  /** True when the video rendered without narration. Never send one of these. */
  silent: boolean;
}

const renderOne = async (business: AuditVideoProps): Promise<RenderedVideo> => {
  const slug = slugify(business.businessName);

  console.log(`\n=== ${business.businessName} ===`);

  // 1. Narration first — scene durations are derived from these files.
  //    Without TTS credentials the render still happens, silent, on fallback timings.
  //    That is what makes the pipeline buildable before TTS is paid for; it is also
  //    why `silent` travels with the result all the way to the approval queue.
  const silent = !narrationConfigured();
  if (silent) {
    console.warn(
      '  ! ELEVENLABS_API_KEY / ELEVENLABS_VOICE_ID not set — rendering SILENT on ' +
        'fallback scene timings. Fine for testing the pipeline, never for a prospect.',
    );
  }
  const voiceover = silent ? undefined : await generateVoiceover(business);

  // 2. Props go through a file, not the command line. Business names contain
  //    ampersands and quotes that mangle shell escaping.
  const propsPath = path.join(TMP_DIR, `${slug}.props.json`);
  await writeFile(propsPath, JSON.stringify({...business, voiceover}, null, 2));

  // 3. Render. Duration is computed by calculateMetadata, so no --frames needed.
  const outPath = path.join(OUT_DIR, `${slug}.mp4`);
  await run('npx', [
    'remotion',
    'render',
    'src/index.ts',
    'AuditVideo',
    outPath,
    `--props=${propsPath}`,
    `--concurrency=${CONCURRENCY}`,
    '--log=info',
  ]);

  return {businessName: business.businessName, slug, out: outPath, silent};
};

const main = async () => {
  const [, , dataPath, ...rest] = process.argv;
  if (!dataPath) {
    console.error('usage: tsx scripts/render-batch.ts <businesses.json> [--manifest <path>]');
    process.exit(1);
  }

  // The render worker reads this instead of parsing stdout, so the slug rule lives in
  // exactly one place (slugify, here) rather than being reimplemented across the
  // process boundary between the engine and this package.
  const manifestIdx = rest.indexOf('--manifest');
  const manifestPath = manifestIdx >= 0 ? rest[manifestIdx + 1] : undefined;

  await mkdir(OUT_DIR, {recursive: true});
  await mkdir(TMP_DIR, {recursive: true});

  const businesses: AuditVideoProps[] = JSON.parse(readFileSync(path.resolve(dataPath), 'utf-8'));

  const succeeded: RenderedVideo[] = [];
  const failed: {name: string; error: string}[] = [];

  // Sequential on purpose. Remotion parallelizes frames internally via
  // --concurrency; running whole renders in parallel on top of that just
  // thrashes the CPU and blows past RAM.
  for (const business of businesses) {
    try {
      succeeded.push(await renderOne(business));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`FAILED: ${business.businessName} — ${message}`);
      failed.push({name: business.businessName, error: message});
    }
  }

  if (manifestPath) {
    await writeFile(path.resolve(manifestPath), JSON.stringify({succeeded, failed}, null, 2));
  }

  console.log(`\n${succeeded.length} rendered, ${failed.length} failed`);
  succeeded.forEach((v) => console.log(`  ✓ ${path.basename(v.out)}${v.silent ? ' (SILENT)' : ''}`));
  failed.forEach((f) => console.log(`  ✗ ${f.name}: ${f.error}`));

  // Nothing here uploads or sends. Every video goes to the approval queue first.
  if (failed.length) process.exit(1);
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
