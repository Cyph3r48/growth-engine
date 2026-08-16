/**
 * Set a spend ceiling for a metered service in the current billing window.
 *
 *   npm run set-budget -- places 10 --days 30
 *   npm run set-budget -- anthropic 15
 *   npm run set-budget            # show what's set and what's been spent
 *
 * `assertBudget()` reads these before any metered work and refuses once the cap is
 * reached. With no row for a service there is **no ceiling at all** — which is the
 * right default while cost per audit is still unmeasured, and the wrong one the moment
 * a real key exists.
 */
import { query, withDefaultWorkspace, currentWorkspaceId, closePool } from '../src/db.js';
import { getSpend } from '../src/activities.js';
import { METERED_SERVICES, type MeteredService } from '../src/schema.js';

const args = process.argv.slice(2);
const service = args.find((a) => !a.startsWith('--')) as MeteredService | undefined;
const capArg = args.filter((a) => !a.startsWith('--'))[1];

function flag(name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
}

async function show(): Promise<void> {
  console.log('\nSERVICE      SPENT      CAP        REMAINING');
  for (const s of METERED_SERVICES) {
    const { spent, cap, remaining } = await getSpend(s);
    const capText = cap === null ? 'none' : `$${cap.toFixed(2)}`;
    const remainingText = remaining === null ? '—' : `$${remaining.toFixed(2)}`;
    const alert = cap !== null && spent >= cap * 0.8 ? (spent >= cap ? '  STOPPED' : '  80%+') : '';
    console.log(
      `${s.padEnd(12)} $${spent.toFixed(4).padEnd(9)} ${capText.padEnd(10)} ${remainingText}${alert}`,
    );
  }
  console.log('\n"none" means unlimited — nothing will stop that service spending.');
}

async function main(): Promise<void> {
  await withDefaultWorkspace(async () => {
    if (!service) return show();

    if (!(METERED_SERVICES as readonly string[]).includes(service)) {
      throw new Error(`Unknown service "${service}". One of: ${METERED_SERVICES.join(', ')}`);
    }
    const cap = Number(capArg);
    if (!capArg || Number.isNaN(cap) || cap <= 0) {
      throw new Error(`Usage: npm run set-budget -- ${service} <dollars> [--days 30]`);
    }

    const days = Number(flag('days') ?? 30);
    const start = new Date();
    const end = new Date(start.getTime() + days * 86_400_000);

    // One active window per service. Replacing it rather than stacking rows means
    // getSpend() can never pick the wrong ceiling.
    await query(
      `DELETE FROM budget_periods
        WHERE workspace_id = $1 AND service = $2 AND now() BETWEEN period_start AND period_end`,
      [currentWorkspaceId(), service],
    );
    await query(
      `INSERT INTO budget_periods (workspace_id, service, period_start, period_end, cap_usd)
       VALUES ($1,$2,$3,$4,$5)`,
      [currentWorkspaceId(), service, start, end, cap],
    );

    console.log(`${service}: $${cap.toFixed(2)} until ${end.toISOString().slice(0, 10)}`);
    await show();
  });
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(closePool);
