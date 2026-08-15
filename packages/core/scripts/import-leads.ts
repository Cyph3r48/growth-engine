/**
 * Parse the hand-researched lead lists in `Leads/*.md` into `data/leads.json`.
 *
 *   npm run import-leads
 *
 * These lists are prospect research, not lead data. They carry names, cities, pitch
 * angles and draft messages — and none of the things the pipeline scores on: no
 * place_id, no review count, no review text, no last-review date. So this deliberately
 * does **not** insert them as businesses. A row with no review evidence produces
 * `insufficient_evidence` at audit time, which would be a queue full of dead ends.
 *
 * What it produces instead is a resolved name list: the exact queries for
 * `npm run discover <vertical> --from-leads`, which looks each business up through
 * Places so the real place_id, rating, and reviews come from the source of truth.
 */
import { readFileSync, readdirSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const LEADS_DIR = join(ROOT, 'Leads');
const OUT = join(ROOT, 'data', 'leads.json');

/** Niche text in the file header → the `verticals.slug` it maps to. */
const VERTICAL_BY_NICHE: Array<[RegExp, string]> = [
  [/hvac|plumb/i, 'hvac'],
  [/med ?spa|aesthet/i, 'medspa'],
  [/dentist|dental/i, 'dentist'],
  [/gym|fitness/i, 'gym'],
];

export interface Lead {
  name: string;
  city: string;
  vertical: string;
  address: string | null;
  rating: number | null;
  /** What the list says about their website. Free text — a human wrote it. */
  websiteNote: string | null;
  pitchAngle: string | null;
  draftMessage: string | null;
  source: string;
}

function verticalFor(niche: string): string {
  for (const [pattern, slug] of VERTICAL_BY_NICHE) if (pattern.test(niche)) return slug;
  return 'unknown';
}

function headerValue(text: string, label: string): string | null {
  const match = new RegExp(`^\\*\\*${label}:\\*\\*\\s*(.+)$`, 'im').exec(text);
  return match?.[1]?.trim() ?? null;
}

function bulletValue(block: string, label: string): string | null {
  const match = new RegExp(`^-\\s*\\*\\*${label}:?\\*\\*\\s*(.+)$`, 'im').exec(block);
  const value = match?.[1]?.trim();
  if (!value || /^not extracted$/i.test(value)) return null;
  return value;
}

export function parseLeadFile(text: string, filename: string): Lead[] {
  const city = headerValue(text, 'City') ?? 'unknown';
  const vertical = verticalFor(headerValue(text, 'Niche') ?? '');

  // Entries are "## 1. Name" or "### 1. Name" depending on which file. Everything up to
  // the next heading of any level belongs to that entry.
  const entryPattern = /^#{2,3}\s+\d+\.\s+(.+?)\s*$/gim;
  const starts: Array<{ name: string; index: number }> = [];
  for (let m = entryPattern.exec(text); m; m = entryPattern.exec(text)) {
    starts.push({ name: m[1]!.trim(), index: m.index });
  }

  return starts.map((start, i) => {
    const end = starts[i + 1]?.index ?? text.length;
    const block = text.slice(start.index, end);

    const ratingRaw = bulletValue(block, 'Rating');
    const rating = ratingRaw ? Number.parseFloat(ratingRaw) : null;

    // Blockquotes in these files are indented under the bullet, so don't anchor to
    // column zero — that silently parsed every draft message as absent.
    const draft = /^[ \t]*>[ \t]*(.+(?:\n[ \t]*>[ \t]*.+)*)$/m.exec(block);

    return {
      name: start.name,
      city,
      vertical,
      address: bulletValue(block, 'Address'),
      rating: rating !== null && !Number.isNaN(rating) ? rating : null,
      websiteNote: bulletValue(block, 'Website') ?? bulletValue(block, 'Website status'),
      pitchAngle: bulletValue(block, 'Pitch angle'),
      draftMessage: draft?.[1]?.replace(/^[ \t]*>[ \t]*/gm, '').trim() ?? null,
      source: filename,
    };
  });
}

function main(): void {
  if (!existsSync(LEADS_DIR)) {
    console.error(`No Leads/ directory at ${LEADS_DIR}`);
    process.exitCode = 1;
    return;
  }

  const files = readdirSync(LEADS_DIR).filter((f) => f.endsWith('.md')).sort();
  const leads: Lead[] = [];

  for (const file of files) {
    const parsed = parseLeadFile(readFileSync(join(LEADS_DIR, file), 'utf8'), file);
    leads.push(...parsed);
    console.log(`${file}\n  ${parsed.length} lead(s) · ${parsed[0]?.city ?? '?'} · vertical "${parsed[0]?.vertical ?? '?'}"`);
  }

  mkdirSync(join(ROOT, 'data'), { recursive: true });
  writeFileSync(OUT, JSON.stringify({ generatedAt: new Date().toISOString(), leads }, null, 2) + '\n');

  const byVertical = new Map<string, number>();
  for (const lead of leads) byVertical.set(lead.vertical, (byVertical.get(lead.vertical) ?? 0) + 1);

  console.log(`\n${leads.length} lead(s) → data/leads.json`);
  for (const [vertical, count] of byVertical) {
    console.log(`  ${vertical.padEnd(8)} ${count}`);
  }

  const unknown = leads.filter((l) => l.vertical === 'unknown');
  if (unknown.length > 0) {
    console.log(`\n! ${unknown.length} lead(s) have no matching vertical. Add a row to the`);
    console.log(`  verticals table and a pattern to VERTICAL_BY_NICHE.`);
  }

  console.log(
    `\nNone of these can be audited as they stand — the lists carry no reviews, and a\n` +
      `finding has to come from review evidence. Resolve them through Places first:\n\n` +
      `  npm run discover hvac -- --from-leads --city "the-second-market, FL"\n\n` +
      `That costs one search call per name plus a Details call per survivor, and it is\n` +
      `what turns a name into a scoreable lead.`,
  );
}

main();
