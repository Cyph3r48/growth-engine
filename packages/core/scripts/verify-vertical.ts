/**
 * Flip a vertical's `benchmarks_verified` once its numbers are researched and sourced.
 *
 * This is the one thing standing between the pipeline and a sendable audit, and it is
 * deliberately manual: the numbers have to come from somewhere citable, and a human has
 * to be willing to stand behind them in front of a prospect.
 *
 *   npm run verify-vertical -- hvac \
 *     --calls 320 --missed-rate 0.18 --close-rate 0.35 --ticket 480 \
 *     --source "Calls: <citation>. Missed rate: <citation>. Close rate: <citation>. Ticket: <citation>."
 *
 * Writes a workspace-scoped override row, leaving the global default untouched.
 */
import { query, queryOne, withDefaultWorkspace, currentWorkspaceId, closePool } from '../src/db.js';
import { getVertical } from '../src/verticals.js';

const args = process.argv.slice(2);
const slug = args.find((a) => !a.startsWith('--'));

function flag(name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
}

function num(name: string): number {
  const raw = flag(name);
  const value = Number(raw);
  if (raw === undefined || Number.isNaN(value)) throw new Error(`--${name} is required and must be a number`);
  return value;
}

async function main(): Promise<void> {
  if (!slug) {
    console.error(
      'Usage: npm run verify-vertical -- <slug> --calls N --missed-rate 0..1 ' +
        '--close-rate 0..1 --ticket N --source "citation for every number"',
    );
    process.exitCode = 1;
    return;
  }

  await withDefaultWorkspace(async () => {
    const workspaceId = currentWorkspaceId();
    const existing = await getVertical(slug);

    const source = flag('source');
    if (!source || source.trim().length < 20) {
      throw new Error(
        '--source is required and must actually cite where each number came from. ' +
          'This text is what a human reads when checking whether the range is defensible.',
      );
    }

    // A placeholder passes the length check and then sits in the database looking
    // verified — which is exactly the state this whole mechanism exists to prevent.
    if (/placeholder|todo|tbd|fixme|<source>|xxx/i.test(source)) {
      throw new Error(
        'That --source reads like a placeholder. Verifying a vertical is the one step ' +
          'that lets the system make dollar claims about real businesses; it needs the ' +
          'actual citations, not a note to fill them in later.',
      );
    }

    const inputs = {
      monthly_calls: num('calls'),
      missed_call_rate: num('missed-rate'),
      close_rate: num('close-rate'),
      avg_ticket_usd: num('ticket'),
    };

    const point =
      inputs.monthly_calls * inputs.missed_call_rate * inputs.close_rate * inputs.avg_ticket_usd;

    console.log(`\n${existing.display_name} (${slug})`);
    console.log(`  ${inputs.monthly_calls} calls/mo × ${inputs.missed_call_rate} missed × ` +
      `${inputs.close_rate} close × $${inputs.avg_ticket_usd} ticket`);
    console.log(`  → about $${Math.round(point).toLocaleString()}/mo, rendered as a ±35% range\n`);

    await query(
      `INSERT INTO verticals
         (workspace_id, slug, display_name, avg_ticket_usd, monthly_calls, missed_call_rate,
          close_rate, revenue_method, benchmarks_verified, scoring_weights, qualify_threshold,
          reject_floor, gap_types, tone_notes, active_offer)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (workspace_id, slug) WHERE workspace_id IS NOT NULL DO UPDATE SET
         avg_ticket_usd = EXCLUDED.avg_ticket_usd,
         monthly_calls = EXCLUDED.monthly_calls,
         missed_call_rate = EXCLUDED.missed_call_rate,
         close_rate = EXCLUDED.close_rate,
         revenue_method = EXCLUDED.revenue_method,
         benchmarks_verified = true,
         updated_at = now()`,
      [
        workspaceId, slug, existing.display_name, inputs.avg_ticket_usd, inputs.monthly_calls,
        inputs.missed_call_rate, inputs.close_rate,
        JSON.stringify({ sources: source, verified_at: new Date().toISOString(), inputs }),
        JSON.stringify(existing.scoring_weights), existing.qualify_threshold, existing.reject_floor,
        existing.gap_types, existing.tone_notes, existing.active_offer,
      ],
    );

    const check = await queryOne<{ benchmarks_verified: boolean }>(
      `SELECT benchmarks_verified FROM verticals WHERE workspace_id = $1 AND slug = $2`,
      [workspaceId, slug],
    );
    console.log(
      check?.benchmarks_verified
        ? `${slug} is verified. Audits for it can now state a range.`
        : `${slug} is still unverified — the database rejected the change.`,
    );
  });
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(closePool);
