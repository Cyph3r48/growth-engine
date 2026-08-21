/**
 * Vapi call-event ingestion.
 *
 * Warm only. Vapi answers the phone for clients who already pay us; it never dials a
 * stranger (CLAUDE.md, non-negotiable 6). Nothing in this file initiates a call — it
 * only records that one happened.
 *
 * The point of storing these is retention data that starts accumulating the day the
 * first client goes live rather than months later, and the monthly "your AI handled 214
 * calls, 61 after hours" artifact that is simultaneously the anti-churn message and the
 * upsell evidence.
 */
import { query, queryOne, currentWorkspaceId } from '../db.js';

/** Local hours a business is considered open. Outside this, or any weekend, is after-hours. */
const OPEN_HOUR = 8;
const CLOSE_HOUR = 17;

export interface VapiCallEvent {
  providerCallId: string;
  placeId: string;
  startedAt: Date;
  durationS: number | null;
  booked: boolean;
  raw: Record<string, unknown>;
}

/**
 * Pull a call event out of a Vapi webhook body.
 *
 * Tolerant by design: Vapi's payload shape has moved before and a webhook that throws is
 * a webhook Vapi retries forever. Anything unrecognised returns undefined and is
 * acknowledged rather than retried.
 */
export function parseVapiWebhook(body: unknown): Omit<VapiCallEvent, 'placeId'> | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const message = (body as { message?: Record<string, unknown> }).message ?? body;
  if (!message || typeof message !== 'object') return undefined;

  const m = message as Record<string, any>;
  // Only the end-of-call report carries a duration and an outcome. Interim events would
  // otherwise land as zero-second calls and quietly halve every client's average.
  if (m.type && m.type !== 'end-of-call-report') return undefined;

  const call = (m.call ?? {}) as Record<string, any>;
  const providerCallId = String(call.id ?? m.callId ?? m.id ?? '');
  if (!providerCallId) return undefined;

  const startedRaw = m.startedAt ?? call.startedAt ?? m.timestamp;
  const startedAt = startedRaw ? new Date(startedRaw) : new Date();
  if (Number.isNaN(startedAt.getTime())) return undefined;

  const durationRaw = m.durationSeconds ?? m.duration ?? null;
  const durationS = durationRaw === null ? null : Math.round(Number(durationRaw)) || null;

  return {
    providerCallId,
    startedAt,
    durationS,
    booked: bookedFrom(m),
    raw: m,
  };
}

/**
 * Did the call produce a booking?
 *
 * Read only from a structured field. Vapi can also hand back a free-text summary, and
 * grepping that for "booked" turns "the caller asked to be booked in but hung up" into
 * revenue on a dashboard.
 */
function bookedFrom(m: Record<string, any>): boolean {
  const structured = m.analysis?.structuredData ?? m.structuredData ?? {};
  return structured.booked === true || structured.appointmentBooked === true;
}

/** True when the call landed outside local business hours, or on a weekend. */
export function isAfterHours(startedAt: Date, timezone: string): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: 'numeric',
    hour12: false,
    weekday: 'short',
  }).formatToParts(startedAt);

  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const weekday = parts.find((p) => p.type === 'weekday')?.value ?? '';

  if (weekday === 'Sat' || weekday === 'Sun') return true;
  return hour < OPEN_HOUR || hour >= CLOSE_HOUR;
}

/**
 * Store one call. Idempotent on `provider_call_id` — Vapi retries on any non-2xx, and a
 * retried webhook must not double a client's call count.
 *
 * Returns undefined when the place_id names no business in this workspace: a call for
 * someone who isn't a client is either a misconfiguration or a spoofed webhook, and
 * either way it is not data.
 */
export async function recordCallEvent(
  event: VapiCallEvent,
): Promise<{ id: string; afterHours: boolean } | undefined> {
  const workspaceId = currentWorkspaceId();

  const context = await queryOne<{ timezone: string }>(
    `SELECT w.timezone FROM workspaces w
       JOIN businesses b ON b.workspace_id = w.id
      WHERE w.id = $1 AND b.place_id = $2`,
    [workspaceId, event.placeId],
  );
  if (!context) return undefined;

  const afterHours = isAfterHours(event.startedAt, context.timezone);

  const rows = await query<{ id: string }>(
    `INSERT INTO client_call_events
       (workspace_id, place_id, provider_call_id, started_at, duration_s, after_hours, booked, raw)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (provider_call_id) DO NOTHING
     RETURNING id`,
    [
      workspaceId, event.placeId, event.providerCallId, event.startedAt,
      event.durationS, afterHours, event.booked, JSON.stringify(event.raw),
    ],
  );

  // No row means the conflict clause fired: already recorded, which is a success.
  return { id: rows[0]?.id ?? 'duplicate', afterHours };
}

export interface ClientHealth {
  placeId: string;
  name: string;
  plan: string | null;
  mrr: number | null;
  clientSince: Date | null;
  tenureDays: number | null;
  stage: string;
  calls30d: number;
  afterHours30d: number;
  booked30d: number;
  callsPrev30d: number;
  avgHandleS: number | null;
  lastCallAt: Date | null;
  lastContactedAt: Date | null;
}

/** The client health screen: tenure, plan, usage, and the trend that precedes churn. */
export async function getClientHealth(): Promise<ClientHealth[]> {
  const workspaceId = currentWorkspaceId();
  return query<ClientHealth>(
    `SELECT b.place_id                                        AS "placeId",
            b.name,
            b.plan,
            b.mrr,
            b.client_since                                    AS "clientSince",
            EXTRACT(DAY FROM now() - b.client_since)::int     AS "tenureDays",
            b.stage,
            count(e.id) FILTER (WHERE e.started_at >= now() - interval '30 days')::int AS "calls30d",
            count(e.id) FILTER (WHERE e.started_at >= now() - interval '30 days'
                                  AND e.after_hours)::int      AS "afterHours30d",
            count(e.id) FILTER (WHERE e.started_at >= now() - interval '30 days'
                                  AND e.booked)::int           AS "booked30d",
            count(e.id) FILTER (WHERE e.started_at <  now() - interval '30 days'
                                  AND e.started_at >= now() - interval '60 days')::int AS "callsPrev30d",
            avg(e.duration_s) FILTER (WHERE e.started_at >= now() - interval '30 days')::int AS "avgHandleS",
            max(e.started_at)                                 AS "lastCallAt",
            b.last_contacted_at                               AS "lastContactedAt"
       FROM businesses b
       LEFT JOIN client_call_events e
         ON e.workspace_id = b.workspace_id AND e.place_id = b.place_id
      WHERE b.workspace_id = $1
        AND b.stage IN ('client','upsell_targeted','expanded','churn_risk','churned')
      GROUP BY b.place_id, b.name, b.plan, b.mrr, b.client_since, b.stage, b.last_contacted_at
      ORDER BY b.mrr DESC NULLS LAST, b.client_since ASC`,
    [workspaceId],
  );
}
