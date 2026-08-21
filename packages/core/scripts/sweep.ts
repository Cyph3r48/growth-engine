/**
 * Run the lifecycle rules once.
 *
 *   npm run sweep              # lifecycle only
 *   npm run sweep -- --upsell  # and propose upsell offers
 *
 * Nothing here contacts anyone. The lifecycle sweep only moves stages; the upsell sweep
 * only puts a draft offer in the approval queue. Both are idempotent, so a cron that
 * fires twice costs nothing — which is the point of keeping every rule a date or a count.
 */
import { withDefaultWorkspace, closePool } from '../src/db.js';
import { config } from '../src/config.js';
import { runLifecycleSweep } from '../src/agents/lifecycle.js';
import { runUpsellSweep } from '../src/agents/upsell.js';

const withUpsell = process.argv.includes('--upsell');

async function main(): Promise<void> {
  await withDefaultWorkspace(async () => {
    console.log(`\nlifecycle sweep · ${config.defaultWorkspace}`);
    const sweep = await runLifecycleSweep();

    report('went quiet, now no_response', sweep.noResponse);
    report('cooling-off elapsed, back to qualified', sweep.reapproached);
    report('call volume collapsed, now churn_risk', sweep.churnRisk);
    if (sweep.suppressedSkipped.length) {
      // Loud rather than silent: these were due for re-approach and were held back by a
      // decision someone made, which is worth seeing rather than inferring from a gap.
      report('due for re-approach but suppressed — left alone', sweep.suppressedSkipped);
    }

    if (!withUpsell) {
      console.log('\n(pass --upsell to also propose offers against active clients)');
      return;
    }

    console.log('\nupsell sweep');
    const upsell = await runUpsellSweep();
    for (const c of upsell.proposed) {
      console.log(
        `  offer  ${c.name} — ${c.calls} calls / ${c.afterHours} after hours / ${c.booked} booked`,
      );
    }
    report('already waiting on a human', upsell.alreadyQueued);
    if (upsell.proposed.length) {
      console.log('\nEvery offer is in the approval queue. Nothing was sent.');
    }
  });
}

function report(label: string, ids: string[]): void {
  if (ids.length === 0) return;
  console.log(`  ${ids.length} ${label}`);
  for (const id of ids) console.log(`     ${id}`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(closePool);
