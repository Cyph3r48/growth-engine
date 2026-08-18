export type SceneKey = 'hook' | 'intro' | 'finding' | 'gap' | 'revenue' | 'close';

/** Render order. Everything that iterates scenes uses this — don't reorder casually. */
export const SCENE_ORDER: SceneKey[] = ['hook', 'intro', 'finding', 'gap', 'revenue', 'close'];

/**
 * Paths are relative to the Remotion `public/` folder and resolved with staticFile().
 * e.g. "audio/bright-smile-dental/finding.mp3"
 *
 * Any scene without a track falls back to a fixed duration and renders silent.
 */
export type VoiceoverTracks = Partial<Record<SceneKey, string>>;

export interface AuditVideoProps {
  [key: string]: unknown;

  businessName: string;
  vertical: string; // "HVAC", "med spa"
  reviewCount: number;
  rating: number;
  findingText: string; // paraphrased review pattern — never a direct quote
  gapText: string; // "there's no after-hours call handling in place"
  revenueLow: number;
  revenueHigh: number;
  ctaText: string;

  /**
   * Only set when verified (CO Secretary of State filing, or the site's own about page).
   * Null/undefined is the correct value when unknown — the script has a no-name fallback.
   * A wrong owner name destroys the premise of the whole audit. Never infer one.
   */
  ownerName?: string | null;

  voiceover?: VoiceoverTracks;

  /**
   * Injected by calculateMetadata in Root.tsx — do not set by hand.
   * Scene lengths in frames, derived from actual audio duration.
   */
  sceneFrames?: Record<SceneKey, number>;
}

export const defaultAuditVideoProps: AuditVideoProps = {
  businessName: 'Rocky Mountain Heating & Air',
  vertical: 'HVAC',
  reviewCount: 38,
  rating: 4.5,
  findingText: 'a few recent reviews mention trouble getting a callback',
  gapText: "there's no after-hours call handling in place",
  revenueLow: 1200,
  revenueHigh: 2600,
  ctaText: 'Want to see it in action?',
  ownerName: null,
};
