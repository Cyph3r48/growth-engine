/**
 * The public video host. This is the only surface a prospect ever touches.
 *
 * It is a **separate app from `packages/api` on purpose.** The API is the operator's
 * console — it can approve sends, read every business, and it runs unauthenticated on
 * loopback because one operator on a laptop is its whole threat model. This has to face
 * the open internet. Putting a public route inside that app would mean exposing the
 * console to reach the landing page, and the first person to find `/api/approvals` could
 * approve outreach on our behalf.
 *
 * So: two processes, one shared services layer, and this one can only ever resolve a
 * single unguessable token to a single video. It cannot list, enumerate, or approve.
 * BUILD_SPEC puts it on VPS2 alongside the renders; WP-12 gives it nginx and a
 * certificate.
 */
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

import { timingSafeEqual } from 'node:crypto';

import {
  getVideoByToken, recordWatchEvent, isWatchEvent, shutdown, ingestCallEvent,
} from '@growth-engine/core/services';
import { parseVapiWebhook } from '@growth-engine/core';

import { landingPage, notFoundPage } from './page.js';

const PORT = Number(process.env.WEB_PORT ?? 4100);
/**
 * Loopback by default, like the API. WP-12 puts nginx in front and flips this — until
 * then there is no TLS, and an audit link is not something to serve over plain http.
 */
const HOST = process.env.WEB_HOST ?? '127.0.0.1';

/**
 * Only trust X-Forwarded-For when something we control is setting it. Left on by
 * default, any caller could pick their own address and the viewer hash would be
 * meaningless — worse than not having one, because it would look real.
 */
const TRUST_PROXY = process.env.TRUST_PROXY === '1';

const WORKSPACE = process.env.WORKSPACE ?? 'workspace';

/**
 * Vapi's shared secret, sent as `x-vapi-secret`. With none configured the endpoint
 * refuses every call rather than accepting anonymous writes — client call history is
 * upsell evidence and churn signal, and an open endpoint lets anyone author both.
 */
const VAPI_SECRET = process.env.VAPI_WEBHOOK_SECRET;

const app = Fastify({
  logger: { level: process.env.LOG_LEVEL ?? 'warn' },
  trustProxy: TRUST_PROXY,
});

// serve:false — nothing is exposed by directory. Every file goes out through a route
// that resolved a token first, so the render output directory is never browsable.
await app.register(fastifyStatic, { root: resolve('/'), serve: false });

app.get('/health', async () => ({ ok: true }));

app.get('/a/:token', async (request, reply) => {
  const { token } = request.params as { token: string };
  const found = await getVideoByToken(token);

  if (!found) return reply.code(404).type('text/html').send(notFoundPage());

  return reply.type('text/html').send(
    landingPage({
      token,
      businessName: found.businessName,
      hasPoster: Boolean(found.video.poster_url),
      durationS: found.video.duration_s,
    }),
  );
});

app.get('/a/:token/video.mp4', async (request, reply) => {
  const { token } = request.params as { token: string };
  const found = await getVideoByToken(token);
  if (!found?.video.url) return reply.code(404).send({ error: 'not found' });

  return sendLocalFile(reply, found.video.url, 'video/mp4');
});

app.get('/a/:token/poster.jpg', async (request, reply) => {
  const { token } = request.params as { token: string };
  const found = await getVideoByToken(token);
  if (!found?.video.poster_url) return reply.code(404).send({ error: 'not found' });

  return sendLocalFile(reply, found.video.poster_url, 'image/jpeg');
});

/**
 * One player event.
 *
 * Always 204, whether the token was real or not. A public endpoint that answers
 * differently for a valid and an invalid token is an oracle for guessing them, and the
 * page has nothing useful to do with the answer either way.
 *
 * ponytail: no rate limiting. The token is unguessable and the write is one small row,
 * but nothing stops a caller who has a real link from looping on it. nginx `limit_req`
 * is the right layer and WP-12 owns nginx.
 */
app.post('/a/:token/event', async (request, reply) => {
  const { token } = request.params as { token: string };
  const body = (request.body ?? {}) as { kind?: unknown; pct?: unknown };

  if (typeof body.kind === 'string' && isWatchEvent(body.kind)) {
    await recordWatchEvent({
      token,
      kind: body.kind,
      pct: typeof body.pct === 'number' ? body.pct : null,
      ip: request.ip,
      userAgent: request.headers['user-agent'],
    });
  }

  return reply.code(204).send();
});

/**
 * Vapi call events (BUILD_SPEC §6.6).
 *
 * Warm only. This records that a client's own inbound line took a call; nothing here can
 * place one, and no cold path exists to add to.
 *
 * It lives on the public host because Vapi has to reach it, and it is the one route here
 * that writes something an operator will later read. That is exactly why it is the one
 * route with a secret.
 */
app.post('/hooks/vapi', async (request, reply) => {
  if (!VAPI_SECRET) return reply.code(503).send({ error: 'ingestion is not configured' });

  const provided = String(request.headers['x-vapi-secret'] ?? '');
  const expected = VAPI_SECRET;
  const ok =
    provided.length === expected.length &&
    timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
  if (!ok) return reply.code(401).send({ error: 'unauthorized' });

  const parsed = parseVapiWebhook(request.body);
  // Acknowledge what we don't understand. Vapi retries any non-2xx indefinitely, so a
  // shape we can't read would otherwise become a permanent redelivery loop.
  if (!parsed) return reply.code(202).send({ ignored: true });

  const placeId = placeIdFrom(request.body);
  if (!placeId) return reply.code(202).send({ ignored: 'no placeId in metadata' });

  const stored = await ingestCallEvent(WORKSPACE, { ...parsed, placeId });
  return reply.code(202).send({ recorded: Boolean(stored), afterHours: stored?.afterHours ?? null });
});

/** Which client the call belongs to. Set as Vapi assistant metadata at provisioning. */
function placeIdFrom(body: unknown): string | undefined {
  const m = (body as any)?.message ?? body;
  const id = m?.call?.metadata?.placeId ?? m?.metadata?.placeId ?? m?.call?.assistantOverrides?.metadata?.placeId;
  return typeof id === 'string' && id ? id : undefined;
}

app.setNotFoundHandler((_request, reply) => reply.code(404).type('text/html').send(notFoundPage()));

/**
 * Serve a file the render worker wrote.
 *
 * The path comes out of our own database, but it is still resolved and existence-checked
 * before use: this process is internet-facing, and "the database is trusted" is exactly
 * the assumption that turns one bad write into arbitrary file reads.
 */
function sendLocalFile(reply: any, filePath: string, contentType: string) {
  const absolute = resolve(filePath);
  if (!existsSync(absolute)) {
    return reply.code(404).send({ error: 'the file is not on this box' });
  }
  // sendFile handles Range requests, which is what makes seeking work.
  return reply.type(contentType).sendFile(basename(absolute), dirname(absolute));
}

const close = async () => {
  await app.close();
  await shutdown();
  process.exit(0);
};
process.on('SIGINT', close);
process.on('SIGTERM', close);

await app.listen({ port: PORT, host: HOST });
console.log(`Video host on http://${HOST}:${PORT}  ·  landing pages at /a/{token}`);
if (HOST !== '127.0.0.1' && !TRUST_PROXY) {
  console.warn(`!  Listening on ${HOST} without TRUST_PROXY=1 — viewer hashes will all be the proxy's address.`);
}
