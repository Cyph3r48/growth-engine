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

import { config, isLocalDatabase } from '../src/config.js';
import { pool, query, queryOne, withWorkspace, closePool } from '../src/db.js';
import { tracked, assertBudget, BudgetExceededError } from '../src/activities.js';
import {
  assertNotSuppressed, filterSuppressedPlaceIds, addSuppression, SuppressedError,
} from '../src/suppression.js';
import { transitionStage, logInitialStage, InvalidTransitionError } from '../src/lifecycle.js';
import {
  createApproval, approveItem, rejectItem, requireApproved, NotApprovedError,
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

    await t('both seeded verticals ship unverified', async () => {
      const rows = await query<{ slug: string; benchmarks_verified: boolean }>(
        `SELECT slug, benchmarks_verified FROM verticals WHERE workspace_id IS NULL ORDER BY slug`,
      );
      assert.deepEqual(rows.map((r) => r.slug), ['hvac', 'medspa']);
      assert.ok(rows.every((r) => !r.benchmarks_verified), 'no revenue claims until researched');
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
      website: { present: true, reachable: true, hasChat: false, mobileFriendly: true },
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
        website: { present: false, reachable: false, hasChat: false, mobileFriendly: false },
      },
      WEIGHTS,
    );
    assert.equal(result.score, 0);
    assert.match(result.veto ?? '', /too low/);
  });

  await t('website gap ranks no-site above no-chat above has-chat', async () => {
    const site = (over: Partial<WebsiteSignalShape>) =>
      websiteGapScore({ present: true, reachable: true, hasChat: false, mobileFriendly: true, ...over }).score;

    assert.equal(websiteGapScore({ present: false, reachable: false, hasChat: false, mobileFriendly: false }).score, 100);
    assert.ok(site({ reachable: false }) > site({}), 'a dead site is still a gap');
    assert.ok(site({ mobileFriendly: false }) > site({}));
    assert.ok(site({ hasChat: true }) < site({}), 'already solved is the weakest lead');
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
        website: { present: false, reachable: false, hasChat: false, mobileFriendly: false },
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
    const result = await services.runDiscovery(ws, { vertical: 'hvac' });

    assert.equal(result.found, 10);
    assert.equal(result.costUsd, 0, 'fixture mode spends nothing');
    assert.equal(result.detailsCalls, 10);

    const byName = new Map(result.leads.map((l) => [l.name, l]));
    assert.equal(byName.get('Bluebird Mechanical')?.score, 0, 'the service-problem lead is vetoed');
    assert.ok(result.rejected.length >= 2, 'stale and vetoed leads are rejected, not qualified');
    assert.ok(result.qualified.length > 0 && result.qualified.length < 10);

    const scores = result.leads.map((l) => l.score);
    assert.deepEqual(scores, [...scores].sort((a, b) => b - a), 'returned ranked');
  });

  await t('a second run spends nothing on businesses it already scored', async () => {
    const ws = await makeWorkspace();
    const first = await services.runDiscovery(ws, { vertical: 'hvac' });
    assert.ok(first.detailsCalls > 0);

    const second = await services.runDiscovery(ws, { vertical: 'hvac' });
    assert.equal(second.detailsCalls, 0, 'dedupe happens before the expensive call');
    assert.equal(second.skippedExisting, 10);
  });

  await t('a suppressed business never reaches a Details call', async () => {
    const ws = await makeWorkspace();
    await withWorkspace(ws, () =>
      addSuppression({ placeId: 'fixture:hvac-002', reason: 'existing_client' }),
    );

    const result = await services.runDiscovery(ws, { vertical: 'hvac' });
    assert.equal(result.skippedSuppressed, 1);
    assert.equal(result.detailsCalls, 9);
    assert.ok(!result.leads.some((l) => l.placeId === 'fixture:hvac-002'));
  });

  await t('every run writes one activities row with its cost', async () => {
    const ws = await makeWorkspace();
    await services.runDiscovery(ws, { vertical: 'hvac' });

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
    const audit = await rejects(() => services.buildAudit(slug, 'x'), services.NotImplementedError);
    assert.match(audit.message, /WP-5/);

    const outreach = await rejects(
      () => services.queueOutreach(slug, 'x'),
      services.NotImplementedError,
    );
    assert.match(outreach.message, /WP-9/);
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
