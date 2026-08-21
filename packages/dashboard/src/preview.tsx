/**
 * Design QA harness. Renders the real Queue with fixed data and no network, so the
 * layout can be checked (and screenshotted) without a database or an API.
 *
 * Not part of the app — separate Vite entry, separate bundle. Reach for it when
 * changing the design, not when changing behaviour.
 */
import { createRoot } from 'react-dom/client';
import { Shell } from './Shell';
import { Queue } from './Queue';
import { Board } from './Board';
import { Activity } from './Activity';
import { Performance } from './Performance';
import type { Approval, Business, ScoreExplanation } from './api';
import './styles.css';

const approval = {
  id: '40876942-7901-4986-8a11-6333a3752906',
  place_id: 'fixture:hvac-008',
  kind: 'audit',
  status: 'pending',
  created_at: new Date().toISOString(),
  edited_payload: null,
  payload: {
    auditId: 'a1',
    props: {
      businessName: 'Rampart Range Air',
      findingText: 'a few recent reviews mention trouble reaching anyone outside normal business hours',
      revenueLow: 6300,
      revenueHigh: 13100,
    },
    scenes: {
      hook: { onScreen: 'An audit for Rampart Range Air', voiceover: "Hey — I put together a quick audit of Rampart Range Air. Took about ten minutes, and I think you'll find it useful. No pitch here, just what I found." },
      intro: { onScreen: 'Free audit · No obligation', voiceover: 'I look at local HVAC businesses and check for a few specific gaps that usually cost real money.' },
      finding: { onScreen: '38 reviews · 4.3★', voiceover: "You've got 38 reviews at 4.3 stars — solid reputation. But a few recent reviews mention trouble reaching anyone outside normal business hours." },
      gap: { onScreen: 'The gap', voiceover: "Right now, there's no after-hours call handling in place, and nothing on the site to catch someone outside business hours." },
      revenue: { onScreen: 'A range, not a promise', voiceover: "Based on typical HVAC call volume for a business your size, that gap is worth somewhere between $6,300 and $13,100 a month in missed business. That's an estimate, not a guarantee — but it's a real range worth knowing." },
      close: { onScreen: 'Want to see it in action?', voiceover: 'If it’s useful, happy to show you exactly how this would work for Rampart Range Air — no pressure either way. Thanks for the ten minutes.' },
    },
    warnings: ['ANTHROPIC_API_KEY is not set — script came from the offline template.'],
  },
  evidence: {
    generator: 'offline-template',
    finding_type: 'after_hours_gap',
    after_hours: true,
    matched_reviews: [
      { index: 2, publishTime: '2026-07-22T20:15:00Z', rating: 2, matchedPhrases: ['straight to voicemail', 'no callback'], text: 'Called after hours in July with no AC, straight to voicemail, no callback.' },
      { index: 1, publishTime: '2026-08-01T18:00:00Z', rating: 2, matchedPhrases: ['never heard back'], text: 'Left a message about no cooling and never heard back. Went elsewhere.' },
    ],
    revenue_method: {
      model: 'monthly_calls × missed_call_rate × close_rate × avg_ticket_usd, ±35%',
      inputs: { monthly_calls: 320, missed_call_rate: 0.18, close_rate: 0.35, avg_ticket_usd: 480 },
      sources: 'PLACEHOLDER — replace with the real citations before sending anything.',
    },
  },
} as unknown as Approval;

const business = {
  place_id: 'fixture:hvac-008', name: 'Rampart Range Air', vertical: 'hvac',
  city: 'the-target-market', phone: null, website: 'https://example.test',
  rating: 4.3, review_count: 38, stage: 'qualified',
  owner_name: null, owner_name_confidence: null, discovery_score: 93,
} as Business;

const score = {
  place_id: 'fixture:hvac-008', name: 'Rampart Range Air', score: 93,
  factors: [
    { factor: 'recency', subscore: 100, weight: 0.4, contribution: 40 },
    { factor: 'count_fit', subscore: 100, weight: 0.25, contribution: 25 },
    { factor: 'rating_quality', subscore: 100, weight: 0.2, contribution: 20 },
    { factor: 'website_gap', subscore: 55, weight: 0.15, contribution: 8 },
  ],
  qualify_threshold: 60, reject_floor: 35,
} as ScoreExplanation;

/**
 * The data screens fetch on mount, so the harness stubs `fetch` rather than duplicating
 * each component's props. That keeps the screens under test as the real ones — including
 * how they handle their own responses — and it is why a headless screenshot of the live
 * app is useless here: it fires at `load`, before any real fetch resolves.
 *
 * ?screen=board | log | perf | queue
 */
const FIXED: Record<string, unknown> = {
  '/api/pipeline': {
    pipeline: [
      { place_id: 'f:1', name: 'Summit Peak Heating & Air', vertical: 'hvac', stage: 'audited', discovery_score: 93, days_in_stage: 2, last_contacted_at: null, touch_count: 0, stale: false },
      { place_id: 'f:2', name: 'Front Range Furnace Co', vertical: 'hvac', stage: 'qualified', discovery_score: 81, days_in_stage: 5, last_contacted_at: null, touch_count: 0, stale: false },
      { place_id: 'f:3', name: 'Rampart Range Air', vertical: 'hvac', stage: 'outreached', discovery_score: 88, days_in_stage: 19, last_contacted_at: new Date(Date.now() - 19 * 86400000).toISOString(), touch_count: 3, stale: true },
      { place_id: 'f:4', name: 'Cheyenne Mountain Climate Control', vertical: 'hvac', stage: 'engaged', discovery_score: 76, days_in_stage: 3, last_contacted_at: new Date(Date.now() - 3 * 86400000).toISOString(), touch_count: 4, stale: false },
      { place_id: 'f:5', name: 'Garden of the Gods HVAC', vertical: 'hvac', stage: 'client', discovery_score: 71, days_in_stage: 120, last_contacted_at: null, touch_count: 6, stale: false },
      { place_id: 'f:6', name: 'Monument Heating Services', vertical: 'hvac', stage: 'discovered', discovery_score: 58, days_in_stage: 1, last_contacted_at: null, touch_count: 0, stale: false },
      { place_id: 'f:7', name: 'Ute Pass Heating & Cooling', vertical: 'hvac', stage: 'no_response', discovery_score: 64, days_in_stage: 40, last_contacted_at: null, touch_count: 3, stale: true },
    ],
  },
  '/api/activity': {
    paused: false,
    jobs: [
      { id: 'j1', kind: 'render_video', status: 'running', place_id: 'f:1', requires: 'render', attempts: 1, max_attempts: 3, last_error: null, created_at: new Date(Date.now() - 240000).toISOString() },
      { id: 'j2', kind: 'lifecycle_sweep', status: 'queued', place_id: null, requires: 'any', attempts: 0, max_attempts: 3, last_error: null, created_at: new Date(Date.now() - 60000).toISOString() },
      { id: 'j3', kind: 'render_video', status: 'failed', place_id: 'f:3', requires: 'render', attempts: 3, max_attempts: 3, last_error: 'chromium ran out of memory', created_at: new Date(Date.now() - 7200000).toISOString() },
    ],
    activity: [
      { id: 4, place_id: 'f:1', agent: 'video', action: 'render', service: 'render', status: 'ok', cost_usd: 0, duration_ms: 426005, error: null, created_at: new Date(Date.now() - 300000).toISOString() },
      { id: 3, place_id: 'f:2', agent: 'audit', action: 'build', service: 'anthropic', status: 'ok', cost_usd: 0.0142, duration_ms: 3120, error: null, created_at: new Date(Date.now() - 3600000).toISOString() },
      { id: 2, place_id: null, agent: 'lifecycle', action: 'sweep', status: 'ok', service: null, cost_usd: 0, duration_ms: 88, error: null, created_at: new Date(Date.now() - 7000000).toISOString() },
      { id: 1, place_id: 'f:3', agent: 'discovery', action: 'run', service: 'places', status: 'error', cost_usd: 0.017, duration_ms: 1440, error: 'PERMISSION_DENIED — billing is not enabled on the project', created_at: new Date(Date.now() - 90000000).toISOString() },
    ],
  },
  '/api/performance': {
    segmentedBy: 'finding_type',
    funnel: [
      { stage: 'discovered', reached: 42, current: 6, conversion: null },
      { stage: 'qualified', reached: 24, current: 4, conversion: 24 / 42 },
      { stage: 'audited', reached: 11, current: 3, conversion: 11 / 24 },
      { stage: 'outreached', reached: 9, current: 2, conversion: 9 / 11 },
      { stage: 'engaged', reached: 4, current: 1, conversion: 4 / 9 },
      { stage: 'booked', reached: 2, current: 1, conversion: 2 / 4 },
      { stage: 'proposal', reached: 1, current: 0, conversion: 1 / 2 },
      { stage: 'client', reached: 1, current: 1, conversion: 1 },
    ],
    calibration: [
      { bucket: 50, leads: 6, replied: 0, booked: 0, closed: 0, replyRate: 0, bookedRate: 0 },
      { bucket: 60, leads: 9, replied: 1, booked: 0, closed: 0, replyRate: 1 / 9, bookedRate: 0 },
      { bucket: 70, leads: 7, replied: 2, booked: 1, closed: 0, replyRate: 2 / 7, bookedRate: 1 / 7 },
      { bucket: 80, leads: 5, replied: 2, booked: 1, closed: 1, replyRate: 2 / 5, bookedRate: 1 / 5 },
      { bucket: 90, leads: 3, replied: 2, booked: 1, closed: 1, replyRate: 2 / 3, bookedRate: 1 / 3 },
    ],
    segments: [
      { segment: 'missed_calls', leads: 14, replied: 5, booked: 2, closed: 1, mrr: 297 },
      { segment: 'after_hours_gap', leads: 9, replied: 2, booked: 1, closed: 0, mrr: null },
      { segment: 'hard_to_reach', leads: 4, replied: 0, booked: 0, closed: 0, mrr: null },
    ],
    watch: [
      { band: 'no video', leads: 8, replied: 0, replyRate: 0 },
      { band: 'not opened', leads: 5, replied: 0, replyRate: 0 },
      { band: '25-49%', leads: 4, replied: 1, replyRate: 0.25 },
      { band: '75-99%', leads: 3, replied: 2, replyRate: 2 / 3 },
      { band: 'finished', leads: 2, replied: 2, replyRate: 1 },
    ],
  },
  '/api/clients': {
    clients: [
      { placeId: 'f:5', name: 'Garden of the Gods HVAC', plan: 'receptionist', mrr: 297, clientSince: '2026-04-01', tenureDays: 142, stage: 'upsell_targeted', calls30d: 214, afterHours30d: 61, booked30d: 48, callsPrev30d: 198, avgHandleS: 96, lastCallAt: new Date(Date.now() - 5400000).toISOString(), lastContactedAt: null },
      { placeId: 'f:8', name: 'Pikes Peak Plumbing & Heat', plan: 'receptionist', mrr: 197, clientSince: '2026-06-15', tenureDays: 67, stage: 'churn_risk', calls30d: 12, afterHours30d: 2, booked30d: 1, callsPrev30d: 88, avgHandleS: 54, lastCallAt: new Date(Date.now() - 9 * 86400000).toISOString(), lastContactedAt: null },
    ],
  },
};

const screen = new URLSearchParams(window.location.search).get('screen') ?? 'queue';

if (screen !== 'queue') {
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(typeof input === 'string' ? input : (input as Request).url ?? input);
    const key = Object.keys(FIXED).find((k) => url.startsWith(k));
    return new Response(JSON.stringify(key ? FIXED[key] : {}), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
}

const noop = () => {};

createRoot(document.getElementById('root')!).render(
  <Shell pending={4} spend={18.4} ceiling={60} view={screen as never}>
    {screen === 'board' ? (
      <Board onError={noop} />
    ) : screen === 'log' ? (
      <Activity onError={noop} />
    ) : screen === 'perf' ? (
      <Performance onError={noop} />
    ) : (
      <>
        <h1 style={{ fontFamily: 'Archivo, sans-serif', fontStretch: '125%', fontWeight: 600, fontSize: 24, letterSpacing: '-.015em', margin: '0 0 22px' }}>
          Approval queue
        </h1>
        <Queue item={{ approval, business, score }} onDecided={noop} onError={noop} />
      </>
    )}
  </Shell>,
);
