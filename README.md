# Growth Engine

Find local businesses that are quietly losing calls, prove it with their own public
reviews, and turn that proof into a short audit video — with a human approving every
word before anything happens.

Phase 1 target market: **HVAC in the-target-market**.

## The one rule

**Nothing reaches a real business without a human approving it first.** No agent can
approve, send, or spend. The approval queue is the throttle on everything — drafts
pile up there, a person decides, and there is no bypass flag anywhere in the code.

Three structural guarantees behind that rule:

- The services layer is the **only** place an operation is defined. Agents and the MCP
  server can't touch the database directly; MCP exposes 11 read/act tools and none of
  them can approve or send (a load-bearing test fails if that ever changes).
- Money rules live in the database as **CHECK constraints**, not application code —
  a bug can't spend its way past a constraint.
- **`FIXTURE_MODE=1`** runs the entire pipeline against `data/fixtures.json` (20 real
  the-target-market businesses gathered from public sources, under `fixture:` ids that
  structurally cannot be sent anything) for **$0**. The test suite sets it itself and
  never makes a network call.

## What's built

Every path from *find a business* to *rendered video waiting for approval*:

| Package | What it is |
|---|---|
| `packages/core` | Schema + guardrails, services layer, discovery/audit agents, scoring, CLI scripts |
| `packages/api` | Fastify operator API + approval queue + dashboard serving (loopback only) |
| `packages/dashboard` | The operator surface: queue, pipeline board, activity, performance, settings |
| `packages/video` | Remotion renderer + job worker (capability-gated) |
| `packages/web` | Public landing pages at `/a/{token}` with watch tracking |
| `packages/mcp` | MCP server (Streamable HTTP, bearer auth) for the Hermes side of the house |

Discovery searches and scores leads → refuses a 5-star paragon and a 3-star disaster
alike until a human looks at the borderline band. The audit agent builds a script from
evidence and **refuses honestly** (`insufficient_evidence`) when there isn't a recent
complaint review to stand on — a weak audit is worse than none. Script generation runs
on Ollama Cloud's free flash tier or Anthropic, or degrades to a template with the
reason recorded. Approving an audit queues the render inside the same transaction.

Docs: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) ·
[`docs/BUILD_PLAN.md`](docs/BUILD_PLAN.md) ·
[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) ·
[`docs/AGENT_COMPLIANCE.md`](docs/AGENT_COMPLIANCE.md) ·
The operator's journals — `MEMORY.md` (invariants + session log, the authority) and
`STATUS.md` (the one-screen scan) — are **local-only** and deliberately never committed:
they carry session state about real leads. On the operator's box they sit beside the clone
(gitignored).

## Run it locally

Requires Node 22 and a Postgres on :5433 (or edit `DATABASE_URL`).

```bash
cp .env.example .env          # then fill in the values it names
npm install
npm run dev:up                 # dev Postgres via docker compose (port 5433)
npm run migrate && npm run seed
npm test                       # 114 assertions, never spends anything

FIXTURE_MODE=1 npm run discover hvac     # full run against the 20 real fixture businesses
FIXTURE_MODE=1 npm run audit -- --all    # honest refusals where evidence is thin
npm run sweep                  # lifecycle rules; --upsell to propose offers

npm run build && npm run api             # dashboard at http://127.0.0.1:4000
WORKER_CAPABILITIES=render npm run worker # renders queued videos (Chromium lives here)
npm run web                              # public video host, /a/{token}
MCP_TOKEN=... npm run mcp                # how Hermes reaches this
```

CI: `npm run typecheck` on every push.

## Deployment

Three boxes: VPS1 (Postgres, API + dashboard behind an SSH tunnel, MCP, sweep timers,
nightly pg_dump source), VPS2 (nginx → public landing pages, dump destination), and
the desktop as the primary render worker — renders are pull-based, so the pipeline
tolerates it sleeping. The full runbook and box map: [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## Non-goals, deliberately

No owner-name guessing, no invented revenue figures (every dollar range carries its
method and sources), no quoting review text in outgoing copy, no sending without the
warm domain and physical address that CAN-SPAM requires. The planner is deliberately
last — it needs `outcomes` rows to exist first.