/**
 * The HTTP surface. An adapter, nothing more.
 *
 * Every route here is a call into `@growth-engine/core/services` and a status code.
 * There is no business logic in this package on purpose: approval gates, suppression,
 * budget ceilings, and stage validation all live below the services fork so the
 * dashboard, the MCP server, and the scheduler inherit them identically. A rule enforced
 * in a route handler is a rule Hermes doesn't have.
 *
 * If a handler here needs data services doesn't expose, add it to services.
 */
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

import {
  listApprovals, getApproval, approveItem, rejectItem,
  getPipeline, getBusiness, explainScore, getCosts, moveStage, shutdown,
  listSettings, setSetting, clearSetting, settingsSecretConfigured,
  listJobs, pauseAgents, agentsPaused,
  getFunnel, getScoreCalibration, getSegmentPerformance, getWatchVsReply, getActivityFeed,
  getClientHealth, runLifecycleSweep, runUpsellSweep,
} from '@growth-engine/core/services';
import { STAGES, type ApprovalKind, type JobStatus, type Stage } from '@growth-engine/core';

const WORKSPACE = process.env.WORKSPACE ?? 'workspace';
const PORT = Number(process.env.API_PORT ?? 4000);

/**
 * Bound to loopback by default. One operator, no TLS yet — this must not listen on a
 * public interface until WP-12 puts nginx and a certificate in front of it. Setting
 * API_TOKEN turns on bearer auth for when it does.
 */
const HOST = process.env.API_HOST ?? '127.0.0.1';
const TOKEN = process.env.API_TOKEN;

const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'warn' } });

app.addHook('onRequest', async (request, reply) => {
  if (!TOKEN) return; // loopback-only development
  if (request.url === '/health' || !request.url.startsWith('/api/')) return;

  const provided = request.headers.authorization?.replace(/^Bearer /, '');
  if (provided !== TOKEN) return reply.code(401).send({ error: 'unauthorized' });
});

app.get('/health', async () => ({ ok: true, workspace: WORKSPACE }));

// --- the approval queue: the reason this app exists -------------------------------

app.get('/api/approvals', async (request) => {
  const { kind } = request.query as { kind?: ApprovalKind };
  return { approvals: await listApprovals(WORKSPACE, kind) };
});

app.get('/api/approvals/:id', async (request, reply) => {
  const { id } = request.params as { id: string };
  const approval = await getApproval(WORKSPACE, id);
  if (!approval) return reply.code(404).send({ error: 'not found' });

  // The queue shows the item beside the business it's about — reviewing an audit
  // without the record in front of you is how a wrong claim gets approved. The score
  // breakdown rides along because the arc in the header encodes it.
  if (!approval.place_id) return { approval, business: null, score: null };

  const [detail, score] = await Promise.all([
    getBusiness(WORKSPACE, approval.place_id),
    explainScore(WORKSPACE, approval.place_id),
  ]);
  return { approval, business: detail?.business ?? null, score: score ?? null };
});

app.post('/api/approvals/:id/approve', async (request, reply) => {
  const { id } = request.params as { id: string };
  const { by, editedPayload } = request.body as {
    by?: string;
    editedPayload?: Record<string, unknown>;
  };

  try {
    return await approveItem(WORKSPACE, id, { by: by ?? 'human', ...(editedPayload ? { editedPayload } : {}) });
  } catch (err) {
    return reply.code(400).send({ error: message(err) });
  }
});

app.post('/api/approvals/:id/reject', async (request, reply) => {
  const { id } = request.params as { id: string };
  const { by, reason } = request.body as { by?: string; reason?: string };

  // Mandatory reason is enforced in services and in the database. Checking it here too
  // is only so the operator gets a useful message instead of a 400 from Postgres.
  if (!reason?.trim()) return reply.code(400).send({ error: 'a rejection reason is required' });

  try {
    return await rejectItem(WORKSPACE, id, { by: by ?? 'human', reason });
  } catch (err) {
    return reply.code(400).send({ error: message(err) });
  }
});

// --- read-only context ------------------------------------------------------------

app.get('/api/pipeline', async (request) => {
  const { vertical, stage } = request.query as { vertical?: string; stage?: Stage };
  return { pipeline: await getPipeline(WORKSPACE, { ...(vertical ? { vertical } : {}), ...(stage ? { stage } : {}) }) };
});

app.get('/api/business/:placeId', async (request, reply) => {
  const { placeId } = request.params as { placeId: string };
  const detail = await getBusiness(WORKSPACE, placeId);
  if (!detail) return reply.code(404).send({ error: 'not found' });
  return { ...detail, score: await explainScore(WORKSPACE, placeId) };
});

// --- the queue and the kill switch ------------------------------------------------

app.get('/api/jobs', async (request) => {
  const { status } = request.query as { status?: JobStatus };
  return { jobs: await listJobs(WORKSPACE, status), paused: await agentsPaused(WORKSPACE) };
});

/**
 * The kill switch the dashboard rail has always shown. It stops workers claiming new
 * work on every box, not just this one — which is the whole reason it had to wait for
 * the job queue to exist before it could mean anything.
 */
app.get('/api/agents', async () => ({ paused: await agentsPaused(WORKSPACE) }));

app.post('/api/agents/pause', async (request, reply) => {
  const { paused } = request.body as { paused?: boolean };
  if (typeof paused !== 'boolean') {
    return reply.code(400).send({ error: 'paused must be true or false' });
  }
  await pauseAgents(WORKSPACE, paused);
  return { paused };
});

// --- performance and activity (BUILD_SPEC 8.3, 8.4, 8.5) --------------------------

app.get('/api/performance', async (request) => {
  const { by } = request.query as { by?: 'finding_type' | 'vertical' };
  const [funnel, calibration, segments, watch] = await Promise.all([
    getFunnel(WORKSPACE),
    getScoreCalibration(WORKSPACE),
    getSegmentPerformance(WORKSPACE, by === 'vertical' ? 'vertical' : 'finding_type'),
    getWatchVsReply(WORKSPACE),
  ]);
  return { funnel, calibration, segments, watch, segmentedBy: by ?? 'finding_type' };
});

app.get('/api/activity', async (request) => {
  const { agent, limit } = request.query as { agent?: string; limit?: string };
  return {
    activity: await getActivityFeed(WORKSPACE, {
      ...(agent ? { agent } : {}),
      ...(limit ? { limit: Number(limit) } : {}),
    }),
    jobs: await listJobs(WORKSPACE),
    paused: await agentsPaused(WORKSPACE),
  };
});

app.get('/api/clients', async () => ({ clients: await getClientHealth(WORKSPACE) }));

/**
 * Run the time-driven rules now instead of waiting for the worker. Both sweeps are
 * idempotent and neither contacts anyone — the upsell sweep's only output is a draft in
 * the approval queue.
 */
app.post('/api/sweep', async (request, reply) => {
  const { upsell } = request.body as { upsell?: boolean };
  try {
    const lifecycle = await runLifecycleSweep(WORKSPACE);
    return { lifecycle, upsell: upsell ? await runUpsellSweep(WORKSPACE) : null };
  } catch (err) {
    return reply.code(400).send({ error: message(err) });
  }
});

app.get('/api/costs', async (request) => {
  const { days } = request.query as { days?: string };
  return await getCosts(WORKSPACE, days ? Number(days) : undefined);
});

app.post('/api/business/:placeId/stage', async (request, reply) => {
  const { placeId } = request.params as { placeId: string };
  const { to, by, reason } = request.body as { to?: string; by?: string; reason?: string };

  if (!to || !(STAGES as readonly string[]).includes(to)) {
    return reply.code(400).send({ error: `stage must be one of: ${STAGES.join(', ')}` });
  }

  try {
    // Validated by transitionStage exactly as an agent's move would be — a human drag
    // is still an illegal transition if the state machine says so.
    return await moveStage(WORKSPACE, placeId, to as Stage, {
      by: by ?? 'human',
      ...(reason ? { reason } : {}),
    });
  } catch (err) {
    return reply.code(400).send({ error: message(err) });
  }
});

// --- settings ---------------------------------------------------------------------
//
// Values are write-only from here. A stored secret is never returned — the list carries
// its source and a masked tail, nothing more.

app.get('/api/settings', async () => ({
  settings: await listSettings(WORKSPACE),
  // Without this, secrets can't be stored at all and the screen has to say so.
  encryptionReady: settingsSecretConfigured(),
}));

app.post('/api/settings', async (request, reply) => {
  const { key, value } = request.body as { key?: string; value?: string };
  if (!key) return reply.code(400).send({ error: 'key is required' });

  try {
    if (value === undefined || value.trim() === '') {
      await clearSetting(WORKSPACE, key);
    } else {
      await setSetting(WORKSPACE, key, value);
    }
    return { settings: await listSettings(WORKSPACE), encryptionReady: settingsSecretConfigured() };
  } catch (err) {
    return reply.code(400).send({ error: message(err) });
  }
});

// --- the dashboard ----------------------------------------------------------------

const DASHBOARD_DIST = fileURLToPath(new URL('../../dashboard/dist/', import.meta.url));

if (existsSync(DASHBOARD_DIST)) {
  await app.register(fastifyStatic, { root: DASHBOARD_DIST });
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
    return reply.sendFile('index.html');
  });
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const close = async () => {
  await app.close();
  await shutdown();
  process.exit(0);
};
process.on('SIGINT', close);
process.on('SIGTERM', close);

await app.listen({ port: PORT, host: HOST });
console.log(`Growth Engine API on http://${HOST}:${PORT}`);
console.log(
  existsSync(DASHBOARD_DIST)
    ? `Dashboard:  http://${HOST}:${PORT}`
    : `Dashboard not built — run \`npm run build -w @growth-engine/dashboard\`, or ` +
      `\`npm run dashboard\` for the dev server.`,
);
if (!TOKEN && HOST !== '127.0.0.1') {
  console.warn(`\n!  Listening on ${HOST} with no API_TOKEN set. Anyone who can reach this port can approve sends.`);
}
