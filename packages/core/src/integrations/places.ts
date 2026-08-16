/**
 * Google Places API (New) — the client, the response shape, and the mapping into a
 * `businesses` row.
 *
 * Cost discipline: Places bills at the highest tier among the fields you request, and
 * review text sits in the top tier. So the two calls have deliberately different masks —
 * search asks for the cheap fields only, and Details (with reviews) is spent afterwards,
 * on survivors of dedupe and suppression. Never merge the two masks for convenience.
 *
 * Under FIXTURE_MODE both calls read data/fixtures*.json instead, spending nothing.
 */

import { config } from '../config.js';
import { loadFixtures, loadFixtureFile } from '../fixtures.js';
import { getSetting } from '../settings.js';

const API = 'https://places.googleapis.com/v1';

/**
 * Cheap tier: what the scorer needs to rank and filter. No reviews, no hours.
 */
const SEARCH_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.rating',
  'places.userRatingCount',
  'places.websiteUri',
].join(',');

/**
 * Top tier — `reviews` is what makes it expensive. Only ever spent on a business that
 * has already survived dedupe and the suppression check.
 */
const DETAILS_MASK = [
  'id',
  'displayName',
  'formattedAddress',
  'nationalPhoneNumber',
  'websiteUri',
  'rating',
  'userRatingCount',
  'regularOpeningHours',
  'reviews',
].join(',');

/**
 * Per-call cost, used by tracked() and the budget guard.
 *
 * UNVERIFIED DEFAULTS. Places pricing has restructured and includes a monthly free
 * allowance; these are placeholders so the budget machinery has something to add up.
 * Read the real per-SKU rates off the billing console and set them in .env before
 * relying on assertBudget() to stop anything.
 */
export const SEARCH_COST_USD = Number(process.env.PLACES_COST_SEARCH_USD ?? 0.035);
export const DETAILS_COST_USD = Number(process.env.PLACES_COST_DETAILS_USD ?? 0.045);
export const COSTS_ARE_ESTIMATES =
  process.env.PLACES_COST_SEARCH_USD === undefined ||
  process.env.PLACES_COST_DETAILS_USD === undefined;

/** Exactly the fields the scorer and audit consume. This is the field mask. */
export interface PlaceResult {
  id: string;
  displayName?: { text: string; languageCode?: string };
  formattedAddress?: string;
  nationalPhoneNumber?: string;
  websiteUri?: string;
  rating?: number;
  userRatingCount?: number;
  regularOpeningHours?: { openNow?: boolean; weekdayDescriptions?: string[] };
  reviews?: Array<{
    rating?: number;
    publishTime?: string;
    text?: { text: string; languageCode?: string };
  }>;

  /**
   * Fixture-only. Real Places responses never carry it, so the branch that reads it is
   * naturally dead in production. It exists so a FIXTURE_MODE run makes no network
   * calls at all — fixture URLs don't resolve, and scoring every one of them as
   * "website unreachable" made the first run's rankings meaningless.
   */
  _websiteCheck?: { reachable: boolean; hasChat: boolean; mobileFriendly: boolean; stale?: boolean };
}

export interface SearchInput {
  /** The vertical slug — also the fixture key under FIXTURE_MODE. */
  vertical: string;
  textQuery: string;
  /** Bias, not a hard filter: Places ranks by relevance within the area. */
  latitude?: number;
  longitude?: number;
  radiusMeters?: number;
  maxResults?: number;
}

async function apiKey(): Promise<string> {
  // env first, then the settings table — see src/settings.ts.
  const key = await getSetting('GOOGLE_PLACES_API_KEY');
  if (!key) {
    throw new Error(
      'No Google Places API key. Add one in Settings, put GOOGLE_PLACES_API_KEY in .env, ' +
        'or run with FIXTURE_MODE=1 to work against data/fixtures*.json without spending.',
    );
  }
  return key;
}

/**
 * Text Search. Cheap mask only — the results here get filtered before anyone spends a
 * Details call on them.
 */
export async function searchPlaces(input: SearchInput): Promise<PlaceResult[]> {
  if (config.fixtureMode) {
    return loadFixtures(input.vertical).slice(0, input.maxResults ?? 60);
  }

  const body: Record<string, unknown> = {
    textQuery: input.textQuery,
    maxResultCount: Math.min(input.maxResults ?? 20, 20),
  };
  if (input.latitude !== undefined && input.longitude !== undefined) {
    body.locationBias = {
      circle: {
        center: { latitude: input.latitude, longitude: input.longitude },
        radius: input.radiusMeters ?? 15_000,
      },
    };
  }

  const response = await fetch(`${API}/places:searchText`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'X-Goog-Api-Key': await apiKey(),
      'X-Goog-FieldMask': SEARCH_MASK,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) throw new Error(`Places search failed: ${response.status} ${await response.text()}`);
  const json = (await response.json()) as { places?: PlaceResult[] };
  return json.places ?? [];
}

/** The expensive call. Everything above has to have filtered before you get here. */
export async function getPlaceDetails(placeId: string): Promise<PlaceResult> {
  if (config.fixtureMode) {
    const file = loadFixtureFile();
    for (const key of Object.keys(file).filter((k) => !k.startsWith('_'))) {
      const match = loadFixtures(key).find((p) => p.id === placeId);
      if (match) return match;
    }
    throw new Error(`No fixture for place ${placeId}`);
  }

  const response = await fetch(`${API}/places/${encodeURIComponent(placeId)}`, {
    headers: { 'X-Goog-Api-Key': await apiKey(), 'X-Goog-FieldMask': DETAILS_MASK },
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) throw new Error(`Places details failed: ${response.status} ${await response.text()}`);
  return (await response.json()) as PlaceResult;
}

export class DetailsLimitReached extends Error {
  constructor(readonly limit: number) {
    super(`Details call limit of ${limit} reached for this run`);
    this.name = 'DetailsLimitReached';
  }
}

/**
 * Hard ceiling on Details calls in a single run. A loop that fetches one per candidate
 * is how a discovery run quietly turns into a bill — this makes the cap explicit and
 * makes exceeding it a stop, not a slow drain.
 */
export function makeDetailsLimiter(limit: number): {
  spend: <T>(fn: () => Promise<T>) => Promise<T>;
  used: () => number;
  remaining: () => number;
} {
  let used = 0;
  return {
    async spend(fn) {
      if (used >= limit) throw new DetailsLimitReached(limit);
      used++;
      return fn();
    },
    used: () => used,
    remaining: () => Math.max(0, limit - used),
  };
}

export interface BusinessFields {
  placeId: string;
  name: string;
  city: string | null;
  phone: string | null;
  website: string | null;
  address: string | null;
  rating: number | null;
  reviewCount: number | null;
  lastReviewAt: Date | null;
}

export function placeToBusinessFields(place: PlaceResult): BusinessFields {
  return {
    placeId: place.id,
    name: place.displayName?.text ?? place.id,
    city: cityFromAddress(place.formattedAddress),
    phone: place.nationalPhoneNumber ?? null,
    website: place.websiteUri ?? null,
    address: place.formattedAddress ?? null,
    rating: place.rating ?? null,
    reviewCount: place.userRatingCount ?? null,
    lastReviewAt: latestReviewAt(place),
  };
}

/**
 * "1420 N Academy Blvd, the-target-market, CO 80909" → "the-target-market".
 *
 * The city is second from the end: the last part is "STATE ZIP", and a suite or unit
 * line sits earlier in the string, never later.
 */
export function cityFromAddress(address?: string | null): string | null {
  const parts = address?.split(',').map((p) => p.trim());
  return parts && parts.length >= 3 ? (parts[parts.length - 2] || null) : null;
}

/**
 * Places returns at most the 5 most recent reviews, so this is the newest of a sample —
 * good enough for recency scoring, not a claim about their complete history.
 */
export function latestReviewAt(place: PlaceResult): Date | null {
  const times = (place.reviews ?? [])
    .map((r) => (r.publishTime ? new Date(r.publishTime) : null))
    .filter((d): d is Date => d !== null && !Number.isNaN(d.getTime()))
    .map((d) => d.getTime());
  return times.length ? new Date(Math.max(...times)) : null;
}
