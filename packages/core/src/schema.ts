/**
 * Row shapes and enums shared across the package. These mirror db/migrations/001_init.sql.
 * When you change a CHECK constraint there, change the union here in the same commit.
 */

export const STAGES = [
  'discovered', 'qualified', 'rejected', 'audited', 'outreached', 'engaged',
  'no_response', 'booked', 'proposal', 'client', 'upsell_targeted', 'expanded',
  'churn_risk', 'churned', 'declined',
] as const;
export type Stage = (typeof STAGES)[number];

export const METERED_SERVICES = [
  'places', 'anthropic', 'elevenlabs', 'render', 'gmail', 'vapi',
] as const;
export type MeteredService = (typeof METERED_SERVICES)[number];

export const APPROVAL_KINDS = [
  'audit', 'audit_video', 'outreach_message', 'reply_draft', 'upsell_offer', 'borderline_lead',
] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';

export const JOB_KINDS = ['render_video', 'lifecycle_sweep', 'upsell_sweep'] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export type JobStatus = 'queued' | 'running' | 'done' | 'failed';

export interface Job {
  id: string;
  workspace_id: string;
  place_id: string | null;
  kind: JobKind;
  payload: Record<string, unknown>;
  status: JobStatus;
  /** Capability a worker must advertise to claim this. 'any' means unrestricted. */
  requires: string;
  attempts: number;
  max_attempts: number;
  run_after: Date;
  claimed_by: string | null;
  claimed_at: Date | null;
  heartbeat_at: Date | null;
  last_error: string | null;
  result: Record<string, unknown> | null;
  created_at: Date;
  updated_at: Date;
}

export type VideoStatus = 'queued' | 'rendering' | 'rendered' | 'failed';

export interface Video {
  id: string;
  workspace_id: string;
  place_id: string;
  audit_id: string | null;
  status: VideoStatus;
  token: string | null;
  url: string | null;
  poster_url: string | null;
  duration_s: number | null;
  max_watched_pct: number;
  first_played_at: Date | null;
  cost_usd: number | null;
  rendered_at: Date | null;
  created_at: Date;
}

export const SUPPRESSION_REASONS = [
  'opt_out', 'not_interested', 'bounce', 'existing_client', 'competitor_of_client',
  'cooldown', 'manual', 'complaint',
] as const;
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];

export type OwnerNameConfidence = 'verified' | 'probable' | 'unknown';

export interface Business {
  workspace_id: string;
  place_id: string;
  name: string;
  vertical: string;
  city: string | null;
  phone: string | null;
  website: string | null;
  address: string | null;
  rating: number | null;
  review_count: number | null;
  last_review_at: Date | null;
  discovery_score: number | null;
  score_breakdown: Record<string, unknown>;
  stage: Stage;
  stage_entered_at: Date;
  owner_name: string | null;
  owner_name_source: string | null;
  owner_name_confidence: OwnerNameConfidence | null;
  first_contacted_at: Date | null;
  last_contacted_at: Date | null;
  touch_count: number;
  reapproach_after: Date | null;
  mrr: number | null;
  plan: string | null;
  client_since: Date | null;
}

export interface Vertical {
  id: string;
  workspace_id: string | null;
  slug: string;
  display_name: string;
  avg_ticket_usd: number | null;
  monthly_calls: number | null;
  missed_call_rate: number | null;
  close_rate: number | null;
  revenue_method: Record<string, unknown>;
  /** Gates every dollar claim. False until the benchmarks are researched and sourced. */
  benchmarks_verified: boolean;
  scoring_weights: Record<string, number>;
  qualify_threshold: number;
  reject_floor: number;
  gap_types: string[];
  tone_notes: string | null;
  active_offer: string | null;
}

export interface Approval {
  id: string;
  workspace_id: string;
  place_id: string | null;
  kind: ApprovalKind;
  status: ApprovalStatus;
  payload: Record<string, unknown>;
  edited_payload: Record<string, unknown> | null;
  evidence: Record<string, unknown>;
  reject_reason: string | null;
  decided_at: Date | null;
  decided_by: string | null;
  created_at: Date;
}
