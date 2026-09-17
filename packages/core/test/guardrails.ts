/**
 * The guardrails are the whole safety model, so each one gets a test that fails if it
 * stops guarding. Run against the local dev database: `npm run dev:up && npm run migrate
 * && npm test`.
 *
 * No framework — asserts and a tiny runner. Everything is created inside throwaway
 * workspaces and removed at the end; the FK cascade does the cleanup.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { config, isLocalDatabase } from '../src/config.js';
import { pool, query, queryOne, withWorkspace, closePool } from '../src/db.js';
import { tracked, assertBudget, BudgetExceededError } from '../src/activities.js';
import {
  assertNotSuppressed, filterSuppressedPlaceIds, addSuppression, SuppressedError,
} from '../src/suppression.js';
import { transitionStage, logInitialStage, InvalidTransitionError } from '../src/lifecycle.js';
import {
  createApproval, approveItem, rejectItem, requireApproved, getApproval, NotApprovedError,
} from '../src/approvals.js';
import { loadFixtureFile, loadFixtures, isFixturePlaceId } from '../src/fixtures.js';
import { cityFromAddress, latestReviewAt, placeToBusinessFields } from '../src/integrations/places.js';
import * as services from '../src/services/index.js';
import {
  recencyScore, countFitScore, websiteGapScore, scoreLead, assertWeightsSumToOne,
  type WebsiteSignal,
} from '../src/lib/scoring.js';
import { makeDetailsLimiter, DetailsLimitReached } from '../src/integrations/places.js';
import { checkWebsite } from '../src/lib/website-check.js';
import { detectFinding, containsQuotedReview } from '../src/lib/findings.js';
import { generateScript, toScriptOutput, draftOfferCopy, type ScriptInput } from '../src/integrations/anthropic.js';
import { summariseHours, afterHoursClaimBlocked, UNKNOWN_HOURS } from '../src/lib/hours.js';
import {
  BenchmarksUnverifiedError, getVertical, upsertVerticalOverride, assertBenchmarksVerified,
} from '../src/verticals.js';
import {
  getSetting, setSetting, clearSetting, listSettings, SettingsSecretMissing,
} from '../src/settings.js';
import {
  enqueue, claim, complete, fail, heartbeat, reapStale, getJob, listJobs, setPaused, isPaused,
} from '../src/jobs.js';
import { renderVideo, RENDER_CAPABILITY } from '../src/agents/video.js';
import {
  getVideoByToken, recordWatchEvent, getWatchSummary, hashViewer, isWatchEvent,
} from '../src/watch.js';
import { runLifecycleSweep } from '../src/agents/lifecycle.js';
import { runUpsellSweep } from '../src/agents/upsell.js';
import { parseVapiWebhook, isAfterHours, recordCallEvent } from '../src/integrations/vapi.js';

/** The seeded hvac weights. Kept here so a config edit doesn't quietly rewrite a test. */
const WEIGHTS = { recency: 0.4, count_fit: 0.25, rating_quality: 0.2, website_gap: 0.15 };
type WebsiteSignalShape = WebsiteSignal;

if (!isLocalDatabase()) {
  console.error(`Refusing to run against a non-local database: ${config.databaseUrl}`);
  process.exit(1);
}

const SLUG_PREFIX = 'test-guardrails-';
let failures = 0;

async function t(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures++;
    console.error(`  FAIL ${name}`);
    console.error(`       ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function makeWorkspace(): Promise<string> {
  const slug = `${SLUG_PREFIX}${randomUUID().slice(0, 8)}`;
  await pool.query(`INSERT INTO workspaces (slug, name) VALUES ($1, $1)`, [slug]);
  return slug;
}

async function makeBusiness(placeId: string, fields: Record<string, unknown> = {}): Promise<void> {
  await query(
    `INSERT INTO businesses (workspace_id, place_id, name, vertical, stage)
     VALUES ((SELECT id FROM workspaces WHERE slug = $1), $2, $3, 'hvac', $4)`,
    [fields.slug, placeId, fields.name ?? `Test ${placeId}`, fields.stage ?? 'discovered'],
  );
}

/**
 * Give a test workspace a verified hvac vertical. Mirrors what
 * `npm run verify-vertical` does once the research is actually done.
 */
async function verifyForTest(slug: string, opts: { source?: string } = {}): Promise<void> {
  const source = opts.source ?? 'Synthetic benchmarks for tests only — not real research.';
  if (source.trim().length < 20) throw new Error('--source must cite where each number came from');

  await pool.query(
    `INSERT INTO verticals
       (workspace_id, slug, display_name, avg_ticket_usd, monthly_calls, missed_call_rate,
        close_rate, revenue_method, benchmarks_verified, gap_types)
     VALUES ((SELECT id FROM workspaces WHERE slug = $1), 'hvac', 'HVAC / Plumbing',
             480, 320, 0.18, 0.35, $2, true, ARRAY['after_hours_calls'])`,
    [slug, JSON.stringify({ sources: source, inputs: { monthly_calls: 320 } })],
  );
}

async function workspaceIdOf(slug: string): Promise<string> {
  const row = await pool.query<{ id: string }>(`SELECT id FROM workspaces WHERE slug = $1`, [slug]);
  return row.rows[0]!.id;
}

/** Block and line comments out, so a static source check reads code and not prose. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** Assert that fn rejects, optionally with a specific error class. */
async function rejects(fn: () => Promise<unknown>, type?: Function): Promise<Error> {
  try {
    await fn();
  } catch (err) {
    if (type && !(err instanceof (type as any))) {
      throw new Error(`expected ${type.name}, got ${(err as Error).constructor.name}: ${err}`);
    }
    return err as Error;
  }
  throw new Error('expected a rejection, got success');
}

async function main(): Promise<void> {
  const slug = await makeWorkspace();

  await withWorkspace(slug, async () => {
    console.log('\nlifecycle');

    await t('a legal transition updates the stage and logs it', async () => {
      const id = `place-legal-${randomUUID().slice(0, 6)}`;
      await makeBusiness(id, { slug });
      await logInitialStage(id, 'test');

      const result = await transitionStage(id, 'qualified', { actor: 'test', reason: 'score 71' });
      assert.deepEqual(result, { from: 'discovered', to: 'qualified' });

      const row = await queryOne<{ stage: string }>(
        `SELECT stage FROM businesses WHERE place_id = $1`, [id],
      );
      assert.equal(row?.stage, 'qualified');

      const log = await query(
        `SELECT from_stage, to_stage FROM stage_transitions WHERE place_id = $1 ORDER BY id`, [id],
      );
      assert.equal(log.length, 2, 'initial entry plus the transition');
      assert.equal(log[1]?.to_stage, 'qualified');
    });

    await t('an illegal transition throws and writes nothing', async () => {
      const id = `place-illegal-${randomUUID().slice(0, 6)}`;
      await makeBusiness(id, { slug });

      await rejects(() => transitionStage(id, 'client', { actor: 'test' }), InvalidTransitionError);

      const row = await queryOne<{ stage: string }>(
        `SELECT stage FROM businesses WHERE place_id = $1`, [id],
      );
      assert.equal(row?.stage, 'discovered', 'stage must be untouched');

      const log = await query(`SELECT id FROM stage_transitions WHERE place_id = $1`, [id]);
      assert.equal(log.length, 0, 'no transition row for a rejected move');
    });

    await t('a terminal stage sets reapproach_after instead of deleting', async () => {
      const id = `place-dead-${randomUUID().slice(0, 6)}`;
      await makeBusiness(id, { slug });

      await transitionStage(id, 'rejected', { actor: 'test', reason: 'below floor' });

      const row = await queryOne<{ reapproach_after: Date | null }>(
        `SELECT reapproach_after FROM businesses WHERE place_id = $1`, [id],
      );
      assert.ok(row?.reapproach_after, 'a dead lead gets a date, not a delete');
      assert.ok(row!.reapproach_after! > new Date(), 'and it is in the future');
    });

    console.log('\nactivities and budget');

    await t('tracked() logs a row when the work throws', async () => {
      const action = `boom-${randomUUID().slice(0, 6)}`;
      await rejects(() =>
        tracked({ agent: 'test', action }, async (ctx) => {
          ctx.cost(0.25, 400);
          throw new Error('kaboom');
        }),
      );

      const row = await queryOne<{ status: string; error: string; cost_usd: number; tokens: number }>(
        `SELECT status, error, cost_usd, tokens FROM activities WHERE action = $1`, [action],
      );
      assert.equal(row?.status, 'error');
      assert.match(row!.error, /kaboom/);
      assert.equal(row!.cost_usd, 0.25, 'spend before the failure still counts');
      assert.equal(row!.tokens, 400);
    });

    await t('tracked() logs cost and duration on success', async () => {
      const action = `fine-${randomUUID().slice(0, 6)}`;
      const out = await tracked({ agent: 'test', action, service: 'anthropic' }, async (ctx) => {
        ctx.cost(0.01, 100);
        ctx.note('model', 'claude-opus-5');
        return 42;
      });
      assert.equal(out, 42);

      const row = await queryOne<{ status: string; cost_usd: number; duration_ms: number; payload: any }>(
        `SELECT status, cost_usd, duration_ms, payload FROM activities WHERE action = $1`, [action],
      );
      assert.equal(row?.status, 'ok');
      assert.equal(row!.cost_usd, 0.01);
      assert.ok(row!.duration_ms >= 0);
      assert.equal(row!.payload.model, 'claude-opus-5');
    });

    await t('assertBudget passes with no cap set', async () => {
      await assertBudget('places');
    });

    await t('assertBudget hard-stops at the cap', async () => {
      await query(
        `INSERT INTO budget_periods (workspace_id, service, period_start, period_end, cap_usd)
         VALUES ((SELECT id FROM workspaces WHERE slug = $1), 'elevenlabs',
                 now() - interval '1 day', now() + interval '1 day', 1.00)`,
        [slug],
      );
      await assertBudget('elevenlabs');

      await tracked({ agent: 'test', action: 'spend', service: 'elevenlabs' }, async (ctx) => {
        ctx.cost(1.5);
      });

      const err = await rejects(() => assertBudget('elevenlabs'), BudgetExceededError);
      assert.match(err.message, /elevenlabs/);
    });

    console.log('\nsuppression');

    await t('a suppressed place_id blocks and filters', async () => {
      const blocked = `place-supp-${randomUUID().slice(0, 6)}`;
      const clear = `place-ok-${randomUUID().slice(0, 6)}`;
      await addSuppression({ placeId: blocked, reason: 'existing_client' });

      await rejects(() => assertNotSuppressed(blocked), SuppressedError);
      await assertNotSuppressed(clear);

      const survivors = await filterSuppressedPlaceIds([blocked, clear]);
      assert.deepEqual(survivors, [clear], 'suppressed ids never reach a Details call');
    });

    await t('an expired cooldown stops blocking', async () => {
      const id = `place-cooled-${randomUUID().slice(0, 6)}`;
      await addSuppression({
        placeId: id,
        reason: 'cooldown',
        expiresAt: new Date(Date.now() - 1000),
      });
      await assertNotSuppressed(id);
      assert.deepEqual(await filterSuppressedPlaceIds([id]), [id]);
    });

    console.log('\napprovals');

    await t('requireApproved refuses a pending item', async () => {
      const id = await createApproval({ kind: 'audit', payload: { subject: 'hi' } });
      const err = await rejects(() => requireApproved(id, 'audit'), NotApprovedError);
      assert.match(err.message, /pending/);
    });

    await t('requireApproved refuses the wrong kind', async () => {
      const id = await createApproval({ kind: 'audit', payload: {} });
      await approveItem(id, { by: 'test' });
      await rejects(() => requireApproved(id, 'outreach_message'), NotApprovedError);
    });

    await t('requireApproved returns the human edit, not the agent draft', async () => {
      const id = await createApproval({ kind: 'outreach_message', payload: { body: 'agent draft' } });
      await approveItem(id, { by: 'test', editedPayload: { body: 'human edit' } });

      const payload = await requireApproved(id, 'outreach_message');
      assert.equal(payload.body, 'human edit');
    });

    await t('a rejected item never passes, and rejection demands a reason', async () => {
      const id = await createApproval({ kind: 'audit', payload: {} });
      await rejects(() => rejectItem(id, { by: 'test', reason: '   ' }));

      await rejectItem(id, { by: 'test', reason: 'inaccurate' });
      await rejects(() => requireApproved(id, 'audit'), NotApprovedError);
    });

    console.log('\ndatabase constraints');

    await t('an owner name without a source is rejected by the database', async () => {
      const id = `place-owner-${randomUUID().slice(0, 6)}`;
      await makeBusiness(id, { slug });
      const err = await rejects(() =>
        query(`UPDATE businesses SET owner_name = 'Dave' WHERE place_id = $1`, [id]),
      );
      assert.match(err.message, /owner_name_needs_source/);
    });

    await t('a revenue range without its method is rejected', async () => {
      const id = `place-rev-${randomUUID().slice(0, 6)}`;
      await makeBusiness(id, { slug });
      const err = await rejects(() =>
        query(
          `INSERT INTO audits (workspace_id, place_id, vertical, revenue_low, revenue_high)
           VALUES ((SELECT id FROM workspaces WHERE slug = $1), $2, 'hvac', 800, 1800)`,
          [slug, id],
        ),
      );
      assert.match(err.message, /revenue_needs_method/);
    });

    await t('a half-open revenue range is rejected', async () => {
      const id = `place-half-${randomUUID().slice(0, 6)}`;
      await makeBusiness(id, { slug });
      const err = await rejects(() =>
        query(
          `INSERT INTO audits (workspace_id, place_id, vertical, revenue_low, revenue_method)
           VALUES ((SELECT id FROM workspaces WHERE slug = $1), $2, 'hvac', 800, '{}')`,
          [slug, id],
        ),
      );
      assert.match(err.message, /revenue_is_a_range/);
    });

    await t('benchmarks_verified cannot be flipped without the numbers', async () => {
      const err = await rejects(() =>
        query(`UPDATE verticals SET benchmarks_verified = true WHERE slug = 'hvac'`),
      );
      assert.match(err.message, /verified_is_complete/);
    });

    await t('a vertical is verified only once its numbers are sourced', async () => {
      const rows = await query<{ slug: string; benchmarks_verified: boolean; sources: string | null }>(
        `SELECT slug, benchmarks_verified, revenue_method->'sources' #>> '{}' AS sources
           FROM verticals WHERE workspace_id IS NULL ORDER BY slug`,
      );
      assert.deepEqual(rows.map((r) => r.slug), ['hvac', 'medspa']);

      // Both seeded verticals are researched now: hvac 2026-08-21 (006), medspa 2026-09-09
      // (010 — glm-flash's research, coordinator spot-checked). The seed still ships every
      // vertical unverified; only research flips it, and the hermetic refusal test below
      // proves the gate on a vertical that never ships verified.
      const bySlug = Object.fromEntries(rows.map((r) => [r.slug, r]));
      assert.equal(bySlug.hvac!.benchmarks_verified, true);
      assert.equal(bySlug.medspa!.benchmarks_verified, true);

      // Verified without a real citation is the state this whole mechanism exists to
      // prevent, so the flag alone is not enough to assert — every researched vertical
      // carries its full citations.
      for (const slug of ['hvac', 'medspa']) {
        const cited = await queryOne<{ sources: string }>(
          `SELECT revenue_method->'sources'::text AS sources FROM verticals
            WHERE workspace_id IS NULL AND slug = $1`,
          [slug],
        );
        const text = JSON.stringify(cited?.sources ?? '');
        assert.ok(text.length > 400, `${slug} carries its full citations`);
        assert.doesNotMatch(text, /placeholder|todo|tbd|fixme/i);
      }
    });
  });

  console.log('\nfixtures and place mapping');

  await t('every fixture place_id is marked as test data', async () => {
    const file = loadFixtureFile();
    const verticals = Object.keys(file).filter((k) => !k.startsWith('_'));
    assert.ok(verticals.length > 0, 'the fixture file has at least one vertical');

    for (const vertical of verticals) {
      const places = loadFixtures(vertical);
      assert.ok(places.length > 0, `${vertical} has fixtures`);
      for (const place of places) {
        assert.ok(
          isFixturePlaceId(place.id),
          `${place.id} must carry the fixture: prefix so it can never reach a real business`,
        );
      }
    }
  });

  await t('city comes from the address, not the street', async () => {
    assert.equal(
      cityFromAddress('1420 N Academy Blvd, the-target-market, CO 80909'),
      'the-target-market',
    );
    assert.equal(
      cityFromAddress('4410 Austin Bluffs Pkwy, Suite 200, the-target-market, CO 80918'),
      'the-target-market',
      'a suite line sits before the city, never after',
    );
    assert.equal(cityFromAddress('710 Hwy 24, Woodland Park, CO 80863'), 'Woodland Park');
    assert.equal(cityFromAddress(undefined), null);
    assert.equal(cityFromAddress('the-target-market'), null, 'too few parts to be sure');
  });

  await t('last_review_at is the newest of the sample', async () => {
    const place = {
      id: 'fixture:mapping-test',
      reviews: [
        { publishTime: '2026-06-11T18:02:00Z' },
        { publishTime: '2026-08-02T16:20:00Z' },
        { publishTime: '2026-07-19T14:05:00Z' },
        { publishTime: 'not a date' },
      ],
    };
    assert.equal(latestReviewAt(place)?.toISOString(), '2026-08-02T16:20:00.000Z');
    assert.equal(latestReviewAt({ id: 'x' }), null, 'no reviews is null, not epoch zero');
  });

  await t('a place with nothing but an id still maps to a usable row', async () => {
    const fields = placeToBusinessFields({ id: 'fixture:bare' });
    assert.equal(fields.name, 'fixture:bare', 'name falls back rather than going null');
    assert.equal(fields.website, null);
    assert.equal(fields.rating, null);
    assert.equal(fields.lastReviewAt, null);
  });

  console.log('\nscoring');

  await t('recency scores a sample, and unknown is not a free pass', async () => {
    const now = new Date('2026-08-14T00:00:00Z');
    const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

    assert.equal(recencyScore(daysAgo(10), now), 100);
    assert.equal(recencyScore(daysAgo(120), now), 60);
    assert.equal(recencyScore(daysAgo(300), now), 25);
    assert.equal(recencyScore(daysAgo(400), now), 0);
    assert.equal(recencyScore(null, now), 0, 'no reviews scores zero, not a default');
  });

  await t('count fit peaks at 20–45 and tapers both ways', async () => {
    assert.equal(countFitScore(34), 100);
    assert.equal(countFitScore(20), 100);
    assert.equal(countFitScore(45), 100);
    assert.ok(countFitScore(12) < 100 && countFitScore(12) > 0, 'a taper, not a cutoff');
    assert.ok(countFitScore(212) < countFitScore(95), 'more stale reviews is worse, not better');
    assert.ok(countFitScore(1000) >= 10, 'the taper has a floor');
    assert.equal(countFitScore(null), 0);
  });

  await t('a service problem is a veto, not a deduction', async () => {
    // This is the case that first shipped wrong: rating quality is 20% of the score, so
    // a business with 4-of-5 one-star reviews still qualified at 77 on recency and
    // review count alone.
    const input = {
      lastReviewAt: new Date(),
      reviewCount: 57,
      rating: 3.2,
      sampledReviews: [{ rating: 1 }, { rating: 2 }, { rating: 1 }, { rating: 4 }, { rating: 2 }],
      website: { present: true, reachable: true, hasChat: false, mobileFriendly: true, stale: false },
    };

    const result = scoreLead(input, WEIGHTS);
    assert.equal(result.score, 0, 'a veto zeroes the score outright');
    assert.match(result.veto ?? '', /service problem/);
    assert.ok(result.breakdown.recency! > 0, 'the underlying factors are still recorded');
  });

  await t('a low rating alone is also a veto', async () => {
    const result = scoreLead(
      {
        lastReviewAt: new Date(),
        reviewCount: 30,
        rating: 2.4,
        sampledReviews: [],
        website: { present: false, reachable: false, hasChat: false, mobileFriendly: false, stale: false },
      },
      WEIGHTS,
    );
    assert.equal(result.score, 0);
    assert.match(result.veto ?? '', /too low/);
  });

  await t('website gap ranks no-site above no-chat above has-chat', async () => {
    const site = (over: Partial<WebsiteSignalShape>) =>
      websiteGapScore({ present: true, reachable: true, hasChat: false, mobileFriendly: true, stale: false, ...over }).score;

    assert.equal(websiteGapScore({ present: false, reachable: false, hasChat: false, mobileFriendly: false, stale: false }).score, 100);
    assert.ok(site({ reachable: false }) > site({}), 'a dead site is still a gap');
    assert.ok(site({ mobileFriendly: false }) > site({}));
    assert.ok(site({ hasChat: true }) < site({}), 'already solved is the weakest lead');
  });

  await t('a dated site outranks a modern one — an upgrade is a shorter sell', async () => {
    const site = (over: Partial<WebsiteSignalShape>) =>
      websiteGapScore({ present: true, reachable: true, hasChat: false, mobileFriendly: true, stale: false, ...over }).score;

    // The case that made this necessary: a market where every business has a website,
    // so "has a site" ranked all of them identically and uselessly.
    assert.ok(site({ stale: true }) > site({}), 'a 2015 site is a bigger opportunity than a current one');
    assert.ok(site({ stale: true }) > site({ mobileFriendly: false }), 'and beats a single missing viewport tag');
    assert.ok(
      site({ hasChat: true, stale: true }) > site({ hasChat: true }),
      'a dated site with a widget bolted on is still worth a conversation',
    );
    assert.ok(site({ hasChat: true, stale: true }) < site({ stale: true }), 'but ranks below one with no capture at all');
  });

  await t('weights that do not sum to 1 are refused at load', async () => {
    assert.throws(() => assertWeightsSumToOne({ recency: 0.5, count_fit: 0.2 }, 'broken'), /sum to/);
    assertWeightsSumToOne(WEIGHTS, 'hvac');
  });

  await t('an unknown weight factor is reported rather than silently ignored', async () => {
    const result = scoreLead(
      {
        lastReviewAt: new Date(),
        reviewCount: 30,
        rating: 4.6,
        sampledReviews: [],
        website: { present: false, reachable: false, hasChat: false, mobileFriendly: false, stale: false },
      },
      { ...WEIGHTS, social_presence: 0 },
    );
    assert.ok(result.notes.some((n) => /unknown factor "social_presence"/.test(n)));
  });

  await t('the details limiter stops a run rather than draining it', async () => {
    const limiter = makeDetailsLimiter(2);
    await limiter.spend(async () => 'a');
    await limiter.spend(async () => 'b');
    assert.equal(limiter.used(), 2);
    assert.equal(limiter.remaining(), 0);
    await rejects(() => limiter.spend(async () => 'c'), DetailsLimitReached);
  });

  await t('checkWebsite makes no request when there is no website', async () => {
    const result = await checkWebsite(null);
    assert.equal(result.present, false);
    assert.equal(result.reachable, false);
    assert.deepEqual(result.detectedWidgets, []);
  });

  console.log('\ndiscovery agent (fixtures, no network, no spend)');

  await t('a run filters before it spends, and ranks what survives', async () => {
    const ws = await makeWorkspace();
    // Counts follow whatever fixture file is in place — data/fixtures.json (the real
    // lead list) legitimately changes them. The behaviours pinned below do not.
    // Tests search the whole fixture file via the maxResults passthrough; production
    // defaults to 20, so a real run sees the real entries that are ordered first.
    const total = loadFixtures('hvac').length;
    const result = await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });

    assert.equal(result.found, total);
    assert.equal(result.costUsd, 0, 'fixture mode spends nothing');
    assert.equal(result.detailsCalls, total);

    const byName = new Map(result.leads.map((l) => [l.name, l]));
    assert.equal(byName.get('Bluebird Mechanical')?.score, 0, 'the service-problem lead is vetoed');
    assert.ok(result.rejected.length >= 2, 'stale and vetoed leads are rejected, not qualified');
    assert.ok(result.qualified.length > 0 && result.qualified.length < result.leads.length);

    const scores = result.leads.map((l) => l.score);
    assert.deepEqual(scores, [...scores].sort((a, b) => b - a), 'returned ranked');
  });

  await t('a second run spends nothing on businesses it already scored', async () => {
    const ws = await makeWorkspace();
    const first = await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    assert.ok(first.detailsCalls > 0);

    const second = await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    assert.equal(second.detailsCalls, 0, 'dedupe happens before the expensive call');
    assert.equal(second.skippedExisting, loadFixtures('hvac').length);
  });

  await t('a suppressed business never reaches a Details call', async () => {
    const ws = await makeWorkspace();
    await withWorkspace(ws, () =>
      addSuppression({ placeId: 'fixture:hvac-002', reason: 'existing_client' }),
    );

    const result = await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    assert.equal(result.skippedSuppressed, 1);
    assert.equal(result.detailsCalls, loadFixtures('hvac').length - 1);
    assert.ok(!result.leads.some((l) => l.placeId === 'fixture:hvac-002'));
  });

  await t('every run writes one activities row with its cost', async () => {
    const ws = await makeWorkspace();
    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });

    const rows = await withWorkspace(ws, () =>
      query<{ agent: string; action: string; status: string; payload: any }>(
        `SELECT agent, action, status, payload FROM activities
          WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = $1)`,
        [ws],
      ),
    );
    assert.equal(rows.length, 1, 'one row per run, not one per call');
    assert.equal(rows[0]?.agent, 'discovery');
    assert.equal(rows[0]?.status, 'ok');
    assert.ok(rows[0]?.payload.details_calls > 0);
  });

  console.log('\nfinding detection');

  await t('a praise review about answering at 11pm is not a complaint', async () => {
    // This is the case the first pattern set got wrong: it matched on "answered" and
    // flagged a five-star review praising exactly the thing we sell.
    const result = detectFinding([
      { rating: 5, publishTime: new Date().toISOString(),
        text: { text: 'Answered at 11pm on a Sunday and had someone out by midnight.' } },
      { rating: 5, publishTime: new Date().toISOString(),
        text: { text: 'Booked online in two minutes, confirmation came straight through.' } },
    ]);
    assert.equal(result.findingType, null);
    assert.match(result.insufficientReason ?? '', /no recent review/);
  });

  await t('an unanswered-call complaint is detected and dated', async () => {
    const when = new Date().toISOString();
    const result = detectFinding([
      { rating: 2, publishTime: when,
        text: { text: 'Left a message about no cooling and never heard back. Went elsewhere.' } },
    ]);
    assert.equal(result.findingType, 'no_callback');
    assert.equal(result.matches.length, 1);
    assert.equal(result.matches[0]?.publishTime, when, 'evidence carries the date for the human');
  });

  await t('real-world callback phrasings are detected, and praise is still not', async () => {
    // Verbatim phrasings a real-data test run (2026-08-30) showed the first pattern
    // set missed.
    const complaints = [
      'Great service, but still waiting on that call back though.',
      'Zahn never got back to me.',
      'No calls were ever returned.',
      'nobody in authority will return my calls',
    ];
    for (const text of complaints) {
      const result = detectFinding([
        { rating: 3, publishTime: new Date().toISOString(), text: { text } },
      ]);
      assert.equal(result.findingType, 'no_callback', `missed: "${text}"`);
    }

    const praise = detectFinding([
      { rating: 5, publishTime: new Date().toISOString(),
        text: { text: 'They always return my calls the same day. Wonderful company.' } },
    ]);
    assert.equal(praise.findingType, null, 'a five-star review praising callbacks is not a complaint');
  });

  await t('an after-hours complaint upgrades the finding type', async () => {
    const result = detectFinding([
      { rating: 2, publishTime: new Date().toISOString(),
        text: { text: 'Called after hours in July with no AC, straight to voicemail, no callback.' } },
    ]);
    assert.equal(result.findingType, 'after_hours_gap');
    assert.equal(result.afterHours, true);
  });

  await t('a two-year-old complaint is not a live signal', async () => {
    const old = new Date(Date.now() - 800 * 86_400_000).toISOString();
    const result = detectFinding([
      { rating: 1, publishTime: old, text: { text: 'Never called me back.' } },
    ]);
    assert.equal(result.findingType, null, 'stale evidence produces insufficient_evidence');
  });

  await t('the quoted-review guard catches a lifted sentence', async () => {
    const reviews = [{ text: { text: 'Left a voicemail on a Saturday about no cooling and did not hear back until Monday.' } }];
    assert.equal(
      containsQuotedReview('a few recent reviews mention trouble getting a callback', reviews),
      false,
      'a genuine paraphrase passes',
    );
    assert.equal(
      containsQuotedReview('They said they left a voicemail on a Saturday about no cooling and did not hear back', reviews),
      true,
      'a lifted run of words is caught',
    );
  });

  console.log('\naudit agent — the two refusals');

  await t('no revenue range while benchmarks are unverified', async () => {
    const ws = await makeWorkspace();

    // Hermetic: the gate is demonstrated on a vertical this test creates, so it never
    // goes stale when real research flips another seeded vertical. (hvac 08-21, medspa
    // 09-09 — both verified now, and this test no longer depends on which is which.)
    const slug = `testvert-${randomUUID().slice(0, 6)}`;
    await query(
      `INSERT INTO verticals (workspace_id, slug, display_name)
       VALUES ((SELECT id FROM workspaces WHERE slug = $1), $2, 'Test Vertical (unverified)')`,
      [ws, slug],
    );
    const placeId = `place-${slug}`;
    await query(
      `INSERT INTO businesses (workspace_id, place_id, name, vertical, stage)
       VALUES ((SELECT id FROM workspaces WHERE slug = $1), $2, 'Test Biz', $3, 'qualified')`,
      [ws, placeId, slug],
    );

    const err = await rejects(() => services.buildAudit(ws, placeId), BenchmarksUnverifiedError);
    assert.match(err.message, /benchmarks_verified = false/);

    const audits = await withWorkspace(ws, () =>
      query(`SELECT id FROM audits WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = $1)`, [ws]),
    );
    assert.equal(audits.length, 0, 'the refusal writes nothing at all');
  });

  await t('benchmarks cannot be verified without a citable source', async () => {
    // The DB constraint blocks the numbers being absent; this is the code-level rule
    // that the numbers must have come from somewhere.
    const ws = await makeWorkspace();
    await rejects(() => withWorkspace(ws, () => verifyForTest(ws, { source: 'guessed' })));
  });

  await t('a verified vertical produces a range with its method attached', async () => {
    const ws = await makeWorkspace();
    await verifyForTest(ws);
    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });

    const result = await services.buildAudit(ws, 'fixture:hvac-008');
    assert.equal(result.status, 'ready');
    assert.ok(result.auditId && result.approvalId);

    const audit = await withWorkspace(ws, () =>
      queryOne<any>(`SELECT * FROM audits WHERE id = $1`, [result.auditId]),
    );
    assert.ok(audit.revenue_low > 0 && audit.revenue_high > audit.revenue_low, 'a range, not a point');
    assert.ok(audit.revenue_method?.inputs, 'the arithmetic is stored for a human to check');
    assert.ok(audit.revenue_method?.sources, 'and so is where the numbers came from');
    assert.equal(audit.finding_type, 'after_hours_gap');

    const revenueLine: string = audit.script.scenes.revenue.voiceover;
    assert.match(revenueLine, /somewhere between/, 'the range is stated as a range');
    assert.match(revenueLine, /estimate, not a guarantee/, 'and the method travels with it');
  });

  await t('model output is checked, not trusted — a missing scene is refused', async () => {
    // toScriptOutput is the one place any provider's output becomes a script, so it is
    // the one place to test: the revenue scene is built here (never by the model, so
    // the range and its method cannot drift apart), and the five model-written scenes
    // must arrive whole. A silently filled-in scene is copy nobody chose.
    const input: ScriptInput = {
      businessName: 'Test Co',
      verticalName: 'HVAC',
      reviewCount: 40,
      rating: 4.2,
      findingType: 'missed_calls',
      findingSummary: 'a few recent reviews mention trouble getting a callback',
      gapText: "there's no after-hours call handling in place",
      revenueStatement: 'somewhere between $1 and $2 — an estimate, not a guarantee',
      ownerName: null,
      toneNotes: null,
    };
    const scene = (k: string) => ({ onScreen: k, voiceover: k });
    const scenes = {
      hook: scene('hook'), intro: scene('intro'), finding: scene('finding'),
      gap: scene('gap'), close: scene('close'),
    };

    const good = toScriptOutput(
      { findingText: 'f', gapText: 'g', ctaText: 'c', scenes }, input, 'ollama', 0, 100,
    );
    assert.equal(good.generator, 'ollama');
    assert.equal(good.scenes.revenue.onScreen, 'A range, not a promise', 'the revenue scene is ours, not the model’s');
    assert.equal(good.scenes.revenue.voiceover, input.revenueStatement, 'and the range and its method travel together');

    const noClose = { ...scenes, close: undefined };
    const err = await rejects(async () =>
      toScriptOutput({ findingText: 'f', gapText: 'g', ctaText: 'c', scenes: noClose }, input, 'ollama', 0, 100),
    );
    assert.match(err.message, /close scene/);

    const err2 = await rejects(async () =>
      toScriptOutput({ gapText: 'g', ctaText: 'c', scenes }, input, 'claude', 0, 100),
    );
    assert.match(err2.message, /findingText/);

    // Empty strings are the same failure: presence is not substance, and a hollow
    // scene would carry generator: 'ollama' with no fallbackReason at all.
    const err3 = await rejects(async () =>
      toScriptOutput({ ...{ findingText: '   ', gapText: 'g', ctaText: 'c' }, scenes }, input, 'ollama', 0, 100),
    );
    assert.match(err3.message, /findingText/);
    const err4 = await rejects(async () =>
      toScriptOutput(
        { findingText: 'f', gapText: 'g', ctaText: 'c', scenes: { ...scenes, hook: { onScreen: '', voiceover: 'v' } } },
        input, 'ollama', 0, 100,
      ),
    );
    assert.match(err4.message, /hook scene/);
  });

  const scriptInputFor = (): ScriptInput => ({
    businessName: 'Test Co',
    verticalName: 'HVAC',
    reviewCount: 40,
    rating: 4.2,
    findingType: 'missed_calls',
    findingSummary: 'a few recent reviews mention trouble getting a callback',
    gapText: "there's no after-hours call handling in place",
    revenueStatement: 'somewhere between $1 and $2 — an estimate, not a guarantee',
    ownerName: null,
    toneNotes: null,
  });

  // Env wins over the database by design, so ambient OLLAMA_* (the operator's real
  // .env) must not leak into these tests: a live key would steer the free-tier gate
  // at a free model and reach a live endpoint mid-suite. Snapshot, clear, restore.
  const LLM_ENV_KEYS = ['LLM_PROVIDER', 'OLLAMA_API_KEY', 'OLLAMA_MODEL'] as const;
  const snapshotLLMEnv = (): Record<string, string | undefined> =>
    Object.fromEntries(LLM_ENV_KEYS.map((k) => [k, process.env[k]])) as Record<string, string | undefined>;
  const restoreLLMEnv = (prior: Record<string, string | undefined>): void => {
    for (const k of LLM_ENV_KEYS) {
      if (prior[k] === undefined) delete process.env[k];
      else process.env[k] = prior[k]!;
    }
  };

  await t('FIXTURE_MODE refuses a metered Ollama model before any call is made', async () => {
    // OLLAMA_MODEL is free-form text; pointing it at a metered model must not let a
    // zero-dollar test run touch a metered endpoint. The refusal happens before the
    // fetch, so the fallback carries the reason instead of a silent spend.
    const priorLLMEnv = snapshotLLMEnv();
    for (const k of LLM_ENV_KEYS) delete process.env[k];
    const priorSecret = process.env.SETTINGS_SECRET;
    process.env.SETTINGS_SECRET = 'test-secret-not-a-real-one';
    const ws = await makeWorkspace();
    try {
      await withWorkspace(ws, async () => {
        await setSetting('LLM_PROVIDER', 'ollama');
        await setSetting('OLLAMA_API_KEY', 'test-key');
        await setSetting('OLLAMA_MODEL', 'glm-5.3');

        const out = await generateScript(scriptInputFor());
        assert.equal(out.generator, 'offline-template', 'must degrade, not spend');
        assert.match(out.fallbackReason ?? '', /free tier/, 'the reason names the invariant');
      });
    } finally {
      restoreLLMEnv(priorLLMEnv);
      if (priorSecret === undefined) delete process.env.SETTINGS_SECRET;
      else process.env.SETTINGS_SECRET = priorSecret;
    }
  });

  await t('a model refusal rethrows instead of degrading to the template', async () => {
    // json_object mode turns a refusal into prose with no JSON object in it. The
    // refusal contract is provider-independent: it surfaces loudly, it is never
    // relabeled as a technical failure with a parse-error reason.
    const priorLLMEnv = snapshotLLMEnv();
    for (const k of LLM_ENV_KEYS) delete process.env[k];
    const priorSecret = process.env.SETTINGS_SECRET;
    process.env.SETTINGS_SECRET = 'test-secret-not-a-real-one';
    const priorFetch = globalThis.fetch;
    const ws = await makeWorkspace();
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'I will not write a script to cold-contact anyone.' } }],
          usage: { total_tokens: 7 },
        }),
      )) as typeof fetch;
    try {
      await withWorkspace(ws, async () => {
        await setSetting('LLM_PROVIDER', 'ollama');
        await setSetting('OLLAMA_API_KEY', 'test-key');

        const err = await rejects(async () => generateScript(scriptInputFor()));
        assert.match(err.message, /declined to write/, 'the refusal survives, with its text');
      });
    } finally {
      globalThis.fetch = priorFetch;
      restoreLLMEnv(priorLLMEnv);
      if (priorSecret === undefined) delete process.env.SETTINGS_SECRET;
      else process.env.SETTINGS_SECRET = priorSecret;
    }
  });

  await t('a business with no usable review signal is refused, not stretched', async () => {
    const ws = await makeWorkspace();
    await verifyForTest(ws);
    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });

    // Pikes Peak already answers at 11pm and runs online booking — nothing to tell them.
    const result = await services.buildAudit(ws, 'fixture:hvac-004');
    assert.equal(result.status, 'insufficient_evidence');
    assert.equal(result.approvalId, null, 'nothing reaches the queue');
    assert.match(result.reason ?? '', /worse than none/);
  });

  await t('the audit never quotes a review, and carries the evidence anyway', async () => {
    const ws = await makeWorkspace();
    await verifyForTest(ws);
    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    const result = await services.buildAudit(ws, 'fixture:hvac-008');

    const audit = await withWorkspace(ws, () =>
      queryOne<any>(`SELECT * FROM audits WHERE id = $1`, [result.auditId]),
    );
    const reviews = loadFixtures('hvac').find((p) => p.id === 'fixture:hvac-008')!.reviews ?? [];

    assert.equal(containsQuotedReview(audit.finding_text, reviews), false);
    assert.equal(containsQuotedReview(audit.script.scenes.finding.voiceover, reviews), false);
    assert.ok(audit.evidence.matched_reviews.length > 0, 'raw review text stays in evidence');
    assert.ok(
      audit.evidence.matched_reviews[0].text.length > 0,
      'so a human can verify the finding in seconds',
    );
  });

  await t('the script satisfies the AuditVideoProps contract', async () => {
    const ws = await makeWorkspace();
    await verifyForTest(ws);
    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    const result = await services.buildAudit(ws, 'fixture:hvac-008');

    const audit = await withWorkspace(ws, () =>
      queryOne<any>(`SELECT script FROM audits WHERE id = $1`, [result.auditId]),
    );
    const { props, scenes } = audit.script;

    for (const key of ['businessName', 'vertical', 'reviewCount', 'rating', 'findingText',
                       'gapText', 'revenueLow', 'revenueHigh', 'ctaText']) {
      assert.ok(props[key] !== undefined, `props.${key} is present`);
    }
    assert.equal(props.ownerName, null, 'unverified owner name is null, never a guess');
    // Compared as a set: jsonb doesn't preserve key order, and nothing depends on it —
    // the renderer walks SCENE_ORDER, not the object's keys.
    assert.deepEqual(
      Object.keys(scenes).sort(),
      ['close', 'finding', 'gap', 'hook', 'intro', 'revenue'],
      'all six scenes present',
    );
    for (const [name, scene] of Object.entries(scenes as Record<string, any>)) {
      assert.ok(scene.voiceover?.length > 0, `${name} has a voiceover`);
      assert.ok(scene.onScreen?.length > 0, `${name} has on-screen text`);
    }
  });

  await t('building an audit does not move the business to audited', async () => {
    const ws = await makeWorkspace();
    await verifyForTest(ws);
    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    await services.buildAudit(ws, 'fixture:hvac-008');

    const detail = await services.getBusiness(ws, 'fixture:hvac-008');
    assert.equal(detail?.business.stage, 'qualified', 'the stage moves when a human approves');
  });

  await t('re-running the audit does not stack a second draft', async () => {
    // `audit --all` re-runs against everything still at `qualified`. Before this guard
    // every run minted another pending approval for the same business, and approving a
    // stale duplicate failed on "Illegal stage transition: audited → audited".
    const ws = await makeWorkspace();
    await verifyForTest(ws);
    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    const first = await services.buildAudit(ws, 'fixture:hvac-008');
    assert.equal(first.status, 'ready');

    const second = await services.buildAudit(ws, 'fixture:hvac-008');
    assert.equal(second.status, 'skipped', 'the second run declines to duplicate the draft');
    assert.match(second.reason ?? '', /already waiting/);

    const pending = await services.listApprovals(ws, 'audit');
    const forThisPlace = pending.filter((a) => a.place_id === 'fixture:hvac-008');
    assert.equal(forThisPlace.length, 1, 'exactly one draft waiting');
  });

  await t('a skipped rebuild is itself a logged action, and says how long the draft sat', async () => {
    // The skip is where a frozen draft goes invisible: nothing spends, nothing queues,
    // and without a row the dashboard shows a queue nobody knows is stuck.
    const ws = await makeWorkspace();
    await verifyForTest(ws);
    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    await services.buildAudit(ws, 'fixture:hvac-008');
    const second = await services.buildAudit(ws, 'fixture:hvac-008');
    assert.equal(second.status, 'skipped');
    assert.match(second.reason ?? '', /already waiting/, 'the operator learns why at the CLI');
    assert.match(second.reason ?? '', /less than a day/, 'the skip reason carries the draft age');

    const rows = await withWorkspace(ws, () =>
      query<{ status: string; payload: any }>(
        `SELECT status, payload FROM activities
          WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = $1)
            AND place_id = 'fixture:hvac-008' AND agent = 'audit' AND action = 'build'
            AND payload->>'status' = 'skipped'`,
        [ws],
      ),
    );
    assert.equal(rows.length, 1, 'the skip writes its activities row (guardrail 8)');
    assert.ok(rows[0]?.payload.pending_approval_id, 'the skip names the draft it declined to duplicate');
  });

  await t('approving a stale duplicate explains itself, and rolls back cleanly', async () => {
    const ws = await makeWorkspace();
    await verifyForTest(ws);
    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    const audit = await services.buildAudit(ws, 'fixture:hvac-008');
    await services.approveItem(ws, audit.approvalId!, { by: 'human' });

    // Recreate the pre-7d08edd leftover this message exists for: a pending draft on a
    // business that is already audited.
    const wsId = await queryOne<{ id: string }>(`SELECT id FROM workspaces WHERE slug = $1`, [ws]);
    await query(
      `INSERT INTO approvals (workspace_id, place_id, kind, payload, evidence)
       VALUES ($1, 'fixture:hvac-008', 'audit', $2, '{}'::jsonb)`,
      [wsId!.id, JSON.stringify({ auditId: audit.auditId })],
    );
    const stale = await queryOne<{ id: string }>(
      `SELECT id FROM approvals WHERE workspace_id = $1 AND kind = 'audit' AND status = 'pending'`,
      [wsId!.id],
    );

    const err = await rejects(() => services.approveItem(ws, stale!.id, { by: 'human' }));
    assert.match(err.message, /already audited/, 'the operator is told what the state is and what to do');

    const fakeRow = await queryOne<{ status: string }>(`SELECT status FROM approvals WHERE id = $1`, [stale!.id]);
    assert.equal(fakeRow?.status, 'pending', 'the failed approval rolled back');
    const auditRow = await withWorkspace(ws, () =>
      queryOne<{ status: string }>(`SELECT status FROM audits WHERE id = $1`, [audit.auditId]),
    );
    assert.equal(auditRow?.status, 'approved', 'the real audit keeps its legitimate state');
  });

  await t('an unexpected stage gets the real transition error, not the stale-duplicate story', async () => {
    // audited → audited is the stale-duplicate signature. Any other illegal transition
    // means a stage the queue doesn't expect, and misdiagnosing that as a stale
    // duplicate would send the operator rejecting drafts that aren't the problem.
    const ws = await makeWorkspace();
    await verifyForTest(ws);
    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    const audit = await services.buildAudit(ws, 'fixture:hvac-008');
    await withWorkspace(ws, () =>
      query(`UPDATE businesses SET stage = 'outreached' WHERE place_id = 'fixture:hvac-008'`),
    );

    const err = await rejects(() => services.approveItem(ws, audit.approvalId!, { by: 'human' }));
    assert.match(err.message, /Illegal stage transition: outreached → audited/);
    assert.doesNotMatch(err.message, /already audited/, 'no stale-duplicate diagnosis for a corrupt state');
  });

  await t('a suppressed business is never audited', async () => {
    const ws = await makeWorkspace();
    await verifyForTest(ws);
    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    await withWorkspace(ws, () =>
      addSuppression({ placeId: 'fixture:hvac-008', reason: 'existing_client' }),
    );

    await rejects(() => services.buildAudit(ws, 'fixture:hvac-008'), SuppressedError);
  });

  console.log('\napproval decides the lifecycle');

  await t('approving an audit is what moves the business to audited', async () => {
    const ws = await makeWorkspace();
    await verifyForTest(ws);
    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    const audit = await services.buildAudit(ws, 'fixture:hvac-008');

    const before = await services.getBusiness(ws, 'fixture:hvac-008');
    assert.equal(before?.business.stage, 'qualified');

    const decision = await services.approveItem(ws, audit.approvalId!, { by: 'human' });
    assert.deepEqual(decision.transition, { from: 'qualified', to: 'audited' });

    const after = await services.getBusiness(ws, 'fixture:hvac-008');
    assert.equal(after?.business.stage, 'audited');

    const row = await withWorkspace(ws, () =>
      queryOne<{ status: string }>(`SELECT status FROM audits WHERE id = $1`, [audit.auditId]),
    );
    assert.equal(row?.status, 'approved');
  });

  await t('rejecting leaves the business where it was, so the audit can be rebuilt', async () => {
    const ws = await makeWorkspace();
    await verifyForTest(ws);
    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    const audit = await services.buildAudit(ws, 'fixture:hvac-008');

    const decision = await services.rejectItem(ws, audit.approvalId!, {
      by: 'human',
      reason: 'inaccurate',
    });
    assert.equal(decision.transition, null);

    const after = await services.getBusiness(ws, 'fixture:hvac-008');
    assert.equal(after?.business.stage, 'qualified');

    const row = await withWorkspace(ws, () =>
      queryOne<{ status: string }>(`SELECT status FROM audits WHERE id = $1`, [audit.auditId]),
    );
    assert.equal(row?.status, 'rejected');
  });

  await t('an edited script is what gets stored, not the agent draft', async () => {
    const ws = await makeWorkspace();
    await verifyForTest(ws);
    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    const audit = await services.buildAudit(ws, 'fixture:hvac-008');

    const original = await services.getApproval(ws, audit.approvalId!);
    const scenes = (original!.payload as any).scenes;
    scenes.hook.voiceover = 'A human rewrote this opening.';

    await services.approveItem(ws, audit.approvalId!, {
      by: 'human',
      editedPayload: { ...(original!.payload as any), scenes },
    });

    const decided = await services.getApproval(ws, audit.approvalId!);
    assert.equal(
      (decided!.edited_payload as any).scenes.hook.voiceover,
      'A human rewrote this opening.',
    );
    assert.notEqual(
      (decided!.payload as any).scenes.hook.voiceover,
      'A human rewrote this opening.',
      'the original draft is kept alongside the edit',
    );
  });

  await t('a decided item cannot be decided again', async () => {
    const ws = await makeWorkspace();
    await verifyForTest(ws);
    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    const audit = await services.buildAudit(ws, 'fixture:hvac-008');

    await services.approveItem(ws, audit.approvalId!, { by: 'human' });
    await rejects(() => services.approveItem(ws, audit.approvalId!, { by: 'human' }));
    await rejects(() => services.rejectItem(ws, audit.approvalId!, { by: 'human', reason: 'no' }));
  });

  console.log('\nservices layer');

  await t('getPipeline returns cards and filters by vertical', async () => {
    const id = `place-pipe-${randomUUID().slice(0, 6)}`;
    await withWorkspace(slug, () => makeBusiness(id, { slug, name: 'Pipeline Co' }));

    const cards = await services.getPipeline(slug);
    const card = cards.find((c) => c.place_id === id);
    assert.ok(card, 'the seeded business shows on the board');
    assert.equal(card!.stage, 'discovered');
    assert.equal(card!.stale, false, 'a business created just now is not stale');
    assert.equal(typeof card!.days_in_stage, 'number');

    assert.equal((await services.getPipeline(slug, { vertical: 'medspa' })).length, 0);
    assert.ok((await services.getPipeline(slug, { stage: 'discovered' })).length > 0);
  });

  await t('getBusiness returns the record with its legal next stages', async () => {
    const id = `place-detail-${randomUUID().slice(0, 6)}`;
    await withWorkspace(slug, async () => {
      await makeBusiness(id, { slug });
      await logInitialStage(id, 'test');
    });

    const detail = await services.getBusiness(slug, id);
    assert.ok(detail);
    assert.equal(detail!.business.place_id, id);
    assert.equal(detail!.transitions.length, 1);
    assert.deepEqual(detail!.next_stages.sort(), ['churn_risk', 'declined', 'qualified', 'rejected']);

    assert.equal(await services.getBusiness(slug, 'no-such-place'), undefined);
  });

  await t('explainScore says so when discovery has not scored the lead', async () => {
    const id = `place-score-${randomUUID().slice(0, 6)}`;
    await withWorkspace(slug, () => makeBusiness(id, { slug }));

    const explained = await services.explainScore(slug, id);
    assert.ok(explained);
    assert.equal(explained!.score, null);
    assert.match(explained!.note ?? '', /has not scored/);
    assert.deepEqual(
      explained!.factors.map((f) => f.factor).sort(),
      ['count_fit', 'rating_quality', 'recency', 'website_gap'],
      'factors come from the vertical row, not from code',
    );
  });

  await t('getCosts totals spend and leaves undefined averages null', async () => {
    const report = await services.getCosts(slug);
    assert.ok(report.total > 0, 'the budget test above spent something');
    assert.equal(report.by_service.length, 6, 'every metered service is listed, capped or not');

    const eleven = report.by_service.find((s) => s.service === 'elevenlabs');
    assert.equal(eleven?.cap, 1, 'the cap set earlier shows up');
    assert.ok((eleven?.used ?? 0) > 1, 'and it is over budget');

    const places = report.by_service.find((s) => s.service === 'places');
    assert.equal(places?.cap, null);
    assert.equal(places?.used, null, 'uncapped is null, not zero');

    assert.equal(report.per_client, null, 'no clients yet — undefined, not zero');
  });

  await t('moveStage validates a human drag the same as an agent move', async () => {
    const id = `place-drag-${randomUUID().slice(0, 6)}`;
    await withWorkspace(slug, () => makeBusiness(id, { slug }));

    await rejects(
      () => services.moveStage(slug, id, 'client', { by: 'human' }),
      InvalidTransitionError,
    );
    const moved = await services.moveStage(slug, id, 'qualified', { by: 'human', reason: 'looks good' });
    assert.deepEqual(moved, { from: 'discovered', to: 'qualified' });
  });

  await t('approve and reject work through the service surface', async () => {
    const id = await withWorkspace(slug, () =>
      createApproval({ kind: 'audit', payload: { finding: 'draft' } }),
    );

    const pending = await services.listApprovals(slug, 'audit');
    assert.ok(pending.some((a) => a.id === id));

    await services.approveItem(slug, id, { by: 'human', editedPayload: { finding: 'edited' } });
    const after = await services.getApproval(slug, id);
    assert.equal(after?.status, 'approved');
    assert.equal((after?.edited_payload as any)?.finding, 'edited');
  });

  await t('unbuilt operations fail loudly and name their work package', async () => {
    const outreach = await rejects(
      () => services.queueOutreach(slug, 'x'),
      services.NotImplementedError,
    );
    assert.match(outreach.message, /WP-9/);
  });

  await t('the kill switch round-trips through services', async () => {
    // This used to assert NotImplementedError. It is built now — and the switch being
    // real is exactly why it must be put back: leaving a test workspace paused starves
    // every claim after it, which is what a paused production workspace would do too.
    await services.pauseAgents(slug, true);
    assert.equal(await services.agentsPaused(slug), true);

    await services.pauseAgents(slug, false);
    assert.equal(await services.agentsPaused(slug), false);
  });

  console.log('\nsettings');

  // The settings tests exercise the database path, and env deliberately outranks it.
  // A real key left in the environment would both break the assertions and — when one
  // fails — print the operator's live credential into the test output. Clear them for
  // the whole section and restore afterwards.
  const realEnv: Record<string, string | undefined> = {};
  for (const k of ['ANTHROPIC_API_KEY', 'GOOGLE_PLACES_API_KEY', 'ELEVENLABS_API_KEY',
                   'ANTHROPIC_MODEL', 'ELEVENLABS_VOICE_ID', 'SETTINGS_SECRET']) {
    realEnv[k] = process.env[k];
    delete process.env[k];
  }

  await t('a stored secret round-trips but is never readable from the list', async () => {
    process.env.SETTINGS_SECRET = 'test-secret-not-a-real-one';
    const ws = await makeWorkspace();

    await withWorkspace(ws, async () => {
      await setSetting('ANTHROPIC_API_KEY', 'sk-ant-test-abcdefgh1234');
      // assert.ok, not assert.equal: a failed equality check prints both values, which
      // is exactly how a live credential ends up in a log.
      assert.ok(
        (await getSetting('ANTHROPIC_API_KEY')) === 'sk-ant-test-abcdefgh1234',
        'the stored secret round-trips',
      );

      const listed = (await listSettings()).find((s) => s.key === 'ANTHROPIC_API_KEY')!;
      assert.equal(listed.source, 'database');
      assert.equal(listed.preview, '••••1234', 'only a four-character tail escapes');
      assert.ok(!JSON.stringify(listed).includes('abcdefgh'), 'the key itself never appears');
    });
  });

  await t('the stored value is encrypted on disk, not just hidden', async () => {
    process.env.SETTINGS_SECRET = 'test-secret-not-a-real-one';
    const ws = await makeWorkspace();
    await withWorkspace(ws, () => setSetting('ANTHROPIC_API_KEY', 'sk-ant-plaintext-canary'));

    const row = await pool.query<{ value: string | null; value_encrypted: string | null }>(
      `SELECT value, value_encrypted FROM settings
        WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = $1) AND key = 'ANTHROPIC_API_KEY'`,
      [ws],
    );
    assert.equal(row.rows[0]?.value, null, 'secrets never land in the plaintext column');
    assert.ok(!row.rows[0]?.value_encrypted?.includes('canary'), 'and the ciphertext is ciphertext');
  });

  await t('the environment wins over anything stored', async () => {
    process.env.SETTINGS_SECRET = 'test-secret-not-a-real-one';
    const ws = await makeWorkspace();
    await withWorkspace(ws, () => setSetting('ANTHROPIC_API_KEY', 'from-the-database'));

    process.env.ANTHROPIC_API_KEY = 'from-the-environment';
    try {
      await withWorkspace(ws, async () => {
        assert.ok(
          (await getSetting('ANTHROPIC_API_KEY')) === 'from-the-environment',
          'env outranks the database',
        );
        const listed = (await listSettings()).find((s) => s.key === 'ANTHROPIC_API_KEY')!;
        assert.equal(listed.source, 'env', 'the screen shows it cannot be changed there');
      });
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });

  await t('a secret cannot be stored without SETTINGS_SECRET', async () => {
    const ws = await makeWorkspace();
    delete process.env.SETTINGS_SECRET;
    try {
      await rejects(
        () => withWorkspace(ws, () => setSetting('ANTHROPIC_API_KEY', 'nope')),
        SettingsSecretMissing,
      );
      // Non-secret settings still work — a model name is not a credential.
      await withWorkspace(ws, () => setSetting('ANTHROPIC_MODEL', 'claude-sonnet-5'));
      assert.equal(
        await withWorkspace(ws, () => getSetting('ANTHROPIC_MODEL')),
        'claude-sonnet-5',
      );
    } finally {
      process.env.SETTINGS_SECRET = 'test-secret-not-a-real-one';
    }
  });

  await t('a rotated SETTINGS_SECRET reads as unset, not as a crash', async () => {
    process.env.SETTINGS_SECRET = 'the-original-secret';
    const ws = await makeWorkspace();
    await withWorkspace(ws, () => setSetting('ANTHROPIC_API_KEY', 'sk-ant-written-under-old'));

    process.env.SETTINGS_SECRET = 'a-different-secret-entirely';
    await withWorkspace(ws, async () => {
      assert.equal(await getSetting('ANTHROPIC_API_KEY'), undefined);
      const listed = (await listSettings()).find((s) => s.key === 'ANTHROPIC_API_KEY')!;
      assert.equal(listed.source, 'unset', 'the screen asks for it again rather than failing');
    });
  });

  await t('clearing a setting removes it', async () => {
    process.env.SETTINGS_SECRET = 'test-secret-not-a-real-one';
    const ws = await makeWorkspace();
    await withWorkspace(ws, async () => {
      await setSetting('ELEVENLABS_VOICE_ID', 'some-voice');
      await clearSetting('ELEVENLABS_VOICE_ID');
      assert.equal(await getSetting('ELEVENLABS_VOICE_ID'), undefined);
    });
  });

  for (const [k, v] of Object.entries(realEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }

  console.log('\nper-market tuning');

  await t('a workspace override beats the global default, and does not leak', async () => {
    const ws = await makeWorkspace();
    const globalBefore = await withWorkspace(ws, () => getVertical('hvac'));

    await withWorkspace(ws, async () => {
      await upsertVerticalOverride(await workspaceIdOf(ws), {
        slug: 'hvac',
        scoringWeights: { recency: 0.35, count_fit: 0.2, rating_quality: 0.2, website_gap: 0.25 },
        qualifyThreshold: 55,
        rejectFloor: 30,
      });
    });

    const tuned = await withWorkspace(ws, () => getVertical('hvac'));
    assert.equal(tuned.scoring_weights.website_gap, 0.25, 'the override is what resolves');
    assert.equal(tuned.qualify_threshold, 55);

    // A different workspace must still see the global default — the whole point of
    // scoping tuning per market is that markets don't affect each other.
    const other = await makeWorkspace();
    const untouched = await withWorkspace(other, () => getVertical('hvac'));
    assert.equal(untouched.scoring_weights.website_gap, globalBefore.scoring_weights.website_gap);
    assert.equal(untouched.qualify_threshold, globalBefore.qualify_threshold);
  });

  await t('an override inherits unverified benchmarks — tuning is not permission', async () => {
    const ws = await makeWorkspace();
    const placeId = `place-tuned-${randomUUID().slice(0, 6)}`;
    // Hermetic (was medspa, which is researched now): a test-owned global vertical that
    // never ships verified, with a tuned override on it. Fixed slug + pre-delete keeps
    // the global row from leaking into the seed-assertion test on later runs.
    const testSlug = 'testvert-override';
    await query(`DELETE FROM verticals WHERE workspace_id IS NULL AND slug = $1`, [testSlug]);
    await query(
      `INSERT INTO verticals (workspace_id, slug, display_name)
       VALUES (NULL, $1, 'Test Vertical (override, unverified)')`,
      [testSlug],
    );

    await withWorkspace(ws, async () => {
      const tuned = await upsertVerticalOverride(await workspaceIdOf(ws), {
        slug: testSlug,
        qualifyThreshold: 50,
      });
      assert.equal(tuned.benchmarks_verified, false, 'retuning a market cannot unlock a dollar claim');

      await query(
        `INSERT INTO businesses (workspace_id, place_id, name, vertical, stage)
         VALUES ((SELECT id FROM workspaces WHERE slug = $1), $2, 'Tuned Biz', $3, 'qualified')`,
        [ws, placeId, testSlug],
      );
    });

    try {
      await rejects(() => services.buildAudit(ws, placeId), BenchmarksUnverifiedError);
    } finally {
      await query(`DELETE FROM verticals WHERE slug = $1`, [testSlug]);
    }
  });

  await t('an override with weights that do not sum to 1 is refused', async () => {
    const ws = await makeWorkspace();
    await withWorkspace(ws, async () => {
      await upsertVerticalOverride(await workspaceIdOf(ws), {
        slug: 'hvac',
        scoringWeights: { recency: 0.9, website_gap: 0.9 },
      });
    });
    // The guard is at load, where a bad row can still be caught before it silently
    // rescales every score in that market.
    await rejects(() => services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length }), Error);
  });

  await t('a tuned market inherits researched benchmarks it never copied', async () => {
    const ws = await makeWorkspace();

    await withWorkspace(ws, async () => {
      await upsertVerticalOverride(await workspaceIdOf(ws), { slug: 'hvac', qualifyThreshold: 55 });

      // the-second-market's actual state: tuned on 2026-08-15, while hvac's benchmarks were
      // still unverified, so the override snapshotted NULLs. Left shadowing the global,
      // that snapshot means the market refuses to state a range forever — and nothing
      // anywhere says why.
      await query(
        `UPDATE verticals SET monthly_calls = NULL, missed_call_rate = NULL, close_rate = NULL,
                              avg_ticket_usd = NULL, benchmarks_verified = false
          WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = $1) AND slug = 'hvac'`,
        [ws],
      );

      const vertical = await getVertical('hvac');
      assert.equal(vertical.qualify_threshold, 55, 'its own tuning survives');
      assert.equal(vertical.benchmarks_verified, true, 'and it inherits the research');
      assert.equal(vertical.monthly_calls, 150);
      assert.doesNotThrow(() => assertBenchmarksVerified(vertical));
    });
  });

  await t('a market that researched its own numbers keeps them', async () => {
    const ws = await makeWorkspace();
    await verifyForTest(ws, { source: 'Synthetic per-market benchmarks for tests only.' });

    await withWorkspace(ws, async () => {
      const vertical = await getVertical('hvac');
      // 320, not the global 150 — having its own monthly_calls is what marks a market
      // as having done the work, and inheritance must not overwrite that.
      assert.equal(vertical.monthly_calls, 320);
      assert.equal(vertical.avg_ticket_usd, 480);
    });
  });

  console.log('\njob queue');

  /**
   * Each queue test gets its own workspace. claim() is FIFO by design, so a job one test
   * leaves queued is the job the next test claims — which looks exactly like the claim
   * being broken. Isolating them keeps the failure message honest.
   */
  async function jobTest(name: string, fn: (ws: string) => Promise<void>): Promise<void> {
    const ws = await makeWorkspace();
    await t(name, () => withWorkspace(ws, () => fn(ws)));
  }

  await jobTest('a claimed job is claimed exactly once', async (ws) => {
    const id = `place-job-${randomUUID().slice(0, 6)}`;
    await makeBusiness(id, { slug: ws });
    const jobId = await enqueue({ kind: 'render_video', placeId: id, payload: { n: 1 } });

    const first = await claim('worker-a');
    assert.equal(first?.id, jobId);
    assert.equal(first?.status, 'running');
    assert.equal(first?.attempts, 1);
    assert.equal(first?.claimed_by, 'worker-a');

    // SKIP LOCKED plus the status change: the second worker sees nothing rather than
    // blocking on the row or being handed the same render twice.
    assert.equal(await claim('worker-b'), undefined);

    await complete(jobId, { ok: true });
    assert.equal((await getJob(jobId))?.status, 'done');
  });

  await jobTest('a worker only claims work it advertises a capability for', async (ws) => {
    const id = `place-cap-${randomUUID().slice(0, 6)}`;
    await makeBusiness(id, { slug: ws });
    const jobId = await enqueue({ kind: 'render_video', placeId: id, requires: RENDER_CAPABILITY });

    // VPS1's worker: Postgres and the API live there, a 1080p render must not.
    assert.equal(await claim('vps1-worker'), undefined);

    const render = await claim('render-box', [RENDER_CAPABILITY]);
    assert.equal(render?.id, jobId);
    await complete(jobId);
  });

  await jobTest('a failure retries behind a backoff, then gives up', async (ws) => {
    const id = `place-fail-${randomUUID().slice(0, 6)}`;
    await makeBusiness(id, { slug: ws });
    const jobId = await enqueue({ kind: 'render_video', placeId: id, maxAttempts: 2 });

    await claim('worker-a');
    const firstFailure = await fail(jobId, 'chromium ran out of memory');
    assert.equal(firstFailure.willRetry, true);
    assert.equal((await getJob(jobId))?.status, 'queued');

    // The backoff is real: the retry is not immediately claimable.
    assert.equal(await claim('worker-a'), undefined);

    await query(`UPDATE jobs SET run_after = now() WHERE id = $1`, [jobId]);
    assert.equal((await claim('worker-a'))?.attempts, 2);

    const lastFailure = await fail(jobId, 'chromium ran out of memory');
    assert.equal(lastFailure.willRetry, false);
    const dead = await getJob(jobId);
    assert.equal(dead?.status, 'failed');
    assert.match(dead?.last_error ?? '', /out of memory/);
  });

  await jobTest('a job with no error cannot be marked failed', async (ws) => {
    const id = `place-noerr-${randomUUID().slice(0, 6)}`;
    await makeBusiness(id, { slug: ws });
    const jobId = await enqueue({ kind: 'render_video', placeId: id });
    // The CHECK constraint, not the code path — a failed job carrying no reason is
    // indistinguishable from one that silently vanished.
    await rejects(() =>
      query(`UPDATE jobs SET status = 'failed', last_error = NULL WHERE id = $1`, [jobId]),
    );
  });

  await jobTest('a worker that stops heartbeating has its job requeued', async (ws) => {
    const id = `place-stale-${randomUUID().slice(0, 6)}`;
    await makeBusiness(id, { slug: ws });
    const jobId = await enqueue({ kind: 'render_video', placeId: id });

    await claim('worker-that-dies');
    await heartbeat(jobId);
    assert.equal(await reapStale(), 0, 'a live worker is not reaped');

    await query(`UPDATE jobs SET heartbeat_at = now() - interval '1 hour' WHERE id = $1`, [jobId]);
    assert.equal(await reapStale(), 1);

    const requeued = await getJob(jobId);
    assert.equal(requeued?.status, 'queued');
    assert.match(requeued?.last_error ?? '', /stopped heartbeating/);
  });

  await jobTest('paused agents claim nothing, on any box', async (ws) => {
    const id = `place-pause-${randomUUID().slice(0, 6)}`;
    await makeBusiness(id, { slug: ws });
    const jobId = await enqueue({ kind: 'render_video', placeId: id });

    await setPaused(true);
    assert.equal(await isPaused(), true);
    assert.equal(await claim('worker-a'), undefined);
    assert.equal(await claim('render-box', [RENDER_CAPABILITY]), undefined);

    await setPaused(false);
    assert.equal((await claim('worker-a'))?.id, jobId);
    await complete(jobId);
  });

  console.log('\nrender');

  await t('rendering refuses an audit that has not been approved', async () => {
    const id = `place-unapproved-${randomUUID().slice(0, 6)}`;
    await withWorkspace(slug, async () => {
      await makeBusiness(id, { slug, stage: 'qualified' });
      const approvalId = await createApproval({
        kind: 'audit',
        placeId: id,
        payload: { auditId: null, props: { businessName: 'Test Co' } },
      });

      // Still pending. The render is the first thing downstream of the queue, so this
      // is where "nothing happens without a human" stops being a convention.
      const err = await rejects(() => renderVideo({ approvalId }), NotApprovedError);
      assert.match(err.message, /pending/);
    });
  });

  await t('approving an audit queues the render off the approved copy', async () => {
    const id = `place-approve-render-${randomUUID().slice(0, 6)}`;
    await withWorkspace(slug, async () => {
      await makeBusiness(id, { slug, stage: 'qualified' });
      await logInitialStage(id, 'test');
    });

    const approvalId = await withWorkspace(slug, () =>
      createApproval({
        kind: 'audit',
        placeId: id,
        payload: { auditId: null, props: { businessName: 'Test Co' } },
      }),
    );

    const decision = await services.approveItem(slug, approvalId, {
      by: 'test',
      editedPayload: { auditId: null, props: { businessName: 'Edited Co' } },
    });

    assert.ok(decision.jobId, 'approving an audit should queue a render');

    await withWorkspace(slug, async () => {
      const job = await getJob(decision.jobId as string);
      assert.equal(job?.kind, 'render_video');
      assert.equal(job?.status, 'queued');
      // Only a render-capable box may pick it up.
      assert.equal(job?.requires, RENDER_CAPABILITY);
      assert.equal(job?.payload.approvalId, approvalId);

      // And the render will read the human's edit, not the agent's draft.
      const props = (await requireApproved(approvalId, 'audit')).props as { businessName: string };
      assert.equal(props.businessName, 'Edited Co');
    });
  });

  await t('a rejected audit queues nothing', async () => {
    const id = `place-reject-render-${randomUUID().slice(0, 6)}`;
    await withWorkspace(slug, async () => {
      await makeBusiness(id, { slug, stage: 'qualified' });
      await logInitialStage(id, 'test');
    });

    const approvalId = await withWorkspace(slug, () =>
      createApproval({ kind: 'audit', placeId: id, payload: { auditId: null, props: {} } }),
    );

    const decision = await services.rejectItem(slug, approvalId, {
      by: 'test',
      reason: 'the finding is too thin to send',
    });
    assert.equal(decision.jobId, null);

    await withWorkspace(slug, async () => {
      const queued = (await listJobs('queued')).filter((j) => j.place_id === id);
      assert.equal(queued.length, 0);
    });
  });

  console.log('\nwatch tracking');

  /** A rendered video with a token, the state the landing page needs. */
  async function makeVideo(ws: string, placeId: string, token: string): Promise<string> {
    await withWorkspace(ws, () => makeBusiness(placeId, { slug: ws, name: 'Watched Co' }));
    const row = await pool.query<{ id: string }>(
      `INSERT INTO videos (workspace_id, place_id, status, token, url, duration_s)
       VALUES ((SELECT id FROM workspaces WHERE slug = $1), $2, 'rendered', $3, '/tmp/x.mp4', 140)
       RETURNING id`,
      [ws, placeId, token],
    );
    return row.rows[0]!.id;
  }

  await t('a token resolves to exactly one video, and a wrong one to nothing', async () => {
    const ws = await makeWorkspace();
    const token = `tok-${randomUUID()}`;
    const videoId = await makeVideo(ws, `place-watch-${randomUUID().slice(0, 6)}`, token);

    const found = await getVideoByToken(token);
    assert.equal(found?.video.id, videoId);
    assert.equal(found?.businessName, 'Watched Co');

    assert.equal(await getVideoByToken(`${token}x`), undefined);
    assert.equal(await getVideoByToken(''), undefined);
  });

  await t('a video that has not rendered has no landing page', async () => {
    const ws = await makeWorkspace();
    const token = `tok-${randomUUID()}`;
    const videoId = await makeVideo(ws, `place-unrendered-${randomUUID().slice(0, 6)}`, token);
    await pool.query(`UPDATE videos SET status = 'rendering' WHERE id = $1`, [videoId]);

    // A half-written file served to a prospect is worse than a dead link.
    assert.equal(await getVideoByToken(token), undefined);
  });

  await t('watch progress only ever goes up', async () => {
    const ws = await makeWorkspace();
    const token = `tok-${randomUUID()}`;
    const placeId = `place-progress-${randomUUID().slice(0, 6)}`;
    await makeVideo(ws, placeId, token);

    await recordWatchEvent({ token, kind: 'open' });
    await recordWatchEvent({ token, kind: 'play' });
    await recordWatchEvent({ token, kind: 'progress', pct: 75 });

    // Seeking back, or a second viewer who bails early, must not erase the 75.
    const after = await recordWatchEvent({ token, kind: 'progress', pct: 25 });
    assert.equal(after?.maxWatchedPct, 75);

    const ended = await recordWatchEvent({ token, kind: 'ended' });
    assert.equal(ended?.maxWatchedPct, 100);

    await withWorkspace(ws, async () => {
      const summary = await getWatchSummary(placeId);
      assert.equal(summary?.maxWatchedPct, 100);
      assert.ok(summary?.firstPlayedAt, 'play stamps first_played_at');
      assert.equal(summary?.events.length, 5);
    });
  });

  await t('a malformed event is dropped rather than written', async () => {
    const ws = await makeWorkspace();
    const token = `tok-${randomUUID()}`;
    const placeId = `place-malformed-${randomUUID().slice(0, 6)}`;
    await makeVideo(ws, placeId, token);

    // 33 is not a quartile. Recording it as a bare progress row would violate the CHECK
    // and take the public endpoint down with a 500.
    assert.equal(await recordWatchEvent({ token, kind: 'progress', pct: 33 }), undefined);
    assert.equal(await recordWatchEvent({ token, kind: 'progress' }), undefined);
    assert.equal(await recordWatchEvent({ token: 'nope', kind: 'play' }), undefined);
    assert.equal(isWatchEvent('evil'), false);

    await withWorkspace(ws, async () => {
      const summary = await getWatchSummary(placeId);
      assert.equal(summary?.events.length, 0);
    });
  });

  await t('a viewer address is never stored raw, and needs a salt to be stored at all', async () => {
    const ws = await makeWorkspace();
    const token = `tok-${randomUUID()}`;
    const placeId = `place-ip-${randomUUID().slice(0, 6)}`;
    await makeVideo(ws, placeId, token);

    const salt = process.env.TRACKING_SALT;
    const settings = process.env.SETTINGS_SECRET;
    try {
      process.env.TRACKING_SALT = 'test-salt';
      const hashed = hashViewer('203.0.113.9');
      assert.ok(hashed && !hashed.includes('203.0.113.9'));
      assert.equal(hashed, hashViewer('203.0.113.9'), 'stable within a day');
      assert.notEqual(hashed, hashViewer('203.0.113.10'));

      await recordWatchEvent({ token, kind: 'play', ip: '203.0.113.9' });

      // An unsalted hash of an address is reversible by brute force over the whole
      // address space — a raw IP wearing a disguise. No salt means no pseudonym.
      delete process.env.TRACKING_SALT;
      delete process.env.SETTINGS_SECRET;
      assert.equal(hashViewer('203.0.113.9'), null);
      await recordWatchEvent({ token, kind: 'progress', pct: 50, ip: '203.0.113.9' });

      const rows = await pool.query<{ ip_hash: string | null }>(
        `SELECT ip_hash FROM video_events WHERE place_id = $1 ORDER BY id`, [placeId],
      );
      assert.ok(rows.rows[0]!.ip_hash);
      assert.equal(rows.rows[1]!.ip_hash, null);
      assert.ok(rows.rows.every((r) => !String(r.ip_hash).includes('203.0.113')));
    } finally {
      if (salt === undefined) delete process.env.TRACKING_SALT;
      else process.env.TRACKING_SALT = salt;
      if (settings === undefined) delete process.env.SETTINGS_SECRET;
      else process.env.SETTINGS_SECRET = settings;
    }
  });

  await t('the operator view of watch data is workspace-scoped', async () => {
    const ws = await makeWorkspace();
    const other = await makeWorkspace();
    const placeId = `place-scoped-${randomUUID().slice(0, 6)}`;
    await makeVideo(ws, placeId, `tok-${randomUUID()}`);

    await withWorkspace(ws, async () => assert.ok(await getWatchSummary(placeId)));
    // The token path crosses workspaces because a browser has none to offer. This one
    // must not.
    await withWorkspace(other, async () => assert.equal(await getWatchSummary(placeId), undefined));
  });

  console.log('\nlifecycle sweep');

  /** Put a business at a stage with the dates a rule reads, bypassing the transitions. */
  async function seedAt(
    ws: string, placeId: string, stage: string, fields: Record<string, unknown> = {},
  ): Promise<void> {
    await withWorkspace(ws, () => makeBusiness(placeId, { slug: ws }));
    const sets = Object.keys(fields).map((k, i) => `${k} = $${i + 4}`).join(', ');
    await pool.query(
      `UPDATE businesses SET stage = $3${sets ? ', ' + sets : ''}
        WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = $1) AND place_id = $2`,
      [ws, placeId, stage, ...Object.values(fields)],
    );
  }

  async function stageOf(ws: string, placeId: string): Promise<string> {
    const row = await pool.query<{ stage: string }>(
      `SELECT stage FROM businesses
        WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = $1) AND place_id = $2`,
      [ws, placeId],
    );
    return row.rows[0]!.stage;
  }

  await t('a lead that went quiet after outreach is marked no_response', async () => {
    const ws = await makeWorkspace();
    const quiet = `place-quiet-${randomUUID().slice(0, 6)}`;
    const recent = `place-recent-${randomUUID().slice(0, 6)}`;

    await seedAt(ws, quiet, 'outreached', { last_contacted_at: new Date(Date.now() - 30 * 86400000) });
    await seedAt(ws, recent, 'outreached', { last_contacted_at: new Date(Date.now() - 2 * 86400000) });

    const result = await withWorkspace(ws, () => runLifecycleSweep());
    assert.deepEqual(result.noResponse, [quiet]);
    assert.equal(await stageOf(ws, quiet), 'no_response');
    assert.equal(await stageOf(ws, recent), 'outreached', 'still inside the follow-up window');
  });

  await t('a stalled sequence is left visibly stuck, not buried', async () => {
    const ws = await makeWorkspace();
    const pendingTouch = `place-pending-${randomUUID().slice(0, 6)}`;
    const neverTouched = `place-untouched-${randomUUID().slice(0, 6)}`;

    await seedAt(ws, pendingTouch, 'outreached', { last_contacted_at: new Date(Date.now() - 30 * 86400000) });
    await pool.query(
      `INSERT INTO scheduled_touches (workspace_id, place_id, touch_number, due_at, status)
       VALUES ((SELECT id FROM workspaces WHERE slug = $1), $2, 2, now() + interval '1 day', 'pending')`,
      [ws, pendingTouch],
    );

    // At `outreached` with nothing ever sent: that is a bug in the outreach agent, and
    // marking it dead would hide the evidence.
    await seedAt(ws, neverTouched, 'outreached');

    const result = await withWorkspace(ws, () => runLifecycleSweep());
    assert.equal(result.noResponse.length, 0);
    assert.equal(await stageOf(ws, pendingTouch), 'outreached');
    assert.equal(await stageOf(ws, neverTouched), 'outreached');
  });

  await t('a dead lead past its cooling-off returns to qualified for a fresh audit', async () => {
    const ws = await makeWorkspace();
    const due = `place-due-${randomUUID().slice(0, 6)}`;
    const notYet = `place-notyet-${randomUUID().slice(0, 6)}`;

    await seedAt(ws, due, 'no_response', { reapproach_after: new Date(Date.now() - 86400000) });
    await seedAt(ws, notYet, 'rejected', { reapproach_after: new Date(Date.now() + 30 * 86400000) });

    const result = await withWorkspace(ws, () => runLifecycleSweep());
    assert.deepEqual(result.reapproached, [due]);
    // Re-entry is at `qualified`, never `audited`: the old audit is months stale.
    assert.equal(await stageOf(ws, due), 'qualified');
    assert.equal(await stageOf(ws, notYet), 'rejected');

    const cleared = await pool.query<{ reapproach_after: Date | null }>(
      `SELECT reapproach_after FROM businesses
        WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = $1) AND place_id = $2`,
      [ws, due],
    );
    assert.equal(cleared.rows[0]!.reapproach_after, null, 'the next dead end sets its own date');
  });

  await t('an opt-out is never re-approached, however long ago it was', async () => {
    const ws = await makeWorkspace();
    const optedOut = `place-optout-${randomUUID().slice(0, 6)}`;
    await seedAt(ws, optedOut, 'declined', { reapproach_after: new Date(Date.now() - 400 * 86400000) });
    await withWorkspace(ws, () =>
      addSuppression({ placeId: optedOut, reason: 'opt_out', note: 'asked not to be contacted' }),
    );

    const result = await withWorkspace(ws, () => runLifecycleSweep());
    // reapproach_after is a timer. An opt-out is a decision, and it does not expire
    // because a date arrived.
    assert.deepEqual(result.reapproached, []);
    assert.deepEqual(result.suppressedSkipped, [optedOut], 'reported, not silently dropped');
    assert.equal(await stageOf(ws, optedOut), 'declined');
  });

  await t('a client whose calls collapse is flagged, a quiet small one is not', async () => {
    const ws = await makeWorkspace();
    const collapsing = `place-collapse-${randomUUID().slice(0, 6)}`;
    const small = `place-small-${randomUUID().slice(0, 6)}`;
    await seedAt(ws, collapsing, 'client');
    await seedAt(ws, small, 'client');

    const calls = async (placeId: string, count: number, daysAgo: number) => {
      for (let i = 0; i < count; i++) {
        await pool.query(
          `INSERT INTO client_call_events (workspace_id, place_id, provider_call_id, started_at)
           VALUES ((SELECT id FROM workspaces WHERE slug = $1), $2, $3, now() - make_interval(days => $4))`,
          [ws, placeId, randomUUID(), daysAgo],
        );
      }
    };

    await calls(collapsing, 40, 45);   // baseline window
    await calls(collapsing, 5, 10);    // recent window
    await calls(small, 4, 45);         // a small shop having a quiet month
    await calls(small, 1, 10);

    const result = await withWorkspace(ws, () => runLifecycleSweep());
    assert.deepEqual(result.churnRisk, [collapsing]);
    assert.equal(await stageOf(ws, small), 'client', 'below the baseline floor — noise, not churn');
  });

  await t('what billing says is a churn signal a phone system cannot see', async () => {
    const ws = await makeWorkspace();
    const failed = `place-failed-${randomUUID().slice(0, 6)}`;
    const cancelled = `place-cancelled-${randomUUID().slice(0, 6)}`;
    const fine = `place-fine-${randomUUID().slice(0, 6)}`;

    await seedAt(ws, failed, 'client', { billing_status: 'failed' });
    await seedAt(ws, cancelled, 'client', { billing_status: 'cancelled' });
    await seedAt(ws, fine, 'client');

    const result = await withWorkspace(ws, () => runLifecycleSweep());
    assert.ok(result.churnRisk.includes(failed), 'a failed payment moves the card');
    assert.ok(result.churnRisk.includes(cancelled), 'a cancellation request moves the card');
    assert.equal(await stageOf(ws, fine), 'client', 'a current payer is not flagged');
    assert.equal(await stageOf(ws, failed), 'churn_risk');
    assert.equal(await stageOf(ws, cancelled), 'churn_risk');
  });

  await t('a client matching both churn rules is flagged once, and the sweep survives', async () => {
    const ws = await makeWorkspace();
    const both = `place-bothchurn-${randomUUID().slice(0, 6)}`;
    await seedAt(ws, both, 'client', { billing_status: 'failed' });
    // Every call inside the baseline window (60–30 days ago), none since: the
    // call-volume rule fires, and billing says failed, so the account rule fires too.
    await pool.query(
      `INSERT INTO client_call_events (workspace_id, place_id, provider_call_id, started_at)
       SELECT (SELECT id FROM workspaces WHERE slug = $1), $2, gen_random_uuid()::text,
              now() - interval '45 days'
         FROM generate_series(1, 24)`,
      [ws, both],
    );

    const result = await withWorkspace(ws, () => runLifecycleSweep());
    assert.equal(result.churnRisk.filter((p) => p === both).length, 1, 'flagged once, not twice');
    assert.equal(await stageOf(ws, both), 'churn_risk');
  });

  console.log('\nupsell');

  // The sweep drafts offer copy through the LLM path, so like the LLM tests above these
  // must be hermetic: ambient provider env would send the suite to a live endpoint.
  const hermeticLLM = () => {
    const prior = snapshotLLMEnv();
    for (const k of LLM_ENV_KEYS) delete process.env[k];
    return () => restoreLLMEnv(prior);
  };

  await t('a long-tenured receptionist-only client gets an offer, in the queue', async () => {
    const restore = hermeticLLM();
    try {
      const ws = await makeWorkspace();
      const ripe = `place-ripe-${randomUUID().slice(0, 6)}`;
      await seedAt(ws, ripe, 'client', {
        client_since: new Date(Date.now() - 200 * 86400000),
        plan: 'receptionist',
      });
      await pool.query(
        `INSERT INTO client_call_events (workspace_id, place_id, provider_call_id, started_at, after_hours, booked)
         SELECT (SELECT id FROM workspaces WHERE slug = $1), $2, gen_random_uuid()::text,
                now() - interval '5 days', (i % 3 = 0), (i % 4 = 0)
           FROM generate_series(1, 12) i`,
        [ws, ripe],
      );

      const result = await withWorkspace(ws, () => services.runUpsellSweep(ws));
      assert.equal(result.proposed.length, 1);
      assert.equal(result.proposed[0]!.rule, 'receptionist_tenure');
      assert.equal(result.proposed[0]!.calls, 12);
      assert.equal(await stageOf(ws, ripe), 'upsell_targeted');

      // It proposes; it never sends.
      const approval = await withWorkspace(ws, () => getApproval(result.proposed[0]!.approvalId));
      assert.equal(approval?.kind, 'upsell_offer');
      assert.equal(approval?.status, 'pending');

      // Running again must not stack a second offer on the same client.
      const again = await withWorkspace(ws, () => services.runUpsellSweep(ws));
      assert.equal(again.proposed.length, 0);
    } finally {
      restore();
    }
  });

  await t('a silent client gets a check-in, not a zero-usage pitch', async () => {
    const restore = hermeticLLM();
    try {
      const ws = await makeWorkspace();
      const silent = `place-nousage-${randomUUID().slice(0, 6)}`;
      await seedAt(ws, silent, 'client', {
        client_since: new Date(Date.now() - 200 * 86400000),
        plan: 'receptionist',
      });

      // "Your receptionist handled 0 calls, want to spend more?" is the one version of
      // this message that loses the client you already have. The gone-quiet rule reaches
      // out about the silence instead — and never mentions a number the client knows is 0.
      const result = await withWorkspace(ws, () => services.runUpsellSweep(ws));
      assert.equal(result.proposed.length, 1);
      assert.equal(result.proposed[0]!.rule, 'gone_quiet');
      const approval = await withWorkspace(ws, () => getApproval(result.proposed[0]!.approvalId));
      assert.equal(approval?.payload.offer, 'check_in');
      assert.ok(
        String(approval?.payload.talkingPoint).includes('quiet'),
        'the fact sentence is about the silence, not a zero',
      );
      assert.ok(!String(approval?.payload.talkingPoint).includes('handled 0 calls'));
    } finally {
      restore();
    }
  });

  await t('a renewal inside the window proposes a check-in before it', async () => {
    const restore = hermeticLLM();
    try {
      const ws = await makeWorkspace();
      const renewing = `place-renewing-${randomUUID().slice(0, 6)}`;
      // Young client with live calls: no tenure and no silence — the ONLY reason to
      // reach out is the renewal date itself.
      await seedAt(ws, renewing, 'client', {
        client_since: new Date(Date.now() - 10 * 86400000),
        plan: 'receptionist',
        renewal_at: new Date(Date.now() + 20 * 86400000),
      });
      await pool.query(
        `INSERT INTO client_call_events (workspace_id, place_id, provider_call_id, started_at)
         VALUES ((SELECT id FROM workspaces WHERE slug = $1), $2, gen_random_uuid()::text, now())`,
        [ws, renewing],
      );

      const result = await withWorkspace(ws, () => services.runUpsellSweep(ws));
      assert.equal(result.proposed.length, 1);
      assert.equal(result.proposed[0]!.rule, 'renewal_approaching');
      const approval = await withWorkspace(ws, () => getApproval(result.proposed[0]!.approvalId));
      assert.equal(approval?.payload.offer, 'renewal_check_in');
    } finally {
      restore();
    }
  });

  await t('offer copy degrades to the fact sentence with the reason, never blocks', async () => {
    const restore = hermeticLLM();
    try {
      const ws = await makeWorkspace();
      const out = await withWorkspace(ws, () =>
        draftOfferCopy({
          businessName: 'Test Co',
          offerKind: 'check_in',
          plan: 'receptionist',
          factSentence: 'It has been quiet.',
        }),
      );
      assert.equal(out.generator, 'template');
      assert.equal(out.text, '');
      assert.match(out.fallbackReason ?? '', /no provider/);
    } finally {
      restore();
    }
  });

  await t('model-drafted copy rides along when a provider answers', async () => {
    const restore = hermeticLLM();
    const priorFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Just checking in — it has been a while since we heard your phone ring.' } }],
        }),
      )) as typeof fetch;
    try {
      process.env.LLM_PROVIDER = 'ollama';
      process.env.OLLAMA_API_KEY = 'test-key';

      const ws = await makeWorkspace();
      const quiet = `place-copytest-${randomUUID().slice(0, 6)}`;
      await seedAt(ws, quiet, 'client', {
        client_since: new Date(Date.now() - 200 * 86400000),
        plan: 'receptionist',
      });

      const result = await withWorkspace(ws, () => services.runUpsellSweep(ws));
      assert.equal(result.proposed.length, 1);
      const approval = await withWorkspace(ws, () => getApproval(result.proposed[0]!.approvalId));
      assert.equal(approval?.payload.copyGenerator, 'ollama');
      assert.match(String(approval?.payload.draftedCopy), /checking in/);
      // The fact sentence stays ours — computed, not generated.
      assert.ok(String(approval?.payload.talkingPoint).includes('quiet'));
    } finally {
      globalThis.fetch = priorFetch;
      restore();
    }
  });

  await t('offer outcomes are the client\u2019s answer, not our approval', async () => {
    const restore = hermeticLLM();
    try {
      const ws = await makeWorkspace();
      const taker = `place-taker-${randomUUID().slice(0, 6)}`;
      const decliner = `place-decliner-${randomUUID().slice(0, 6)}`;
      for (const placeId of [taker, decliner]) {
        await seedAt(ws, placeId, 'client', {
          client_since: new Date(Date.now() - 200 * 86400000),
          plan: 'receptionist',
        });
        await pool.query(
          `INSERT INTO client_call_events (workspace_id, place_id, provider_call_id, started_at)
           VALUES ((SELECT id FROM workspaces WHERE slug = $1), $2, gen_random_uuid()::text, now())`,
          [ws, placeId],
        );
      }

      const sweep = await withWorkspace(ws, () => services.runUpsellSweep(ws));
      assert.equal(sweep.proposed.length, 2);
      const byPlace = new Map(sweep.proposed.map((p) => [p.placeId, p.approvalId]));

      // An offer only has a client answer once the operator chose to make it.
      await assert.rejects(
        () => withWorkspace(ws, () => services.recordOfferOutcome(ws, byPlace.get(taker)!, 'accepted')),
        /did not approve/,
      );

      await withWorkspace(ws, () => services.approveItem(ws, byPlace.get(taker)!, { by: 'test' }));
      await withWorkspace(ws, () => services.approveItem(ws, byPlace.get(decliner)!, { by: 'test' }));

      const accepted = await withWorkspace(ws, () =>
        services.recordOfferOutcome(ws, byPlace.get(taker)!, 'accepted'),
      );
      assert.equal(accepted.transition?.to, 'expanded');
      assert.equal(await stageOf(ws, taker), 'expanded');

      const declined = await withWorkspace(ws, () =>
        services.recordOfferOutcome(ws, byPlace.get(decliner)!, 'declined'),
      );
      assert.equal(declined.transition?.to, 'client');
      assert.equal(await stageOf(ws, decliner), 'client');

      // One answer, ever — the client is not polled until the answer changes.
      await assert.rejects(
        () => withWorkspace(ws, () => services.recordOfferOutcome(ws, byPlace.get(taker)!, 'declined')),
        /already recorded/,
      );
    } finally {
      restore();
    }
  });

  await t('the account record records what billing says', async () => {
    const ws = await makeWorkspace();
    const client = `place-account-${randomUUID().slice(0, 6)}`;
    await seedAt(ws, client, 'client');

    await withWorkspace(ws, () =>
      services.setClientAccount(ws, client, {
        plan: 'receptionist',
        mrr: 199,
        renewalAt: '2027-09-09',
        billingStatus: 'failed',
      }),
    );

    const read = await withWorkspace(ws, () => services.setClientAccount(ws, client, {}));
    assert.equal(read.plan, 'receptionist');
    assert.equal(read.mrr, 199);
    assert.equal(read.renewalAt, '2027-09-09');
    assert.equal(read.billingStatus, 'failed');

    await assert.rejects(
      () => withWorkspace(ws, () => services.setClientAccount(ws, client, { billingStatus: 'paused' as never })),
      /Unknown billing status/,
    );
    await assert.rejects(
      () => withWorkspace(ws, () => services.setClientAccount(ws, client, { renewalAt: 'next Tuesday' })),
      /ISO date/,
    );
  });

  await t('an explicit null clears a field; omitted fields survive', async () => {
    const ws = await makeWorkspace();
    const place = `place-clear-${randomUUID().slice(0, 6)}`;
    await seedAt(ws, place, 'client');

    await withWorkspace(ws, () =>
      services.setClientAccount(ws, place, {
        plan: 'receptionist',
        mrr: 199,
        renewalAt: '2027-09-09',
      }),
    );

    // plan and renewal date are cleared on purpose; mrr is omitted and must survive.
    const cleared = await withWorkspace(ws, () =>
      services.setClientAccount(ws, place, { plan: null, renewalAt: null }),
    );
    assert.equal(cleared.plan, null, 'explicit null clears the plan');
    assert.equal(cleared.renewalAt, null, 'explicit null clears the renewal date');
    assert.equal(cleared.mrr, 199, 'an omitted field keeps its value');
  });

  await t('outcomes are recorded on upsell offers, not on other approvals', async () => {
    const ws = await makeWorkspace();
    const place = `place-notoffer-${randomUUID().slice(0, 6)}`;
    await seedAt(ws, place, 'client');
    const id = await withWorkspace(ws, () =>
      createApproval({ kind: 'outreach_message', placeId: place, payload: {} }),
    );
    await withWorkspace(ws, () => services.approveItem(ws, id, { by: 'test' }));
    await assert.rejects(
      () => withWorkspace(ws, () => services.recordOfferOutcome(ws, id, 'accepted')),
      /upsell offers/,
    );
  });

  await t('average time in stage reads from the transitions', async () => {
    const ws = await makeWorkspace();
    const mover = `place-stages-${randomUUID().slice(0, 6)}`;
    const wid = `(SELECT id FROM workspaces WHERE slug = '${ws}')`;
    // The transitions table has an FK on (workspace_id, place_id) — the business must
    // exist before it can move.
    await makeBusiness(mover, { slug: ws, stage: 'audited' });
    // Entered qualified 30d ago, left for audited 20d ago: 10 days in qualified.
    await pool.query(
      `INSERT INTO stage_transitions (workspace_id, place_id, from_stage, to_stage, actor, created_at)
       VALUES (${wid}, '${mover}', 'discovered', 'qualified', 'test', now() - interval '30 days'),
              (${wid}, '${mover}', 'qualified', 'audited', 'test', now() - interval '20 days')`,
    );

    const averages = await services.getStageAverages(ws);
    const qualified = averages.find((a) => a.stage === 'qualified');
    assert.ok(qualified, 'qualified appears');
    assert.equal(qualified!.moves, 1);
    assert.ok(Math.abs(qualified!.avgDays - 10) < 0.5, `about 10 days in qualified, got ${qualified!.avgDays}`);
  });

  console.log('\nvapi');

  await t('only an end-of-call report becomes a call event', async () => {
    const report = parseVapiWebhook({
      message: {
        type: 'end-of-call-report',
        call: { id: 'call-1' },
        startedAt: '2026-08-20T02:30:00Z',
        durationSeconds: 91,
        analysis: { structuredData: { booked: true } },
      },
    });
    assert.equal(report?.providerCallId, 'call-1');
    assert.equal(report?.durationS, 91);
    assert.equal(report?.booked, true);

    // Interim events would land as zero-second calls and halve every average.
    assert.equal(parseVapiWebhook({ message: { type: 'status-update', call: { id: 'x' } } }), undefined);
    assert.equal(parseVapiWebhook({ message: { type: 'end-of-call-report' } }), undefined);
    assert.equal(parseVapiWebhook('nonsense'), undefined);

    // Booked is read from structured data only — never grepped out of a summary, where
    // "asked to be booked in but hung up" would become revenue on a dashboard.
    const hungUp = parseVapiWebhook({
      message: { type: 'end-of-call-report', call: { id: 'call-2' },
                 summary: 'caller asked to be booked in but hung up' },
    });
    assert.equal(hungUp?.booked, false);
  });

  await t('after-hours is judged in the market local time', async () => {
    // 02:30 UTC on a Thursday = 20:30 Wednesday in Denver, 22:30 Wednesday in the-second-market.
    const evening = new Date('2026-08-20T02:30:00Z');
    assert.equal(isAfterHours(evening, 'America/Denver'), true);
    assert.equal(isAfterHours(evening, 'America/New_York'), true);

    // 16:00 UTC Thursday = 10:00 Denver, 12:00 New York — open in both.
    const midday = new Date('2026-08-20T16:00:00Z');
    assert.equal(isAfterHours(midday, 'America/Denver'), false);
    assert.equal(isAfterHours(midday, 'America/New_York'), false);

    // A Saturday is after-hours whatever the clock says.
    assert.equal(isAfterHours(new Date('2026-08-22T16:00:00Z'), 'America/Denver'), true);
  });

  await t('a retried webhook does not double a client call count', async () => {
    const ws = await makeWorkspace();
    const client = `place-vapi-${randomUUID().slice(0, 6)}`;
    await seedAt(ws, client, 'client');

    const event = {
      providerCallId: `vapi-${randomUUID()}`,
      placeId: client,
      startedAt: new Date('2026-08-20T02:30:00Z'),
      durationS: 60,
      booked: false,
      raw: {},
    };

    await withWorkspace(ws, () => recordCallEvent(event));
    // Vapi retries any non-2xx indefinitely; a redelivery must be a no-op.
    await withWorkspace(ws, () => recordCallEvent(event));

    const rows = await pool.query(`SELECT id FROM client_call_events WHERE place_id = $1`, [client]);
    assert.equal(rows.rowCount, 1);

    // A call for a business that is not ours is a misconfiguration or a spoof, not data.
    const orphan = await withWorkspace(ws, () =>
      recordCallEvent({ ...event, providerCallId: randomUUID(), placeId: 'place-not-ours' }),
    );
    assert.equal(orphan, undefined);
  });

  console.log('\npublished hours');

  await t('opening hours are parsed from the display text Google actually returns', async () => {
    const nineToFive = summariseHours([
      'Monday: 8:00 AM – 5:00 PM', 'Tuesday: 8:00 AM – 5:00 PM', 'Wednesday: 8:00 AM – 5:00 PM',
      'Thursday: 8:00 AM – 5:00 PM', 'Friday: 8:00 AM – 5:00 PM',
      'Saturday: Closed', 'Sunday: Closed',
    ]);
    assert.equal(nineToFive.published, true);
    assert.equal(nineToFive.open24x7, false);
    assert.equal(nineToFive.eveningCover, false);
    assert.equal(nineToFive.weekendCover, false);
    assert.deepEqual(nineToFive.closedDays, ['Saturday', 'Sunday']);

    const alwaysOpen = summariseHours(
      ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
        .map((d) => `${d}: Open 24 hours`),
    );
    assert.equal(alwaysOpen.open24x7, true);
    assert.equal(alwaysOpen.eveningCover, true);

    // A meridiem stated once applies to both ends: "1:00 – 5:00 PM" is the afternoon.
    const split = summariseHours(['Monday: 9:00 AM – 12:00 PM, 1:00 – 5:00 PM']);
    assert.equal(split.days[0]!.blocks.length, 2);
    assert.deepEqual(split.days[0]!.blocks[1], { open: 13 * 60, close: 17 * 60 });

    const evening = summariseHours(['Thursday: 10:00 AM – 9:00 PM', 'Saturday: 9:00 AM – 2:00 PM']);
    assert.equal(evening.eveningCover, true);
    assert.equal(evening.weekendCover, true);

    // Nothing published, and nothing parseable, both say nothing rather than guess.
    assert.equal(summariseHours([]).published, false);
    assert.equal(summariseHours(['Monday: by appointment']).published, false);
  });

  await t('a 24-hour business is never told it has an after-hours gap', async () => {
    const alwaysOpen = summariseHours(
      ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
        .map((d) => `${d}: Open 24 hours`),
    );
    const blocked = afterHoursClaimBlocked(alwaysOpen);
    assert.match(blocked ?? '', /Open 24 hours/);

    // Six parsed days and one missing is not proof of round-the-clock cover.
    const partial = summariseHours(
      ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
        .map((d) => `${d}: Open 24 hours`),
    );
    assert.equal(partial.open24x7, false);

    // No published hours means no contradiction, so the claim stands.
    assert.equal(afterHoursClaimBlocked(UNKNOWN_HOURS), null);
    assert.equal(afterHoursClaimBlocked(summariseHours(['Monday: 8:00 AM – 5:00 PM'])), null);
  });

  await t('the audit drops the after-hours angle when the listing contradicts it', async () => {
    const ws = await makeWorkspace();
    await verifyForTest(ws);

    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });

    // Rampart Range Air's reviews produce an after-hours finding. Give it the published
    // hours of a business that advertises 24/7 emergency cover and the angle must go.
    await pool.query(
      `UPDATE businesses
          SET score_breakdown = jsonb_set(score_breakdown, '{_hours}', $3::jsonb)
        WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = $1) AND place_id = $2`,
      [ws, 'fixture:hvac-008', JSON.stringify(summariseHours(
        ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
          .map((d) => `${d}: Open 24 hours`),
      ))],
    );

    const result = await services.buildAudit(ws, 'fixture:hvac-008');
    assert.equal(result.status, 'ready');
    // The complaints are real, so the audit still happens — only the framing changes.
    assert.notEqual(result.findingType, 'after_hours_gap');
    assert.ok(
      result.warnings.some((w) => /Refused the after-hours angle/.test(w)),
      'the override is visible in the queue, not silent',
    );

    const audit = await withWorkspace(ws, () =>
      queryOne<{ gap_text: string; evidence: any }>(
        `SELECT gap_text, evidence FROM audits WHERE place_id = $1 ORDER BY created_at DESC LIMIT 1`,
        ['fixture:hvac-008'],
      ),
    );
    // The sentence a prospect hears must not contradict their own Google listing.
    assert.doesNotMatch(audit?.gap_text ?? '', /after-hours|outside business hours/i);
    assert.equal(audit?.evidence.after_hours, false);
  });

  await t('a business that already books online is not pitched online booking', async () => {
    const withBooking = `<html><head><script src="https://assets.calendly.com/x.js"></script></head></html>`;
    const withoutBooking = `<html><head><title>plain</title></head></html>`;

    // Detection is by vendor name so the audit can say which, rather than assert a gap.
    const { detectBookingForTest } = await import('../src/lib/website-check.js');
    assert.deepEqual(detectBookingForTest(withBooking), ['calendly']);
    assert.deepEqual(detectBookingForTest(withoutBooking), []);
    assert.deepEqual(
      detectBookingForTest('<a href="/book-online">Book</a>'),
      ['generic_book_link'],
    );
    assert.ok(detectBookingForTest('<script src="//www.vagaro.com/w.js">').includes('vagaro'));
  });

  await t('a borderline lead is put in front of a human, once', async () => {
    const ws = await makeWorkspace();

    // Squeeze the band so the fixture set lands inside it.
    await withWorkspace(ws, async () =>
      upsertVerticalOverride(await workspaceIdOf(ws), {
        slug: 'hvac',
        qualifyThreshold: 99,
        rejectFloor: 1,
      }),
    );

    const run = await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    assert.ok(run.borderline.length > 0, 'the whole batch is borderline at this threshold');

    const queued = await services.listApprovals(ws, 'borderline_lead');
    assert.equal(queued.length, run.borderline.length);
    assert.match(String(queued[0]!.payload.question), /Worth auditing, or not\?/);

    // A weekly re-run must not stack a second copy on the same business.
    await services.runDiscovery(ws, { vertical: 'hvac', maxResults: loadFixtures('hvac').length });
    const after = await services.listApprovals(ws, 'borderline_lead');
    assert.equal(after.length, queued.length);
  });

  console.log('\nmcp surface');

  await t('the MCP server exposes no way to approve, reject, or send', async () => {
    // A static read of the source, not an import: core must not depend on the MCP
    // package, and the invariant is about what that file may *contain*, not only what it
    // exports. A send path hidden behind an innocuous tool name would pass an
    // exported-names check and fail this one.
    //
    // Comments are stripped first — the file explains at length which capabilities it
    // deliberately lacks, and naming them in prose is the documentation, not a breach.
    const toolsSource = stripComments(
      readFileSync(fileURLToPath(new URL('../../mcp/src/tools.ts', import.meta.url)), 'utf8'),
    );

    // The services functions that decide something reaches a real business, or that
    // read a secret. An agent that can call any of these has no review gate.
    const forbidden = [
      'approveItem', 'rejectItem', 'requireApproved', 'createApproval',
      'sendEmail', 'send_email', 'getSetting', 'setSetting', 'addSuppression',
      'transitionStage', 'ingestCallEvent',
    ];

    for (const name of forbidden) {
      assert.ok(
        !toolsSource.includes(name),
        `packages/mcp/src/tools.ts references ${name} — approval and sending are human ` +
          `actions taken in the dashboard, and no MCP tool may reach them`,
      );
    }

    // And the tool names themselves.
    for (const name of ['approve', 'reject', 'send_', 'delete_']) {
      assert.doesNotMatch(
        toolsSource,
        new RegExp(`name:\\s*'[^']*${name}`),
        `a tool named like "${name}" exists in the MCP surface`,
      );
    }
  });

  await t('every MCP tool is a real services call', async () => {
    const toolsSource = readFileSync(
      fileURLToPath(new URL('../../mcp/src/tools.ts', import.meta.url)),
      'utf8',
    );
    const services = await import('../src/services/index.js');

    // Whatever tools.ts imports from the services layer must actually exist there —
    // a typo becomes a tool that throws only when Hermes happens to call it.
    const importBlock = /from '@growth-engine\/core\/services';/.test(toolsSource)
      ? toolsSource.slice(toolsSource.indexOf('import {'), toolsSource.indexOf("from '@growth-engine/core/services'"))
      : '';
    const imported = importBlock
      .replace(/import\s*\{/, '')
      .split(',')
      .map((n) => n.trim())
      .filter((n) => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(n));

    assert.ok(imported.length > 0, 'the MCP tools import from the services layer');
    for (const name of imported) {
      assert.ok(
        name in services,
        `tools.ts imports ${name} from the services layer, which does not export it`,
      );
    }
  });

  console.log('\nworkspaces');

  const otherSlug = await makeWorkspace();
  const shared = `place-shared-${randomUUID().slice(0, 6)}`;

  await t('two workspaces hold the same place_id', async () => {
    await withWorkspace(slug, () => makeBusiness(shared, { slug, name: 'A' }));
    await withWorkspace(otherSlug, () => makeBusiness(shared, { slug: otherSlug, name: 'B' }));

    const rows = await query(`SELECT name FROM businesses WHERE place_id = $1`, [shared]);
    assert.equal(rows.length, 2);
  });

  await t('a query outside withWorkspace() is refused', async () => {
    const err = await rejects(() => assertNotSuppressed('anything'));
    assert.match(err.message, /No workspace in scope/);
  });
}

main()
  .catch((err) => {
    failures++;
    console.error(err);
  })
  .finally(async () => {
    await pool.query(`DELETE FROM workspaces WHERE slug LIKE $1`, [`${SLUG_PREFIX}%`]);
    await closePool();
    console.log(failures === 0 ? '\nall guardrails hold' : `\n${failures} failure(s)`);
    process.exit(failures === 0 ? 0 : 1);
  });
