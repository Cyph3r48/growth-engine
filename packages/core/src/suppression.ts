import { query, queryOne, currentWorkspaceId } from './db.js';
import type { SuppressionReason } from './schema.js';

export class SuppressedError extends Error {
  constructor(
    readonly target: string,
    readonly reason: SuppressionReason,
  ) {
    super(`Suppressed: ${target} (${reason})`);
    this.name = 'SuppressedError';
  }
}

/**
 * A row is active until it expires. expires_at NULL is permanent; a cooldown window
 * sets a date and lapses on its own.
 */
const ACTIVE = `(expires_at IS NULL OR expires_at > now())`;

export async function assertNotSuppressed(placeId: string): Promise<void> {
  const workspaceId = currentWorkspaceId();
  const row = await queryOne<{ reason: SuppressionReason }>(
    `SELECT reason FROM suppression
      WHERE workspace_id = $1 AND place_id = $2 AND ${ACTIVE} LIMIT 1`,
    [workspaceId, placeId],
  );
  if (row) throw new SuppressedError(placeId, row.reason);
}

export async function assertEmailNotSuppressed(email: string): Promise<void> {
  const workspaceId = currentWorkspaceId();
  const domain = email.split('@')[1] ?? '';
  const row = await queryOne<{ reason: SuppressionReason }>(
    `SELECT reason FROM suppression
      WHERE workspace_id = $1 AND ${ACTIVE}
        AND (lower(email) = lower($2) OR lower(domain) = lower($3))
      LIMIT 1`,
    [workspaceId, email, domain],
  );
  if (row) throw new SuppressedError(email, row.reason);
}

/**
 * Drop suppressed ids from a candidate list. Called before spending Places Details
 * calls, so it runs against hundreds of ids at once — one query, not N.
 */
export async function filterSuppressedPlaceIds(placeIds: string[]): Promise<string[]> {
  if (placeIds.length === 0) return [];
  const workspaceId = currentWorkspaceId();
  const rows = await query<{ place_id: string }>(
    `SELECT place_id FROM suppression
      WHERE workspace_id = $1 AND place_id = ANY($2::text[]) AND ${ACTIVE}`,
    [workspaceId, placeIds],
  );
  const blocked = new Set(rows.map((r) => r.place_id));
  return placeIds.filter((id) => !blocked.has(id));
}

export interface SuppressionInput {
  placeId?: string;
  email?: string;
  domain?: string;
  reason: SuppressionReason;
  note?: string;
  /** Omit for a permanent block; set for a cooldown window. */
  expiresAt?: Date;
}

export async function addSuppression(input: SuppressionInput): Promise<void> {
  const workspaceId = currentWorkspaceId();
  const targets = [input.placeId, input.email, input.domain].filter(Boolean);
  if (targets.length !== 1) {
    throw new Error('addSuppression needs exactly one of placeId, email, or domain');
  }

  await query(
    `INSERT INTO suppression (workspace_id, place_id, email, domain, reason, note, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT DO NOTHING`,
    [
      workspaceId, input.placeId ?? null, input.email ?? null, input.domain ?? null,
      input.reason, input.note ?? null, input.expiresAt ?? null,
    ],
  );
}
