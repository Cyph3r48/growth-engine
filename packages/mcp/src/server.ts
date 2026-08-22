/**
 * The MCP server — how Hermes reaches the Growth Engine.
 *
 * The VISION is explicit about the relationship: the Growth Engine is a standalone app
 * with its own database, and Hermes is a *client* that queues tasks and pulls results —
 * never the thing storing the data. That is what keeps Hermes's own memory from filling
 * with client and campaign records it never needed to hold. Same pattern it already has
 * with the Cyph3r MCP server.
 *
 * Three properties matter more than anything else here:
 *
 *   1. **Every tool is one services call.** Guardrails — approval gates, suppression,
 *      budget ceilings, stage validation — all live below the services fork, so this
 *      adapter inherits them identically to the dashboard. A rule enforced in an MCP
 *      tool is a rule the dashboard doesn't have.
 *   2. **No tool can approve or send.** See `FORBIDDEN_TOOLS` in tools.ts.
 *   3. **It refuses to start without a token.** This one is reachable from another box
 *      by design, and an unauthenticated MCP server is a remote agent with full read
 *      access to every client record and a kill switch.
 */
import Fastify from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { shutdown } from '@growth-engine/core/services';

import { TOOLS } from './tools.js';

const PORT = Number(process.env.MCP_PORT ?? 4200);
/** Loopback by default. WP-12 puts nginx and a certificate in front before VPS2 dials in. */
const HOST = process.env.MCP_HOST ?? '127.0.0.1';
const WORKSPACE = process.env.WORKSPACE ?? 'workspace';
const TOKEN = process.env.MCP_TOKEN;

if (!TOKEN) {
  console.error(
    'MCP_TOKEN is not set. This server exposes every client record and the kill switch ' +
      'to whoever can reach the port, so it will not start without one. Generate a long ' +
      'random string, put it in .env as MCP_TOKEN, and give the same value to Hermes.',
  );
  process.exit(1);
}

const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'warn' } });

/**
 * Bearer auth on everything but /health.
 *
 * Compared in constant time: a byte-by-byte early return leaks the token one character
 * at a time to anyone who can measure the response, and this token is worth the whole
 * database.
 */
app.addHook('onRequest', async (request, reply) => {
  if (request.url === '/health') return;

  const provided = String(request.headers.authorization ?? '').replace(/^Bearer /, '');
  const ok =
    provided.length === TOKEN.length &&
    timingSafeEqual(Buffer.from(provided), Buffer.from(TOKEN));

  if (!ok) return reply.code(401).send({ error: 'unauthorized' });
});

app.get('/health', async () => ({ ok: true, workspace: WORKSPACE, tools: TOOLS.length }));

/**
 * Build a server instance with every tool registered.
 *
 * A fresh one per request, because the transport runs stateless (`sessionIdGenerator:
 * undefined`): with no session identity there is nothing to key long-lived state on, and
 * sharing one instance across concurrent callers risks crossing their request ids.
 * Registration is only closures — it costs nothing worth optimising.
 */
function buildServer(): McpServer {
  const server = new McpServer(
    { name: 'growth-engine', version: '0.1.0' },
    {
      instructions:
        'The Growth Engine Growth Engine: discovery, audits, videos, lifecycle and cost ' +
        'for one internal pipeline. Everything outbound waits for a human in the ' +
        'dashboard — nothing here can approve or send, and that is deliberate. Prefer ' +
        'get_alerts for "what needs me", get_pipeline for "where does X stand", and ' +
        'explain_score before arguing with a score.',
    },
  );

  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.inputSchema },
      async (args: Record<string, unknown>) => {
        try {
          const result = await tool.handler(args ?? {}, WORKSPACE);
          return { content: [{ type: 'text' as const, text: JSON.stringify(result ?? null, null, 2) }] };
        } catch (err) {
          // Returned as a tool error rather than thrown: a refusal (benchmarks
          // unverified, illegal stage move, budget cap) is information the caller should
          // act on, not a transport failure that hides why.
          return {
            isError: true,
            content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }],
          };
        }
      },
    );
  }

  return server;
}

app.post('/mcp', async (request, reply) => {
  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

  // Fastify has already parsed the body and must not also try to answer — the transport
  // owns the response from here.
  reply.hijack();
  reply.raw.on('close', () => {
    void transport.close();
    void server.close();
  });

  await server.connect(transport);
  await transport.handleRequest(request.raw, reply.raw, request.body);
});

/** GET and DELETE are session operations; stateless mode has no sessions to operate on. */
for (const method of ['get', 'delete'] as const) {
  app[method]('/mcp', async (_request, reply) =>
    reply.code(405).send({ error: 'this server runs stateless — use POST' }),
  );
}

const close = async () => {
  await app.close();
  await shutdown();
  process.exit(0);
};
process.on('SIGINT', close);
process.on('SIGTERM', close);

await app.listen({ port: PORT, host: HOST });
console.log(`Growth Engine MCP on http://${HOST}:${PORT}/mcp · ${TOOLS.length} tools · workspace ${WORKSPACE}`);
if (HOST !== '127.0.0.1') {
  console.warn('!  Listening off-loopback. WP-12 should put nginx and TLS in front before VPS2 dials in.');
}
