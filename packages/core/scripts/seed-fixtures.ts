/**
 * Load fixture businesses straight into `businesses`, bypassing the Places API.
 *
 *   npm run seed              # every vertical in the fixture file
 *   npm run seed -- hvac      # one vertical
 *
 * Leaves discovery_score null on purpose: scoring belongs to the discovery agent
 * (WP-4), and a seeded score would hide the fact that the scorer hasn't run.
 *
 * Idempotent — rerunning refreshes the Places-derived fields and leaves stage, score,
 * and everything a human or an agent has since written alone.
 */
import { closePool, query, withDefaultWorkspace, currentWorkspaceId } from '../src/db.js';
import { loadFixtureFile, loadFixtures, fixturePath } from '../src/fixtures.js';
import { placeToBusinessFields, type PlaceResult } from '../src/integrations/places.js';
import { logInitialStage } from '../src/lifecycle.js';

async function seedVertical(vertical: string): Promise<number> {
  const workspaceId = currentWorkspaceId();
  const places = loadFixtures(vertical);
  let inserted = 0;

  for (const place of places) {
    if (await upsert(workspaceId, vertical, place)) {
      await logInitialStage(place.id, 'seed');
      inserted++;
    }
  }

  console.log(`${vertical}: ${places.length} fixture(s), ${inserted} new`);
  return places.length;
}

async function upsert(workspaceId: string, vertical: string, place: PlaceResult): Promise<boolean> {
  const b = placeToBusinessFields(place);

  const rows = await query<{ inserted: boolean }>(
    `INSERT INTO businesses
       (workspace_id, place_id, name, vertical, city, phone, website, address,
        rating, review_count, last_review_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (workspace_id, place_id) DO UPDATE SET
       name           = EXCLUDED.name,
       city           = EXCLUDED.city,
       phone          = EXCLUDED.phone,
       website        = EXCLUDED.website,
       address        = EXCLUDED.address,
       rating         = EXCLUDED.rating,
       review_count   = EXCLUDED.review_count,
       last_review_at = EXCLUDED.last_review_at,
       updated_at     = now()
     RETURNING (xmax = 0) AS inserted`,
    [
      workspaceId, b.placeId, b.name, vertical, b.city, b.phone, b.website, b.address,
      b.rating, b.reviewCount, b.lastReviewAt,
    ],
  );
  return rows[0]?.inserted === true;
}

async function main(): Promise<void> {
  const requested = process.argv.slice(2).filter((a) => !a.startsWith('-'));

  await withDefaultWorkspace(async () => {
    const verticals = requested.length
      ? requested
      : Object.keys(loadFixtureFile()).filter((k) => !k.startsWith('_'));

    console.log(`seeding from ${fixturePath()}`);
    let total = 0;
    for (const vertical of verticals) total += await seedVertical(vertical);
    console.log(`${total} fixture business(es) in the database`);
  });
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(closePool);
