import { pool, query, queryOne, currentWorkspaceId } from './db.js';
import { config } from './config.js';
import type { MeteredService } from './schema.js';

export class BudgetExceededError extends Error {
  constructor(
    readonly service: MeteredService,
    readonly spent: number,
    readonly cap: number,
  ) {
    super(`Budget exceeded for ${service}: $${spent.toFixed(2)} of $${cap.toFixed(2)} cap`);
    this.name = 'BudgetExceededError';
  }
}

export interface TrackMeta {
  agent: string;
  action: string;
  service?: MeteredService;
  placeId?: string | null;
  payload?: Record<string, unknown>;
}

export interface TrackContext {
  /** Report what this unit of work cost. Call it as many times as you like; it adds up. */
  cost(usd: number, tokens?: number): void;
  /** Attach anything the dashboard or a later post-mortem would want. */
  note(key: string, value: unknown): void;
}

/**
 * Wrap one unit of agent work. Writes exactly one `activities` row whether fn returns
 * or throws — an untracked action is a bug, and the ones that throw are the ones you
 * most want a record of.
 *
 * The row is written on the pool rather than any enclosing transaction, deliberately:
 * a rolled-back audit still cost real money at Anthropic, and that spend has to stay
 * visible to assertBudget().
 */
export async function tracked<T>(meta: TrackMeta, fn: (ctx: TrackContext) => Promise<T>): Promise<T> {
  const workspaceId = currentWorkspaceId();
  const started = performance.now();

  let costUsd = 0;
  let tokens: number | undefined;
  const payload: Record<string, unknown> = { ...meta.payload };

  const ctx: TrackContext = {
    cost(usd, t) {
      costUsd += usd;
      if (t !== undefined) tokens = (tokens ?? 0) + t;
    },
    note(key, value) {
      payload[key] = value;
    },
  };

  try {
    const result = await fn(ctx);
    await record('ok', null);
    return result;
  } catch (err) {
    await record('error', err instanceof Error ? err.message : String(err));
    throw err;
  }

  async function record(status: 'ok' | 'error', error: string | null): Promise<void> {
    const durationMs = Math.round(performance.now() - started);
    try {
      await pool.query(
        `INSERT INTO activities
           (workspace_id, place_id, agent, action, service, status, payload, error,
            cost_usd, tokens, duration_ms)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          workspaceId, meta.placeId ?? null, meta.agent, meta.action, meta.service ?? null,
          status, JSON.stringify(payload), error, costUsd, tokens ?? null, durationMs,
        ],
      );
    } catch (writeErr) {
      // Never let bookkeeping mask the real failure — but make the gap loud.
      console.error(`[activities] failed to log ${meta.agent}.${meta.action}:`, writeErr);
    }
  }
}

interface BudgetRow {
  cap_usd: number;
  period_start: Date;
  period_end: Date;
}

/** Spend against a service inside its current budget period. */
export async function getSpend(service: MeteredService): Promise<{
  spent: number;
  cap: number | null;
  remaining: number | null;
}> {
  const workspaceId = currentWorkspaceId();
  const budget = await queryOne<BudgetRow>(
    `SELECT cap_usd, period_start, period_end FROM budget_periods
      WHERE workspace_id = $1 AND service = $2 AND now() BETWEEN period_start AND period_end
      ORDER BY period_start DESC LIMIT 1`,
    [workspaceId, service],
  );
  if (!budget) return { spent: 0, cap: null, remaining: null };

  const rows = await query<{ spent: number }>(
    `SELECT COALESCE(SUM(cost_usd), 0) AS spent FROM activities
      WHERE workspace_id = $1 AND service = $2 AND created_at >= $3 AND created_at < $4`,
    [workspaceId, service, budget.period_start, budget.period_end],
  );
  const spent = rows[0]?.spent ?? 0;
  return { spent, cap: budget.cap_usd, remaining: budget.cap_usd - spent };
}

/**
 * Call before any metered work. Hard stop at the cap, warn at BUDGET_WARN_AT.
 *
 * No budget row for a service means no ceiling — which is correct for now, because
 * the ceiling gets set from measured cost after the first ~10 audits rather than
 * invented up front. Don't turn the missing row into a default cap.
 */
export async function assertBudget(service: MeteredService): Promise<void> {
  const { spent, cap } = await getSpend(service);
  if (cap === null) return;

  if (spent >= cap) throw new BudgetExceededError(service, spent, cap);

  if (spent >= cap * config.budgetWarnAt) {
    console.warn(
      `[budget] ${service} at $${spent.toFixed(2)} of $${cap.toFixed(2)} ` +
        `(${Math.round((spent / cap) * 100)}%)`,
    );
  }
}
