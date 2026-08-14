# Growth Engine — Architecture

## What this is

The customer-acquisition command center for Growth Engine. It finds local businesses,
builds an evidence-based audit for each, produces a personalized video, runs outreach,
and tracks every lead through to retained client.

**It is not a product for sale.** Growth Engine sells what this produces — clients,
filled pipeline, and eventually outreach as a service — never the software itself.
That decision removes a whole category of work: no billing, no signup, no plan tiers,
no customer support surface, no obligation to keep someone else's install alive.

## The one rule that shapes everything

There is a single core, and three ways to reach it.

```
   Dashboard UI          Hermes (MCP)           Scheduler / cron
        │                     │                        │
        └──────────────┬──────┴────────────────────────┘
                       ▼
              packages/core/services
     runDiscovery · buildAudit · queueOutreach · listApprovals
     approve · reject · getPipeline · getCosts · pauseAgents
                       │
              agents · lib · integrations
                       ▼
                Postgres + Qdrant
```

**The services layer is the only place an operation is defined.** The dashboard is an
adapter. The MCP server is an adapter. The scheduler is an adapter. None of them
contain business logic, and none of them may reach past services into the agents or
the database directly.

The reason is not tidiness. It's that every guardrail — approval gates, suppression
checks, budget ceilings, stage-transition validation — has to sit *below* the fork.
A rule enforced in a React component is a rule Hermes doesn't have. A rule enforced
in the MCP tool is a rule the scheduler doesn't have. Put it in services and all three
inherit it, permanently.

If you find yourself writing the same check in two adapters, that check is in the
wrong place.

## Guardrails and where they live

All of these are in `packages/core`, below the fork:

| Guardrail | Module | What it prevents |
|---|---|---|
| `requireApproved(id, kind)` | `approvals.ts` | Anything reaching a real business unreviewed |
| `assertNotSuppressed()` | `suppression.ts` | Contacting opt-outs, clients, competitors |
| `assertBudget()` | `activities.ts` | Metered APIs draining spend unattended |
| `transitionStage()` | `lifecycle.ts` | Illegal or unlogged pipeline moves |
| `makeDetailsLimiter()` | `integrations/places.ts` | A loop burning the Places allowance |
| `benchmarks_verified` | `verticals` table | Unsubstantiated dollar claims about a business |

## MCP design rules

The MCP server exists so Hermes can drive the pipeline conversationally — "what's in
the queue", "run discovery on HVAC", "why did this lead score 71". That's genuinely
better than clicking for those questions.

**Read and build tools are fine. Send tools do not exist.**

Exposed: `run_discovery`, `build_audit`, `list_approvals`, `get_pipeline`,
`get_business`, `explain_score`, `get_costs`, `queue_outreach`, `pause_agents`.

Not exposed, at any point: `send_email`, `approve`, `delete_business`, anything that
writes to a stranger's inbox or clears a review gate. `queue_outreach` puts a message
in the approval queue; a human approves it in the dashboard. An agent with a send tool
and a bad afternoon is a deliverability incident that can't be undone.

Every MCP tool is a thin call into `packages/core/services`. If a tool needs logic
that isn't already in services, add it to services first.

## Workflow tools vs. this

n8n is already running on VPS2 and stays useful — for **glue**, not logic:

- Webhook receivers: Vapi call events, Gmail push notifications, video watch pings
- Cron triggers that call the Growth Engine API
- Notifications to phone/Slack when the approval queue fills

**If it makes a decision, it's code.** Scored ranking, conditional branching, lifecycle
state, and revenue modelling belong in `packages/core` where they can be tested,
diffed, and reviewed — not in a GUI.

## Workspaces (not tenants)

Core tables carry a `workspace_id`, and a business is keyed on `(workspace_id, place_id)`.

This is for **reuse, not security.** One operator, no logins, no row-level security.
But the moment you run a campaign for a client, test a second vertical in Denver
without polluting the-target-market data, or A/B a different scoring model, you need
separated data. Adding the column now is trivial; changing a primary key and every
foreign key that references it later is not.

Default workspace: `workspace`.

## Deployment

| Box | Specs | Runs |
|---|---|---|
| **VPS1** | KVM2 · 2 vCPU · 8 GB · 100 GB | Postgres, API, dashboard, MCP server, scheduler |
| **VPS2** | KVM4 · 4 vCPU · 16 GB · 200 GB | Existing Hermes/SMC/n8n/Cyph3r · nginx video hosting · secondary render worker |
| **Desktop** | — | Development · primary render worker |

Renders go through a job queue with pullable workers, so the desktop is **optional,
never required**. If the pipeline stalls when your machine sleeps, the design is wrong.

VPS1 is deliberately the small box: it does coordination, not heavy work, and it needs
to stay responsive. A 1080p Remotion render will saturate every core it can reach, so
it never runs beside Postgres.

Video storage runs roughly 1 GB/week at 15–20 audits. VPS2's 200 GB is comfortable with
a retention policy that prunes videos for dead leads after a few months.

## Package map

- `packages/core` — domain logic, agents, integrations, and the services layer. Everything else depends on this; it depends on nothing else.
- `packages/api` — HTTP server (Fastify) and the scheduler. Thin.
- `packages/mcp` — MCP server for Hermes. Thin.
- `packages/worker` — job queue consumer: renders, enrichment, scheduled touches.
- `packages/dashboard` — the UI. Approval queue first, pipeline board second.
- `packages/video` — Remotion project. Runs on render workers only.
