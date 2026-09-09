/**
 * Render agent — turn an approved audit into a video file.
 *
 * It renders copy a human already approved, never a draft. `requireApproved` at the top
 * is not a formality: the approval queue is where the operator edits the finding and the
 * CTA, and rendering the agent's original after someone rewrote it would quietly throw
 * that edit away. `edited_payload ?? payload` is what comes back, so the edit is what
 * gets rendered.
 *
 * The finished video does *not* go out. It creates a second approval, `audit_video`,
 * because the copy being right doesn't mean the video is — the render is the artifact a
 * prospect actually sees, and it gets looked at before anyone sends it.
 *
 * The Remotion project is a separate npm install in `packages/video` (see CLAUDE.md), so
 * this crosses to it as a subprocess rather than an import. That boundary is also what
 * keeps a 1080p render off VPS1: only a worker advertising `render` claims these.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { query, queryOne, currentWorkspaceId } from '../db.js';
import { tracked, assertBudget } from '../activities.js';
import { requireApproved } from '../approvals.js';
import { createApproval } from '../approvals.js';
import { extractPoster, probeDurationSeconds } from '../lib/media.js';

const VIDEO_DIR = fileURLToPath(new URL('../../../video/', import.meta.url));

/**
 * Where finished renders live. The Remotion project renders into `video/out`, but that
 * path is repo-relative and only exists on the render box — while `videos.url` is read
 * by whichever box runs `packages/web`. Deployments set VIDEOS_OUT_DIR to a canonical
 * data directory that exists at the same path on the render box and the web host
 * (synced between them); unset, behaviour is unchanged and the file stays in `out`.
 */
const VIDEOS_OUT_DIR = process.env.VIDEOS_OUT_DIR ?? join(VIDEO_DIR, 'out');

/** The capability a worker must advertise before it may claim a render. */
export const RENDER_CAPABILITY = 'render';

export interface RenderVideoInput {
  /** An `audit` approval already in `approved` state. */
  approvalId: string;
}

export interface RenderVideoResult {
  placeId: string;
  videoId: string;
  path: string;
  /** True when it rendered without narration. Such a video must never be sent. */
  silent: boolean;
  /** The landing-page token. WP-8 serves it at /a/{token}. */
  token: string;
  durationS: number | null;
  posterPath: string | null;
  approvalId: string;
  warnings: string[];
}

interface BatchManifest {
  succeeded: { businessName: string; slug: string; out: string; silent: boolean }[];
  failed: { name: string; error: string }[];
}

export async function renderVideo(input: RenderVideoInput): Promise<RenderVideoResult> {
  const workspaceId = currentWorkspaceId();

  // Approved copy or nothing. Everything below this line operates on a human's decision.
  const approved = await requireApproved(input.approvalId, 'audit');

  const props = approved.props as Record<string, unknown> | undefined;
  const auditId = typeof approved.auditId === 'string' ? approved.auditId : null;
  if (!props || typeof props.businessName !== 'string') {
    throw new Error(
      `Approval ${input.approvalId} has no video props. An audit approval carries ` +
        `{ auditId, scenes, props } — this one does not, so there is nothing to render.`,
    );
  }

  const placeId = await placeIdForApproval(input.approvalId);

  if (!existsSync(join(VIDEO_DIR, 'node_modules'))) {
    throw new Error(
      `packages/video has no node_modules. It is a separate install from the engine — ` +
        `run \`npm install\` inside packages/video on this box, or give this worker a ` +
        `capability set that excludes "${RENDER_CAPABILITY}".`,
    );
  }

  await assertBudget('render');

  return tracked(
    { agent: 'video', action: 'render', service: 'render', placeId },
    async (ctx): Promise<RenderVideoResult> => {
      const warnings: string[] = [];

      const videoId = await startVideoRow(workspaceId, placeId, auditId);

      let manifest: BatchManifest;
      const work = await mkdtemp(join(tmpdir(), 'growth-render-'));
      try {
        const dataPath = join(work, 'businesses.json');
        const manifestPath = join(work, 'manifest.json');
        await writeFile(dataPath, JSON.stringify([props], null, 2));

        await run('npm', ['run', 'batch', '--', dataPath, '--manifest', manifestPath], VIDEO_DIR);
        manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as BatchManifest;
      } catch (err) {
        await failVideoRow(videoId);
        throw err;
      } finally {
        await rm(work, { recursive: true, force: true });
      }

      const rendered = manifest.succeeded[0];
      if (!rendered) {
        await failVideoRow(videoId);
        const reason = manifest.failed[0]?.error ?? 'render produced no output';
        throw new Error(`Render failed for ${placeId}: ${reason}`);
      }

      if (rendered.silent) {
        warnings.push(
          'This rendered SILENT — no ElevenLabs credentials, so there is no narration and ' +
            'the scene timings are the generic fallbacks rather than the length of the ' +
            'voiceover. Useful for checking the pipeline. Do not send it.',
        );
        ctx.note('silent', true);
      }

      // Unguessable, and generated here so the row is complete the moment it is
      // rendered. The landing page at /a/{token} resolves it.
      const token = randomBytes(16).toString('base64url');

      // Neither of these is worth failing a finished render over.
      const durationS = await probeDurationSeconds(rendered.out);
      let posterPath = await extractPoster(
        rendered.out,
        rendered.out.replace(/\.mp4$/, '.jpg'),
      );
      if (!posterPath) {
        warnings.push('No poster frame — ffmpeg is not available on this box.');
      }

      // Canonical home for finished files: same path on the render box and the web
      // host. Rendering still happens inside the repo's video project; only the
      // finished artefacts move, so the DB never records a path that exists on one box.
      let videoUrl = rendered.out;
      if (VIDEOS_OUT_DIR !== dirname(rendered.out)) {
        await mkdir(VIDEOS_OUT_DIR, { recursive: true });
        videoUrl = join(VIDEOS_OUT_DIR, basename(rendered.out));
        await rename(rendered.out, videoUrl);
        if (posterPath) {
          const canonicalPoster = join(VIDEOS_OUT_DIR, basename(posterPath));
          await rename(posterPath, canonicalPoster);
          posterPath = canonicalPoster;
        }
      }

      await query(
        `UPDATE videos SET status = 'rendered', url = $2, token = $3, rendered_at = now(),
                           cost_usd = 0, duration_s = $4, poster_url = $5
          WHERE id = $1`,
        [videoId, videoUrl, token, durationS, posterPath],
      );

      const approvalId = await createApproval({
        kind: 'audit_video',
        placeId,
        payload: {
          videoId, auditId, path: rendered.out, silent: rendered.silent,
          token, durationS, posterPath, warnings,
        },
        evidence: { rendered_from_approval: input.approvalId, props },
      });

      ctx.note('video_id', videoId);

      return {
        placeId, videoId, path: rendered.out, silent: rendered.silent,
        token, durationS, posterPath, approvalId, warnings,
      };
    },
  );
}

async function placeIdForApproval(approvalId: string): Promise<string> {
  const workspaceId = currentWorkspaceId();
  const row = await queryOne<{ place_id: string | null }>(
    `SELECT place_id FROM approvals WHERE workspace_id = $1 AND id = $2`,
    [workspaceId, approvalId],
  );
  if (!row?.place_id) throw new Error(`Approval ${approvalId} is not attached to a business`);
  return row.place_id;
}

async function startVideoRow(
  workspaceId: string,
  placeId: string,
  auditId: string | null,
): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO videos (workspace_id, place_id, audit_id, status)
     VALUES ($1,$2,$3,'rendering') RETURNING id`,
    [workspaceId, placeId, auditId],
  );
  return row!.id;
}

async function failVideoRow(videoId: string): Promise<void> {
  await query(`UPDATE videos SET status = 'failed' WHERE id = $1`, [videoId]);
}

/**
 * stdio is inherited so Remotion's progress goes to the worker's log. A render is the
 * longest thing this system does and a silent ten minutes is indistinguishable from a hang.
 */
function run(cmd: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: 'inherit' });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${cmd} ${args[0]} exited with code ${code}`)),
    );
  });
}
