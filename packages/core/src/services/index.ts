/**
 * The services layer — the only place an operation is defined.
 *
 * The dashboard, the MCP server, and the scheduler are all adapters over this module.
 * None of them may reach past it into the agents or the database, because every
 * guardrail (approval gates, suppression, budget ceilings, stage validation) sits
 * *below* this fork. A rule enforced in a React component is a rule Hermes doesn't have.
 *
 * Every function takes an explicit workspace as its first argument. There is no ambient
 * default here — the CLI resolves one from env, adapters pass theirs in.
 *
 * If you find yourself writing the same check in two adapters, that check belongs here.
 */

/** Release the connection pool. Process lifecycle, not a business operation. */
export { closePool as shutdown } from '../db.js';

export {
  getPipeline,
  getBusiness,
  explainScore,
  allowedPlaceIds,
  type PipelineCard,
  type BusinessDetail,
  type ScoreExplanation,
} from './pipeline.js';

export {
  listApprovals,
  getApproval,
  approveItem,
  rejectItem,
} from './approvals.js';

export { getCosts, type CostReport, type ServiceSpend } from './costs.js';

export {
  getVideoByToken,
  recordWatchEvent,
  getWatchSummary,
  isWatchEvent,
  PROGRESS_MARKS,
  type WatchEvent,
  type VideoByToken,
  type RecordWatchResult,
  type WatchSummary,
} from './watch.js';

export {
  listSettings,
  setSetting,
  clearSetting,
  settingsSecretConfigured,
  SettingsSecretMissing,
  type SettingStatus,
  type SettingKey,
} from './settings.js';

export {
  runDiscovery,
  buildAudit,
  queueOutreach,
  pauseAgents,
  agentsPaused,
  listJobs,
  runLifecycleSweep,
  runUpsellSweep,
  getClientHealth,
  ingestCallEvent,
  moveStage,
  NotImplementedError,
  type DiscoveryInput,
  type DiscoveryResult,
  type ScoredLead,
  type AuditResult,
  type SweepResult,
  type UpsellResult,
  type UpsellCandidate,
  type ClientHealth,
} from './agents.js';

export {
  getFunnel,
  getScoreCalibration,
  getSegmentPerformance,
  getWatchVsReply,
  getActivityFeed,
  getStageAverages,
  funnelStages,
  allStages,
  type FunnelStep,
  type CalibrationBucket,
  type SegmentPerformance,
  type WatchBand,
  type ActivityRow,
  type StageAverage,
} from './performance.js';

export {
  setClientAccount,
  recordOfferOutcome,
  BILLING_STATUSES,
  OFFER_OUTCOMES,
  type AccountUpdate,
  type AccountRecord,
  type BillingStatus,
  type OfferOutcome,
} from './accounts.js';
