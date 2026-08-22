/**
 * The MCP tool surface — every tool is a thin wrapper over one services function.
 *
 * **What is deliberately absent is the design.** There is no `send_email`, no `approve`,
 * no `reject`, no `delete_*`. Approval stays a human action taken in the dashboard, and
 * an agent that can clear its own review gate has no review gate. Hermes can ask this
 * server to *do research and propose*; it cannot make anything reach a business.
 *
 * Results come back as JSON in a text block rather than `structuredContent`. Declaring an
 * `outputSchema` for every read-only shape here would be a second copy of the services
 * types, maintained by hand, that drifts the first time someone adds a column.
 */
import { z } from 'zod';
import {
  runDiscovery, buildAudit, listApprovals, getPipeline, getBusiness, explainScore,
  getCosts, queueOutreach, pauseAgents, agentsPaused, listJobs, getClientHealth,
  runLifecycleSweep,
} from '@growth-engine/core/services';

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: z.ZodRawShape;
  handler: (args: any, workspace: string) => Promise<unknown>;
}

/*
 * There is a test in packages/core/test/guardrails.ts that reads this file and fails if
 * it references any services function capable of approving, sending, suppressing, moving
 * a stage, or reading a setting — or defines a tool whose name looks like one. The
 * separation between "an agent may ask" and "a human must approve" is the whole safety
 * model, and it is one careless import away from being gone. Don't route around it;
 * if a new tool genuinely needs one of those, that is a conversation, not a diff.
 */

export const TOOLS: ToolDef[] = [
  {
    name: 'run_discovery',
    description:
      'Find and score local businesses in one vertical, then rank them. Spends Google ' +
      'Places quota. Leads above the qualifying threshold move to `qualified`; leads ' +
      'between the floor and the threshold get a borderline_lead item for a human. ' +
      'Call this when asked to find new leads or refresh a market.',
    inputSchema: {
      vertical: z.string().describe('Vertical slug, e.g. "hvac" or "medspa"'),
      city: z.string().optional().describe('Defaults to the workspace market'),
      radiusMeters: z.number().int().positive().optional(),
      targetCount: z.number().int().positive().optional().describe('How many to qualify, sized to outreach capacity'),
      fromLeads: z.boolean().optional().describe('Resolve the hand-researched names in data/leads.json instead of searching the category'),
    },
    handler: (a, ws) => runDiscovery(ws, a),
  },
  {
    name: 'build_audit',
    description:
      'Build a reviewable audit for one qualified business and put it in the approval ' +
      'queue. Refuses if the vertical benchmarks are unverified, or if no recent review ' +
      'supports a finding — both refusals are intended. It does not send anything.',
    inputSchema: { placeId: z.string().describe('The canonical Google place_id') },
    handler: (a, ws) => buildAudit(ws, a.placeId),
  },
  {
    name: 'list_approvals',
    description:
      'What is waiting on a human right now. Call this when asked what needs review or ' +
      'what is outstanding. Read-only — approving is a dashboard action and is not ' +
      'available through this server.',
    inputSchema: {
      kind: z.enum(['audit', 'audit_video', 'outreach_message', 'reply_draft', 'upsell_offer', 'borderline_lead'])
        .optional().describe('Omit for everything pending'),
    },
    handler: (a, ws) => listApprovals(ws, a.kind),
  },
  {
    name: 'get_pipeline',
    description:
      'Every business and the stage it sits at, with days-in-stage and a stale flag. ' +
      'Call this for "where does X stand" or "what is going cold".',
    inputSchema: {
      vertical: z.string().optional(),
      stage: z.string().optional().describe('Filter to one lifecycle stage'),
    },
    handler: (a, ws) => getPipeline(ws, a),
  },
  {
    name: 'get_business',
    description:
      'The full record for one business: its audits, videos, messages, stage history and ' +
      'agent activity. Call this before answering anything specific about one lead.',
    inputSchema: { placeId: z.string() },
    handler: (a, ws) => getBusiness(ws, a.placeId),
  },
  {
    name: 'explain_score',
    description:
      'Why a business scored what it scored — each factor, its weight and its ' +
      'contribution. Call this when asked why a lead did or did not qualify.',
    inputSchema: { placeId: z.string() },
    handler: (a, ws) => explainScore(ws, a.placeId),
  },
  {
    name: 'get_costs',
    description:
      'Spend by service against its cap, plus cost per lead, per audit and per client. ' +
      'Call this for any question about what the system is costing.',
    inputSchema: { days: z.number().int().positive().optional().describe('Window, default 30') },
    handler: (a, ws) => getCosts(ws, a.days),
  },
  {
    name: 'get_alerts',
    description:
      'Everything that needs a person: leads gone cold, clients at churn risk, failed ' +
      'jobs, and the size of the approval queue. Poll this on a schedule — it is the ' +
      'notification path, and without it these sit silently in a dashboard nobody opens.',
    inputSchema: {},
    handler: async (_a, ws) => {
      const [pipeline, clients, jobs, pending, paused] = await Promise.all([
        getPipeline(ws, {}),
        getClientHealth(ws),
        listJobs(ws, 'failed'),
        listApprovals(ws),
        agentsPaused(ws),
      ]);
      return {
        agentsPaused: paused,
        approvalsPending: pending.length,
        staleLeads: pipeline
          .filter((c) => c.stale)
          .map((c) => ({ placeId: c.place_id, name: c.name, stage: c.stage, daysInStage: c.days_in_stage })),
        churnRisk: clients
          .filter((c) => c.stage === 'churn_risk')
          .map((c) => ({ placeId: c.placeId, name: c.name, calls30d: c.calls30d, callsPrev30d: c.callsPrev30d })),
        failedJobs: jobs.map((j) => ({ id: j.id, kind: j.kind, error: j.last_error })),
      };
    },
  },
  {
    name: 'run_lifecycle_sweep',
    description:
      'Apply the time-driven rules once: leads that went quiet, dead leads whose ' +
      'cooling-off elapsed, clients whose call volume collapsed. Idempotent, contacts ' +
      'nobody. Safe to call on a schedule.',
    inputSchema: {},
    handler: (_a, ws) => runLifecycleSweep(ws),
  },
  {
    name: 'queue_outreach',
    description:
      'Put a drafted message in the approval queue for one business. It does not send — ' +
      'sending requires a separately approved item and no tool here reaches a send path.',
    inputSchema: {
      placeId: z.string(),
      touchNumber: z.number().int().positive().optional(),
    },
    handler: (a, ws) => queueOutreach(ws, a.placeId, a.touchNumber ? { touchNumber: a.touchNumber } : {}),
  },
  {
    name: 'pause_agents',
    description:
      'The kill switch. Pausing stops every worker on every box claiming new work; ' +
      'jobs already running finish. Use it when something looks wrong and you want the ' +
      'pipeline stopped before a human looks.',
    inputSchema: { paused: z.boolean().describe('true to pause, false to resume') },
    handler: async (a, ws) => {
      await pauseAgents(ws, a.paused);
      return { paused: a.paused };
    },
  },
];
