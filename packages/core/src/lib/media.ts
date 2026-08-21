/**
 * ffprobe/ffmpeg wrappers for the two things the render needs afterwards: how long the
 * video is, and a still to show before it plays.
 *
 * Both degrade to null rather than failing the job. A render that took seven minutes and
 * produced a good video must not be thrown away because a box has no ffmpeg — the video
 * is the artifact, the poster is a convenience, and the operator can see which is missing
 * in the queue.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Seconds, to two decimals, or null if ffprobe isn't available or the file is unreadable. */
export async function probeDurationSeconds(videoPath: string): Promise<number | null> {
  try {
    const { stdout } = await run('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      videoPath,
    ]);
    const seconds = Number(stdout.trim());
    return Number.isFinite(seconds) ? Math.round(seconds * 100) / 100 : null;
  } catch {
    return null;
  }
}

/**
 * Pull a still out of the opening scene.
 *
 * Three seconds in, not zero: scene one animates the business name in over the first
 * second or so, and a poster of the empty pre-animation frame is a black rectangle with
 * the agency's own wordmark on it — the opposite of "this is about your business".
 *
 * ponytail: no play triangle baked in. The landing page draws its own in CSS, and the
 * email body is the only other consumer — that's WP-9, and it can composite one then,
 * when the width it needs is actually known.
 */
export async function extractPoster(
  videoPath: string,
  posterPath: string,
  atSeconds = 3,
): Promise<string | null> {
  try {
    await run('ffmpeg', [
      '-y',
      '-ss', String(atSeconds),
      '-i', videoPath,
      '-frames:v', '1',
      '-q:v', '3',
      posterPath,
    ]);
    return posterPath;
  } catch {
    return null;
  }
}
