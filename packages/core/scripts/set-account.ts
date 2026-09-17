/**
 * Manual account entry — WP-15. The operator records what their own billing says;
 * there is deliberately no payment-processor wiring.
 *
 *   npm run set-account -- <place_id> [--plan 'receptionist'] [--mrr 199]
 *                                [--renewal-at 2027-09-09]
 *                                [--billing-status current|failed|cancelled]
 *   npm run set-account -- <place_id>          # prints the account record
 */
import { setClientAccount, shutdown } from '@growth-engine/core/services';

const WORKSPACE = process.env.WORKSPACE ?? 'workspace';

const args = process.argv.slice(2);
const placeId = args.find((a) => !a.startsWith('--'));
if (!placeId) {
  console.error('Usage: npm run set-account -- <place_id> [--plan X] [--mrr 199] [--renewal-at YYYY-MM-DD] [--billing-status current|failed|cancelled]');
  process.exitCode = 1;
} else {
  const valueOf = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    return i === -1 ? undefined : args[i + 1];
  };

  const account = await setClientAccount(WORKSPACE, placeId, {
    ...(valueOf('--plan') !== undefined ? { plan: valueOf('--plan') } : {}),
    ...(valueOf('--mrr') !== undefined ? { mrr: Number(valueOf('--mrr')) } : {}),
    ...(valueOf('--renewal-at') !== undefined ? { renewalAt: valueOf('--renewal-at') } : {}),
    ...(valueOf('--billing-status') !== undefined
      ? { billingStatus: valueOf('--billing-status') as 'current' | 'failed' | 'cancelled' }
      : {}),
  });

  console.log(
    `${account.name} (${account.placeId})\n` +
      `  plan: ${account.plan ?? '—'} · mrr: ${account.mrr ?? '—'}\n` +
      `  renewal: ${account.renewalAt ?? '—'} · billing: ${account.billingStatus}`,
  );
}

await shutdown();
