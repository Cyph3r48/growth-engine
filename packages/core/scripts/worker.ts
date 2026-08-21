/**
 * The job worker.
 *
 *   npm run worker                          # claims only unrestricted work
 *   WORKER_CAPABILITIES=render npm run worker
 *
 * Run one per box. Renders are sequential on purpose — Remotion parallelises frames
 * inside a single render via --concurrency, and running whole renders alongside each
 * other on top of that just thrashes RAM at ~2 GB per Chromium instance.
 *
 * A box only claims renders if you tell it to. VPS1 runs Postgres and the API; a 1080p
 * render there starves the database, so VPS1's worker gets no capabilities and the
 * render box gets `render`.
 */
import { hostname } from 'node:os';
import { withDefaultWorkspace, closePool } from '../src/db.js';
import { config } from '../src/config.js';
import { claim, complete, fail, heartbeat, reapStale, isPaused } from '../src/jobs.js';
import { renderVideo } from '../src/agents/video.js';
import { runLifecycleSweep } from '../src/agents/lifecycle.js';
import { runUpsellSweep } from '../src/agents/upsell.js';
import type { Job, JobKind } from '../src/schema.js';

const WORKER_ID = process.env.WORKER_ID ?? `${hostname()}:${process.pid}`;
const CAPABILITIES = (process.env.WORKER_CAPABILITIES ?? '')
  .split(',')
  .map((c) => c.trim())
  .filter(Boolean);

/** How long to wait before asking for work again when the queue is empty. */
const IDLE_POLL_MS = Number(process.env.WORKER_POLL_MS ?? 2000);
/** Well inside jobs.STALE_AFTER_SECONDS, so a healthy render is never reaped. */
const HEARTBEAT_MS = 30_000;

type Handler = (job: Job) => Promise<Record<string, unknown>>;

const HANDLERS: Record<JobKind, Handler> = {
  render_video: async (job) => {
    const approvalId = job.payload.approvalId;
    if (typeof approvalId !== 'string') {
      throw new Error('render_video needs an approvalId in its payload');
    }
    return { ...(await renderVideo({ approvalId })) };
  },

  // Both sweeps are pure time-and-count rules, so they need no capability and any box
  // can run them. Re-running one changes nothing, which is what makes them safe to
  // schedule bluntly rather than exactly-once.
  lifecycle_sweep: async () => ({ ...(await runLifecycleSweep()) }),
  upsell_sweep: async () => ({ ...(await runUpsellSweep()) }),
};

let stopping = false;

async function runOne(job: Job): Promise<void> {
  console.log(`[${WORKER_ID}] ${job.kind} ${job.id} (attempt ${job.attempts}/${job.max_attempts})`);

  // The handler doesn't have to know it's being watched. A render can go minutes
  // between anything worth logging and would otherwise look dead to reapStale().
  const beat = setInterval(() => {
    heartbeat(job.id).catch((err) => console.error('[worker] heartbeat failed:', err));
  }, HEARTBEAT_MS);

  try {
    const handler = HANDLERS[job.kind];
    if (!handler) throw new Error(`No handler for job kind "${job.kind}"`);

    const result = await handler(job);
    await complete(job.id, result);
    console.log(`[${WORKER_ID}] done ${job.id}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const { willRetry } = await fail(job.id, message);
    console.error(`[${WORKER_ID}] ${willRetry ? 'retrying' : 'FAILED'} ${job.id}: ${message}`);
  } finally {
    clearInterval(beat);
  }
}

async function main(): Promise<void> {
  console.log(
    `[${WORKER_ID}] worker up · workspace ${config.defaultWorkspace} · ` +
      `capabilities [${CAPABILITIES.join(', ') || 'none'}]`,
  );

  await withDefaultWorkspace(async () => {
    let announcedPause = false;

    while (!stopping) {
      const reaped = await reapStale();
      if (reaped) console.warn(`[${WORKER_ID}] requeued ${reaped} stale job(s)`);

      const job = await claim(WORKER_ID, CAPABILITIES);

      if (job) {
        announcedPause = false;
        await runOne(job);
        continue;
      }

      // claim() returns nothing both when the queue is empty and when the kill switch
      // is on. Say which, once, or a paused worker looks identical to an idle one.
      if (!announcedPause && (await isPaused())) {
        console.warn(`[${WORKER_ID}] agents are paused — claiming nothing until resumed`);
        announcedPause = true;
      }

      await new Promise((r) => setTimeout(r, IDLE_POLL_MS));
    }
  });
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) process.exit(1); // second one means they mean it
    stopping = true;
    console.log(`\n[${WORKER_ID}] finishing current job, then exiting. Ctrl-C again to force.`);
  });
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(closePool);
