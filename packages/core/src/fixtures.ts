/**
 * Fixture data in Google Places API (New) response shape.
 *
 * One file backs two things: the seeder (`npm run seed`) and FIXTURE_MODE in the Places
 * integration (WP-4). Keeping them on the same shape means a discovery run against
 * fixtures exercises the same parsing code as a real one — a fixture that needs its own
 * code path stops testing anything.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PlaceResult } from './integrations/places.js';

/** Anything with this prefix is test data and must never reach a real business. */
export const FIXTURE_PLACE_ID_PREFIX = 'fixture:';

export function isFixturePlaceId(placeId: string): boolean {
  return placeId.startsWith(FIXTURE_PLACE_ID_PREFIX);
}

interface FixtureFile {
  [vertical: string]: { searchText?: string; places: PlaceResult[] } | unknown;
}

const DATA_DIR = fileURLToPath(new URL('../../../data/', import.meta.url));

let cached: FixtureFile | undefined;

/**
 * The real lead list goes in data/fixtures.json (gitignored) and wins. The committed
 * example is the fallback so a fresh clone works without it.
 */
export function fixturePath(): string {
  const real = join(DATA_DIR, 'fixtures.json');
  return existsSync(real) ? real : join(DATA_DIR, 'fixtures.example.json');
}

export function loadFixtureFile(): FixtureFile {
  cached ??= JSON.parse(readFileSync(fixturePath(), 'utf8')) as FixtureFile;
  return cached;
}

export function loadFixtures(vertical: string): PlaceResult[] {
  const entry = loadFixtureFile()[vertical];
  if (!entry || typeof entry !== 'object' || !Array.isArray((entry as any).places)) {
    throw new Error(
      `No fixture data for vertical "${vertical}" in ${fixturePath()}. ` +
        `Available: ${Object.keys(loadFixtureFile()).filter((k) => !k.startsWith('_')).join(', ')}`,
    );
  }
  return (entry as { places: PlaceResult[] }).places;
}
