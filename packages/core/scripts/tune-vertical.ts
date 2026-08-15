/**
 * Tune a vertical's scoring for one workspace — how leads are *ranked*, not what may be
 * claimed about them.
 *
 *   npm run tune-vertical -- hvac --workspace workspace-jax \
 *     --create "Growth Engine — the-second-market" \
 *     --weights recency=0.35,count_fit=0.20,rating_quality=0.20,website_gap=0.25 \
 *     --qualify 55 --floor 30
 *
 * A market where every business already has a website needs different weights from one
 * where half of them don't. That's config, and it stays config — the moment tuning a
 * market requires a code change, the verticals table is wrong.
 *
 * Benchmarks are not settable here. A dollar claim needs researched, sourced numbers:
 * `npm run verify-vertical`.
 */
import { query, queryOne, withWorkspace, currentWorkspaceId, closePool } from '../src/db.js';
import { upsertVerticalOverride } from '../src/verticals.js';
import { assertWeightsSumToOne } from '../src/lib/scoring.js';

const args = process.argv.slice(2);
const slug = args.find((a) => !a.startsWith('--'));

function flag(name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const parts: string[] = [];
  for (const a of args.slice(i + 1)) {
    if (a.startsWith('--')) break;
    parts.push(a);
  }
  return parts.join(' ').trim() || undefined;
}

/** "recency=0.35,count_fit=0.2" → { recency: 0.35, count_fit: 0.2 } */
function parseWeights(raw: string): Record<string, number> {
  const weights: Record<string, number> = {};
  for (const pair of raw.split(',')) {
    const [key, value] = pair.split('=').map((s) => s.trim());
    if (!key || value === undefined) throw new Error(`Cannot parse weight "${pair}"`);
    const n = Number(value);
    if (Number.isNaN(n)) throw new Error(`Weight for "${key}" is not a number`);
    weights[key] = n;
  }
  return weights;
}

async function main(): Promise<void> {
  const workspace = flag('workspace');
  if (!slug || !workspace) {
    console.error(
      'Usage: npm run tune-vertical -- <vertical> --workspace <slug> [--create "Name"]\n' +
        '         [--weights k=v,k=v] [--qualify n] [--floor n] [--tone "..."]',
    );
    process.exitCode = 1;
    return;
  }

  const createName = flag('create');
  if (createName) {
    await query(
      `INSERT INTO workspaces (slug, name) VALUES ($1, $2) ON CONFLICT (slug) DO NOTHING`,
      [workspace, createName],
    );
  }

  const exists = await queryOne(`SELECT id FROM workspaces WHERE slug = $1`, [workspace]);
  if (!exists) {
    throw new Error(`No workspace "${workspace}". Pass --create "Display Name" to make it.`);
  }

  const weightsRaw = flag('weights');
  const weights = weightsRaw ? parseWeights(weightsRaw) : undefined;
  if (weights) assertWeightsSumToOne(weights, `${slug}@${workspace}`);

  await withWorkspace(workspace, async () => {
    const result = await upsertVerticalOverride(currentWorkspaceId(), {
      slug,
      ...(weights ? { scoringWeights: weights } : {}),
      ...(flag('qualify') ? { qualifyThreshold: Number(flag('qualify')) } : {}),
      ...(flag('floor') ? { rejectFloor: Number(flag('floor')) } : {}),
      ...(flag('tone') ? { toneNotes: flag('tone')! } : {}),
    });

    console.log(`\n${result.display_name} — workspace "${workspace}"\n`);
    for (const [factor, weight] of Object.entries(result.scoring_weights)) {
      const bar = '█'.repeat(Math.round(Number(weight) * 40));
      console.log(`  ${factor.padEnd(16)} ${String(weight).padEnd(6)} ${bar}`);
    }
    console.log(`\n  qualify at ${result.qualify_threshold}, reject below ${result.reject_floor}`);
    console.log(
      result.benchmarks_verified
        ? `  benchmarks verified — audits may state a range`
        : `  benchmarks unverified (inherited) — audits will refuse to state a range`,
    );
    console.log(`\nRun against it with:\n  WORKSPACE=${workspace} npm run discover ${slug}`);
  });
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(closePool);
