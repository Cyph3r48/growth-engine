/**
 * Config is env-only. Never a committed value, never a logged one.
 * `.env` is loaded here once, from the repo root, if it exists.
 */
import { fileURLToPath } from 'node:url';

// Node's own loader — no dotenv dependency. Absent .env is fine (production sets
// real env vars), so a failure here is never fatal.
// fileURLToPath, not URL.pathname: the repo path contains spaces and pathname
// percent-encodes them.
try {
  process.loadEnvFile?.(fileURLToPath(new URL('../../../.env', import.meta.url)));
} catch {
  /* no .env — expected in CI and on the VPSs */
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}

export const config = {
  databaseUrl: required('DATABASE_URL'),

  /** Slug of the workspace used when a caller doesn't specify one. */
  defaultWorkspace: process.env.WORKSPACE ?? 'workspace',

  /** Read fixtures instead of calling metered APIs. See WP-2. */
  fixtureMode: process.env.FIXTURE_MODE === '1',

  /** Warn at this fraction of a budget cap; hard stop at 1.0. */
  budgetWarnAt: Number(process.env.BUDGET_WARN_AT ?? 0.8),
} as const;

/** True when DATABASE_URL points somewhere destructive tests are allowed to run. */
export function isLocalDatabase(): boolean {
  const url = config.databaseUrl;
  return /(@|\/\/)(localhost|127\.0\.0\.1|postgres)(:|\/)/.test(url);
}
