import {getAudioDurationInSeconds} from '@remotion/media-utils';
import {staticFile} from 'remotion';
import {SCENE_ORDER, type SceneKey, type VoiceoverTracks} from './types';

/**
 * Scene length is driven by the narration, not the other way round.
 *
 * Hardcoded scene durations only work if every business's TTS happens to come out
 * the same length, which it doesn't — "Rocky Mountain Heating & Air" and a wordy
 * findingText both stretch their scene. Measure the audio, pad it, use that.
 */

/** Silence before narration starts, so the text animation lands first. */
export const HEAD_PAD_SECONDS = 0.35;

/** Silence after narration ends, so the scene doesn't cut on the last syllable. */
export const TAIL_PAD_SECONDS = 0.75;

/** Used when a scene has no audio track. Matches the original fixed timings. */
export const FALLBACK_SCENE_SECONDS: Record<SceneKey, number> = {
  hook: 12,
  intro: 10,
  finding: 28,
  gap: 30,
  revenue: 35,
  close: 25,
};

/**
 * Floor per scene. Guards against a very short TTS clip producing a scene that
 * ends before its own text animation finishes (see the `delay` props in AuditVideo).
 */
export const MIN_SCENE_SECONDS: Record<SceneKey, number> = {
  hook: 5,
  intro: 5,
  finding: 8,
  gap: 8,
  revenue: 9,
  close: 6,
};

export const HEAD_PAD_FRAMES = (fps: number) => Math.round(HEAD_PAD_SECONDS * fps);

export const resolveSceneFrames = async (
  voiceover: VoiceoverTracks | undefined,
  fps: number,
): Promise<Record<SceneKey, number>> => {
  const frames = {} as Record<SceneKey, number>;

  for (const scene of SCENE_ORDER) {
    const src = voiceover?.[scene];
    let seconds = FALLBACK_SCENE_SECONDS[scene];

    if (src) {
      try {
        const audioSeconds = await getAudioDurationInSeconds(staticFile(src));
        seconds = HEAD_PAD_SECONDS + audioSeconds + TAIL_PAD_SECONDS;
      } catch (err) {
        // Missing or unreadable file: fall back rather than fail the render.
        // Loud on purpose — a silent scene in a sent video is a real problem.
        console.warn(`[timing] could not read audio "${src}" for scene "${scene}" — using fallback duration`, err);
      }
    }

    frames[scene] = Math.round(Math.max(seconds, MIN_SCENE_SECONDS[scene]) * fps);
  }

  return frames;
};

export const fallbackSceneFrames = (fps: number): Record<SceneKey, number> => {
  const frames = {} as Record<SceneKey, number>;
  for (const scene of SCENE_ORDER) {
    frames[scene] = Math.round(FALLBACK_SCENE_SECONDS[scene] * fps);
  }
  return frames;
};

export const totalFrames = (sceneFrames: Record<SceneKey, number>): number =>
  SCENE_ORDER.reduce((sum, scene) => sum + sceneFrames[scene], 0);
