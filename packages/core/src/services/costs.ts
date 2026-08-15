import { query, withWorkspace, currentWorkspaceId } from '../db.js';
import { METERED_SERVICES, type MeteredService } from '../schema.js';

export interface ServiceSpend {
  service: MeteredService;
  spent: number;
  cap: number | null;
  remaining: number | null;
  /** Fraction of cap used, null when uncapped. Alert at 0.8, hard stop at 1.0. */
  used: number | null;
}

export interface CostReport {
  since: Date;
  total: number;
  by_service: ServiceSpend[];
  counts: { leads: number; audits: number; videos: number; clients: number };
  /** Null where the denominator is zero — an undefined average, not a zero one. */
  per_lead: number | null;
  per_audit: number | null;
  per_client: number | null;
}

/**
 * What this is costing, and per what. The three unit costs at the bottom are the numbers
 * that set the budget ceiling — measured after ~10 audits, not invented up front.
 */
export async function getCosts(workspace: string, sinceDays = 30): Promise<CostReport> {
  return withWorkspace(workspace, async () => {
    const ws = currentWorkspaceId();
    const since = new Date(Date.now() - sinceDays * 86_400_000);

    const spendRows = await query<{ service: MeteredService | null; spent: number }>(
      `SELECT service, SUM(cost_usd)::numeric AS spent
         FROM activities
        WHERE workspace_id = $1 AND created_at >= $2
        GROUP BY service`,
      [ws, since],
    );

    const capRows = await query<{ service: MeteredService; cap_usd: number }>(
      `SELECT service, cap_usd FROM budget_periods
        WHERE workspace_id = $1 AND now() BETWEEN period_start AND period_end`,
      [ws],
    );

    const spentBy = new Map(spendRows.map((r) => [r.service, Number(r.spent)]));
    const capBy = new Map(capRows.map((r) => [r.service, Number(r.cap_usd)]));

    const by_service: ServiceSpend[] = METERED_SERVICES.map((service) => {
      const spent = spentBy.get(service) ?? 0;
      const cap = capBy.get(service) ?? null;
      return {
        service,
        spent,
        cap,
        remaining: cap === null ? null : cap - spent,
        used: cap === null || cap === 0 ? null : spent / cap,
      };
    });

    // Untagged spend still counts against the total even though no cap governs it.
    const total = spendRows.reduce((sum, r) => sum + Number(r.spent), 0);

    const [counts] = await query<{ leads: number; audits: number; videos: number; clients: number }>(
      `SELECT
         (SELECT count(*) FROM businesses b
           WHERE b.workspace_id = $1 AND b.created_at >= $2)::int AS leads,
         (SELECT count(*) FROM audits a
           WHERE a.workspace_id = $1 AND a.created_at >= $2
             AND a.status <> 'insufficient_evidence')::int AS audits,
         (SELECT count(*) FROM videos v
           WHERE v.workspace_id = $1 AND v.created_at >= $2 AND v.status = 'rendered')::int AS videos,
         (SELECT count(*) FROM businesses b
           WHERE b.workspace_id = $1 AND b.client_since >= $2::date)::int AS clients`,
      [ws, since],
    );

    const c = counts ?? { leads: 0, audits: 0, videos: 0, clients: 0 };
    const per = (n: number) => (n > 0 ? total / n : null);

    return {
      since,
      total,
      by_service,
      counts: c,
      per_lead: per(c.leads),
      per_audit: per(c.audits),
      per_client: per(c.clients),
    };
  });
}
