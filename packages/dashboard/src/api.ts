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
};
