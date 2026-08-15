/**
 * The hand-researched lead lists, after `npm run import-leads`.
 *
 * A lead here is a *name*, not a business — the pipeline can't score it until Places
 * resolves it into a place_id with reviews attached. See `--from-leads` in the discovery
 * agent, which is what does that resolution.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const LEADS_FILE = fileURLToPath(new URL('../../../../data/leads.json', import.meta.url));

export interface Lead {
  name: string;
  city: string;
  vertical: string;
  address: string | null;
  rating: number | null;
  websiteNote: string | null;
  pitchAngle: string | null;
  draftMessage: string | null;
  source: string;
}

export function leadsFileExists(): boolean {
  return existsSync(LEADS_FILE);
}

export function loadLeads(): Lead[] {
  if (!existsSync(LEADS_FILE)) {
    throw new Error(
      `No data/leads.json. Run \`npm run import-leads\` to parse the lists in Leads/ first.`,
    );
  }
  return (JSON.parse(readFileSync(LEADS_FILE, 'utf8')) as { leads: Lead[] }).leads;
}

/** Leads for one vertical, optionally narrowed to a city. Matching on city is a
 *  substring so "the-second-market" finds "the-second-market, FL". */
export function leadsFor(vertical: string, city?: string): Lead[] {
  return loadLeads().filter(
    (lead) =>
      lead.vertical === vertical &&
      (!city || lead.city.toLowerCase().includes(city.split(',')[0]!.trim().toLowerCase())),
  );
}
