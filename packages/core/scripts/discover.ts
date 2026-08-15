/**
 * Weekly discovery run.
 *
 *   npm run discover hvac
 *   npm run discover medspa --radius 20000 --target 15
 *   FIXTURE_MODE=1 npm run discover hvac      # spends nothing
 *
 * Adapter only — imports the services entrypoint, nothing deeper.
 */
import { runDiscovery, shutdown } from '@growth-engine/core/services';

const WORKSPACE = process.env.WORKSPACE ?? 'workspace';

const args = process.argv.slice(2);
const vertical = args.find((a) => !a.startsWith('--'));

function flag(name: string): number | undefined {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const value = Number(args[i + 1]);
  if (Number.isNaN(value)) throw new Error(`--${name} needs a number`);
  return value;
}

async function main(): Promise<void> {
  if (!vertical) {
    console.error(
      'Usage: npm run discover <vertical> [--radius m] [--target n] [--city "Name, ST"] [--from-leads]\n' +
        '  --from-leads  resolve the names in data/leads.json instead of searching the category',
    );
    process.exitCode = 1;
    return;
  }

  // npm re-splits quoted arguments on whitespace, so `--city "the-second-market, FL"`
  // arrives as two argv entries. Take everything up to the next flag.
  const cityIndex = args.indexOf('--city');
  const city =
    cityIndex === -1
      ? undefined
      : (() => {
          const parts: string[] = [];
          for (const a of args.slice(cityIndex + 1)) {
            if (a.startsWith('--')) break;
            parts.push(a);
          }
          return parts.join(' ').trim() || undefined;
        })();
  const result = await runDiscovery(WORKSPACE, {
    vertical,
    radiusMeters: flag('radius'),
    targetCount: flag('target'),
    fromLeads: args.includes('--from-leads'),
    ...(city ? { city } : {}),
  });

  console.log(
    `\n${result.found} candidate(s) · ${result.skippedExisting} already scored · ` +
      `${result.skippedSuppressed} suppressed · ${result.detailsCalls} Details call(s)`,
  );
  console.log(
    `cost: $${result.costUsd.toFixed(3)}${result.costIsEstimated ? ' (estimated rates)' : ''}\n`,
  );

  if (result.leads.length > 0) {
    console.log(['SCORE', 'STAGE', 'NAME'].join('\t'));
    for (const lead of result.leads) {
      const stage =
        result.qualified.includes(lead.placeId) ? 'qualified'
        : result.rejected.includes(lead.placeId) ? 'rejected'
        : lead.stage;
      console.log([String(lead.score).padStart(3), stage.padEnd(10), lead.name].join('\t'));
      for (const note of lead.notes) console.log(`\t\t  ${note}`);
    }
  }

  console.log(
    `\n${result.qualified.length} qualified · ${result.rejected.length} rejected · ` +
      `${result.leads.length - result.qualified.length - result.rejected.length} left for a human glance`,
  );
  for (const warning of result.warnings) console.log(`\n! ${warning}`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(shutdown);
