import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';
import type { PoolClient, QueryResultRow } from 'pg';
import { config } from './config.js';

const { Pool } = pg;

// numeric comes back as a string by default so precision survives the wire. We want
// numbers for money and scores; nothing here needs more than float64 can hold.
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
// int8 — bigserial ids. Same reasoning; row counts here are small.
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

export const pool = new Pool({ connectionString: config.databaseUrl, max: 10 });

/**
 * The client of the enclosing transaction, if any. query() reads this so that a
 * function called inside withTx() transparently joins that transaction instead of
 * checking out a second connection and silently escaping it.
 */
const txStore = new AsyncLocalStorage<PoolClient>();

/** The workspace uuid every query is scoped to. Set by withWorkspace(). */
const wsStore = new AsyncLocalStorage<string>();

export async function query<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = txStore.getStore();
  const result = client ? await client.query<T>(sql, params) : await pool.query<T>(sql, params);
  return result.rows;
}

export async function queryOne<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<T | undefined> {
  const rows = await query<T>(sql, params);
  return rows[0];
}

/**
 * Run fn inside a transaction. Nested calls join the outer transaction rather than
 * opening a second one — a "transaction" that commits halfway through its caller's
 * is worse than no transaction at all.
 */
export async function withTx<T>(fn: () => Promise<T>): Promise<T> {
  const existing = txStore.getStore();
  if (existing) return fn();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await txStore.run(client, fn);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export class UnknownWorkspaceError extends Error {}

/** Resolve a slug or uuid to a workspace uuid. */
export async function resolveWorkspaceId(slugOrId: string): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `SELECT id FROM workspaces WHERE slug = $1 OR id::text = $1`,
    [slugOrId],
  );
  if (!row) throw new UnknownWorkspaceError(`No such workspace: ${slugOrId}`);
  return row.id;
}

/**
 * Scope everything fn does to one workspace. Every service function runs inside one
 * of these; currentWorkspaceId() throws outside, which is what stops a query from
 * quietly running across all workspaces.
 */
export async function withWorkspace<T>(slugOrId: string, fn: () => Promise<T>): Promise<T> {
  const id = await resolveWorkspaceId(slugOrId);
  return wsStore.run(id, fn);
}

/** Convenience for scripts: run in the workspace named by WORKSPACE env. */
export function withDefaultWorkspace<T>(fn: () => Promise<T>): Promise<T> {
  return withWorkspace(config.defaultWorkspace, fn);
}

export function currentWorkspaceId(): string {
  const id = wsStore.getStore();
  if (!id) {
    throw new Error(
      'No workspace in scope. Wrap the call in withWorkspace() or withDefaultWorkspace().',
    );
  }
  return id;
}

export async function closePool(): Promise<void> {
  await pool.end();
}
