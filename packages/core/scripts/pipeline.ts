/**
 * Read the pipeline from a terminal, until the dashboard exists.
 *
 *   npm run pipeline                    # the board
 *   npm run pipeline -- --costs         # spend and unit costs
 *   npm run pipeline -- --queue         # what's waiting for approval
 *   npm run pipeline -- fixture:hvac-001  # one business, in detail
 *
 * Deliberately imports nothing but `@growth-engine/core/services`. It is an adapter, and
 * an adapter that can reach past the services layer is an adapter that can skip a
 * guardrail — if something here needs data services doesn't expose, add it to services.
 */
import {
  getPipeline, getBusiness, explainScore, getCosts, listApprovals, shutdown,
} from '@growth-engine/core/services';

const WORKSPACE = process.env.WORKSPACE ?? 'workspace';

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const target = args.find((a) => !a.startsWith('--'));

const money = (n: number | null) => (n === null ? '—' : `$${n.toFixed(2)}`);

async function board(): Promise<void> {
  const cards = await getPipeline(WORKSPACE);
  if (cards.length === 0) return console.log('No businesses. Run `npm run seed`.');

  console.log(`${cards.length} business(es) in ${WORKSPACE}\n`);
  console.log(['SCORE', 'STAGE', 'DAYS', 'NAME'].join('\t'));
  for (const c of cards) {
    const score = c.discovery_score === null ? '  —' : String(c.discovery_score).padStart(3);
    const flag = c.stale ? ' (stale)' : '';
    console.log([score, c.stage, c.days_in_stage + flag, c.name].join('\t'));
  }
}

async function detail(placeId: string): Promise<void> {
  const d = await getBusiness(WORKSPACE, placeId);
  if (!d) return console.log(`No business ${placeId} in ${WORKSPACE}.`);

  const b = d.business;
  console.log(`${b.name}  [${b.vertical}]`);
  console.log(`  ${b.address ?? 'no address'}`);
  console.log(`  ${b.rating ?? '—'}★ from ${b.review_count ?? '—'} reviews`);
  console.log(`  website: ${b.website ?? 'none on file'}`);
  console.log(`  owner:   ${b.owner_name ?? 'unknown'}` +
    (b.owner_name ? ` (${b.owner_name_confidence}, via ${b.owner_name_source})` : ''));
  console.log(`  stage:   ${b.stage} → can move to ${d.next_stages.join(', ')}`);
  console.log(`  history: ${d.transitions.length} transition(s), ${d.activities.length} activity row(s)`);
  console.log(`  audits:  ${d.audits.length}   videos: ${d.videos.length}   messages: ${d.messages.length}`);

  const s = await explainScore(WORKSPACE, placeId);
  if (s) {
    console.log(`\n  score ${s.score ?? '—'} (qualify ≥ ${s.qualify_threshold}, reject < ${s.reject_floor})`);
    if (s.note) console.log(`  ${s.note}`);
    for (const f of s.factors) {
      console.log(`    ${f.factor.padEnd(16)} ${String(f.subscore).padStart(3)} × ${f.weight} = ${f.contribution}`);
    }
  }
}

async function costs(): Promise<void> {
  const r = await getCosts(WORKSPACE);
  console.log(`Spend since ${r.since.toISOString().slice(0, 10)}: ${money(r.total)}\n`);
  console.log(['SERVICE', 'SPENT', 'CAP', 'LEFT'].join('\t'));
  for (const s of r.by_service) {
    const alert = s.used !== null && s.used >= 0.8 ? (s.used >= 1 ? '  STOPPED' : '  80%+') : '';
    console.log([s.service, money(s.spent), money(s.cap), money(s.remaining) + alert].join('\t'));
  }
  console.log(`\n${r.counts.leads} leads · ${r.counts.audits} audits · ${r.counts.clients} clients`);
  console.log(`per lead ${money(r.per_lead)} · per audit ${money(r.per_audit)} · per client ${money(r.per_client)}`);
  if (r.counts.audits < 10) {
    console.log('\nToo few audits to set a budget ceiling from. Revisit after ~10.');
  }
}

async function queue(): Promise<void> {
  const items = await listApprovals(WORKSPACE);
  if (items.length === 0) return console.log('Approval queue is empty.');
  console.log(`${items.length} item(s) waiting:\n`);
  for (const a of items) {
    console.log(`  ${a.id}  ${a.kind.padEnd(18)} ${a.place_id ?? '—'}  ${a.created_at.toISOString().slice(0, 10)}`);
  }
  console.log('\nApproval is a human action in the dashboard (WP-6), not a flag here.');
}

async function main(): Promise<void> {
  if (target) return detail(target);
  if (flags.has('--costs')) return costs();
  if (flags.has('--queue')) return queue();
  return board();
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(shutdown);
