/**
 * Google Places API (New) — response shape and the mapping into a `businesses` row.
 *
 * Only the fetching half is missing (WP-4). The mapping lives here already because the
 * seeder needs it too, and both paths must produce identical rows — a fixture that
 * lands differently from a real result stops being a test of anything.
 *
 * Cost discipline when the client lands: billed at the highest tier among requested
 * fields, and review text is top tier. Search first, dedupe and filter, then spend
 * Details calls on survivors only, with a field mask limited to what is below.
 */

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
