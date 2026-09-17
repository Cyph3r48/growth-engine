/** Thin fetch wrappers. The dashboard knows about HTTP and nothing else. */

export interface Approval {
  id: string;
  place_id: string | null;
  kind: string;
  status: string;
  payload: AuditPayload;
  edited_payload: AuditPayload | null;
  evidence: Evidence;
  created_at: string;
}

export interface Scene {
  onScreen: string;
  voiceover: string;
}

export interface AuditPayload {
  auditId?: string;
  scenes?: Record<string, Scene>;
  props?: Record<string, unknown>;
  warnings?: string[];
  [key: string]: unknown;
}

export interface MatchedReview {
  index: number;
  publishTime: string | null;
  rating: number | null;
  matchedPhrases: string[];
  text: string;
}

export interface Evidence {
  generator?: string;
  finding_type?: string;
  after_hours?: boolean;
  matched_reviews?: MatchedReview[];
  revenue_method?: {
    model?: string;
    inputs?: Record<string, number>;
    sources?: unknown;
  };
  discovery_score?: number | null;
  [key: string]: unknown;
}

export interface Business {
  place_id: string;
  name: string;
  vertical: string;
  city: string | null;
  phone: string | null;
  website: string | null;
  rating: number | null;
  review_count: number | null;
  stage: string;
  owner_name: string | null;
  owner_name_confidence: string | null;
  discovery_score: number | null;
}

export interface ScoreExplanation {
  place_id: string;
  name: string;
  score: number | null;
  factors: Array<{ factor: string; subscore: number; weight: number; contribution: number }>;
  qualify_threshold: number;
  reject_floor: number;
  note?: string;
}

export interface CostReport {
  total: number;
  by_service: Array<{ service: string; spent: number; cap: number | null }>;
}

export interface SettingStatus {
  key: string;
  label: string;
  secret: boolean;
  source: 'env' | 'database' | 'unset';
  preview: string | null;
  updatedAt: string | null;
}

export interface PipelineCard {
  place_id: string;
  name: string;
  vertical: string;
  stage: string;
  discovery_score: number | null;
  days_in_stage: number;
  last_contacted_at: string | null;
  touch_count: number;
  stale: boolean;
}

export interface Job {
  id: string;
  kind: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  place_id: string | null;
  requires: string;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  created_at: string;
}

export interface ActivityRow {
  id: number;
  place_id: string | null;
  agent: string;
  action: string;
  service: string | null;
  status: 'ok' | 'error';
  cost_usd: number;
  duration_ms: number | null;
  error: string | null;
  created_at: string;
}

export interface FunnelStep {
  stage: string;
  reached: number;
  current: number;
  conversion: number | null;
}

export interface CalibrationBucket {
  bucket: number;
  leads: number;
  replied: number;
  booked: number;
  closed: number;
  replyRate: number | null;
  bookedRate: number | null;
}

export interface SegmentPerformance {
  segment: string;
  leads: number;
  replied: number;
  booked: number;
  closed: number;
  mrr: number | null;
}

export interface WatchBand {
  band: string;
  leads: number;
  replied: number;
  replyRate: number | null;
}

export interface ClientHealth {
  placeId: string;
  name: string;
  plan: string | null;
  mrr: number | null;
  clientSince: string | null;
  tenureDays: number | null;
  stage: string;
  calls30d: number;
  afterHours30d: number;
  booked30d: number;
  callsPrev30d: number;
  avgHandleS: number | null;
  lastCallAt: string | null;
  lastContactedAt: string | null;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${response.status}`);
  return body as T;
}

export const api = {
  listApprovals: () => request<{ approvals: Approval[] }>('/api/approvals'),

  getApproval: (id: string) =>
    request<{ approval: Approval; business: Business | null; score: ScoreExplanation | null }>(
      `/api/approvals/${id}`,
    ),

  getCosts: () => request<CostReport>('/api/costs'),

  getSettings: () =>
    request<{ settings: SettingStatus[]; encryptionReady: boolean }>('/api/settings'),

  setSetting: (key: string, value: string) =>
    request<{ settings: SettingStatus[]; encryptionReady: boolean }>('/api/settings', {
      method: 'POST',
      body: JSON.stringify({ key, value }),
    }),

  approve: (id: string, editedPayload?: AuditPayload) =>
    request(`/api/approvals/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ by: 'human', ...(editedPayload ? { editedPayload } : {}) }),
    }),

  reject: (id: string, reason: string) =>
    request(`/api/approvals/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ by: 'human', reason }),
    }),

  getPipeline: () => request<{ pipeline: PipelineCard[] }>('/api/pipeline'),

  moveStage: (placeId: string, to: string, reason?: string) =>
    request<{ from: string; to: string }>(`/api/business/${encodeURIComponent(placeId)}/stage`, {
      method: 'POST',
      body: JSON.stringify({ to, by: 'human', ...(reason ? { reason } : {}) }),
    }),

  getActivity: () =>
    request<{ activity: ActivityRow[]; jobs: Job[]; paused: boolean }>('/api/activity'),

  getAgents: () => request<{ paused: boolean }>('/api/agents'),

  setPaused: (paused: boolean) =>
    request<{ paused: boolean }>('/api/agents/pause', {
      method: 'POST',
      body: JSON.stringify({ paused }),
    }),

  getPerformance: (by: 'finding_type' | 'vertical' = 'finding_type') =>
    request<{
      funnel: FunnelStep[];
      calibration: CalibrationBucket[];
      segments: SegmentPerformance[];
      watch: WatchBand[];
      segmentedBy: string;
    }>(`/api/performance?by=${by}`),

  getClients: () => request<{ clients: ClientHealth[] }>('/api/clients'),

  sweep: (upsell = false) =>
    request<{ lifecycle: Record<string, string[]>; upsell: unknown }>('/api/sweep', {
      method: 'POST',
      body: JSON.stringify({ upsell }),
    }),
};
