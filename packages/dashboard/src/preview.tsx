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

createRoot(document.getElementById('root')!).render(
  <Shell pending={4} spend={18.4} ceiling={60}>
    <h1 style={{ fontFamily: 'Archivo, sans-serif', fontStretch: '125%', fontWeight: 600, fontSize: 24, letterSpacing: '-.015em', margin: '0 0 22px' }}>
      Approval queue
    </h1>
    <Queue item={{ approval, business, score }} onDecided={() => {}} onError={() => {}} />
  </Shell>,
);
