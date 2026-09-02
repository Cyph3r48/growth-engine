/**
 * Build audits for qualified leads.
 *
 *   npm run audit -- fixture:hvac-008     # one business
 *   npm run audit -- --all                # every qualified lead
 *   npm run audit -- --all --limit 5
 *
 * Every audit lands in the approval queue. Nothing here sends anything.
 */
import { allowedPlaceIds, buildAudit, getPipeline, shutdown } from '@growth-engine/core/services';

const WORKSPACE = process.env.WORKSPACE ?? 'workspace';

const args = process.argv.slice(2);
const target = args.find((a) => !a.startsWith('--'));
const limitIndex = args.indexOf('--limit');
const limit = limitIndex === -1 ? Infinity : Number(args[limitIndex + 1]);

async function auditOne(placeId: string, name: string): Promise<void> {
  try {
    const result = await buildAudit(WORKSPACE, placeId);

    if (result.status !== 'ready') {
      console.log(`  skip  ${name}`);
      console.log(`        ${result.reason}`);
      return;
    }

    console.log(`  ok    ${name}  [${result.findingType}]  $${result.costUsd.toFixed(4)}`);
    for (const warning of result.warnings) console.log(`        ! ${warning}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`  FAIL  ${name}`);
    console.log(`        ${message.split('\n')[0]}`);
    if (message.includes('benchmarks_verified')) {
      console.log(
        `        → research the six numbers for this vertical, write them and their\n` +
          `          sources into the verticals row, then flip the flag. Until then no\n` +
          `          audit can state a dollar figure, which is the intended behaviour.`,
      );
      process.exitCode = 1;
    }
  }
}

async function main(): Promise<void> {
  if (target) {
    await auditOne(target, target);
    return;
  }

  if (!args.includes('--all')) {
    console.error('Usage: npm run audit -- <place_id> | --all [--limit n]');
    process.exitCode = 1;
    return;
  }

  const qualified = (await getPipeline(WORKSPACE, { stage: 'qualified' })).slice(0, limit);
  // Suppressed businesses are filtered before the loop — rejecting them is a human
  // action, but they must not mint drafts or print FAIL noise on every --all run.
  const allowed = new Set(await allowedPlaceIds(WORKSPACE, qualified.map((c) => c.place_id)));
  const auditable = qualified.filter((c) => allowed.has(c.place_id));
  if (auditable.length === 0) {
    console.log('No qualified leads. Run `npm run discover <vertical>` first.');
    return;
  }

  console.log(`Auditing ${auditable.length} qualified lead(s)\n`);
  for (const card of auditable) await auditOne(card.place_id, card.name);

  console.log(`\nEverything above is in the approval queue: npm run pipeline -- --queue`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(shutdown);
