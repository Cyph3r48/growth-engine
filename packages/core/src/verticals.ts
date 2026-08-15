import { queryOne, currentWorkspaceId } from './db.js';
import type { Vertical } from './schema.js';

/**
 * Resolve a vertical for the current workspace: a workspace-scoped row wins over the
 * global default of the same slug.
 *
 * Everything vertical-specific — ticket size, call volume, close rate, scoring weights,
 * thresholds, tone — comes from here. If adding a vertical ever needs a code change,
 * this table is wrong; fix the table.
 */
export async function getVertical(slug: string): Promise<Vertical> {
  const workspaceId = currentWorkspaceId();
  const row = await queryOne<Vertical>(
    `SELECT * FROM verticals
      WHERE slug = $2 AND (workspace_id = $1 OR workspace_id IS NULL)
      ORDER BY workspace_id NULLS LAST
      LIMIT 1`,
    [workspaceId, slug],
  );
  if (!row) throw new Error(`No vertical configured for "${slug}". Add a row, not a code path.`);
  return row;
}

export class BenchmarksUnverifiedError extends Error {
  constructor(readonly vertical: string) {
    super(
      `Vertical "${vertical}" has benchmarks_verified = false. ` +
        `No revenue range may be produced until its numbers are researched, sourced in ` +
        `revenue_method, and the flag is flipped by hand.`,
    );
    this.name = 'BenchmarksUnverifiedError';
  }
}

/**
 * Call before emitting any dollar figure about a business. This is the honesty rule and
 * the deceptive-advertising exposure in one check — a range with no substantiation
 * behind it is exactly the claim we refuse to make.
 */
export function assertBenchmarksVerified(vertical: Vertical): void {
  if (!vertical.benchmarks_verified) throw new BenchmarksUnverifiedError(vertical.slug);
}
