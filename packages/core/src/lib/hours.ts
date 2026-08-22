/**
 * What hours a business publishes, and what that means for the after-hours pitch.
 *
 * This exists to stop the audit making a claim it cannot support. "There's no after-hours
 * call handling in place" is the single most-used gap sentence in the whole system, and
 * said to a business whose Google listing reads *Open 24 hours* it is simply false — the
 * owner knows it is false in the first three seconds, and every other finding in the video
 * is now suspect. The premise of the audit is "I looked at your specific business"; one
 * wrong claim of this kind costs more than the audit ever earns.
 *
 * Note what this deliberately does **not** do: it does not judge whether a *review* was
 * written after hours. A review's publish time is when someone sat down to write it, not
 * when they called — someone who got voicemail at 9pm may well post about it at lunchtime
 * the next day. Inferring call time from post time reads as rigour and is guesswork.
 */

/** Minutes past local midnight that counts as evening cover. */
const EVENING_FROM = 20 * 60;

export interface DayHours {
  /** 0 = Sunday, matching Date.getDay(). */
  day: number;
  closed: boolean;
  open24: boolean;
  /** Minutes past midnight, one entry per contiguous block. Empty when closed or 24h. */
  blocks: Array<{ open: number; close: number }>;
}

export interface HoursSummary {
  /** False when Google publishes no hours at all — then nothing below is a claim. */
  published: boolean;
  days: DayHours[];
  /** Every day of the week open 24 hours. No after-hours gap exists. */
  open24x7: boolean;
  /** Any day where the doors are open at 8pm or later. */
  eveningCover: boolean;
  /** Open at all on Saturday or Sunday. */
  weekendCover: boolean;
  /** Names of days the listing says they are closed. */
  closedDays: string[];
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const UNKNOWN_HOURS: HoursSummary = {
  published: false,
  days: [],
  open24x7: false,
  eveningCover: false,
  weekendCover: false,
  closedDays: [],
};

/**
 * Parse `regularOpeningHours.weekdayDescriptions` from the Places API.
 *
 * The field is localised display text, not structured data — "Monday: 9:00 AM – 5:00 PM",
 * "Saturday: Closed", "Sunday: Open 24 hours", and split shifts as
 * "Monday: 9:00 AM – 12:00 PM, 1:00 – 5:00 PM". It is parsed rather than trusted: anything
 * unrecognised leaves that day out and `published` reflects what was actually understood,
 * because a half-parsed week silently claiming "closed evenings" is the failure this
 * module exists to prevent.
 */
export function summariseHours(weekdayDescriptions?: string[] | null): HoursSummary {
  if (!weekdayDescriptions?.length) return UNKNOWN_HOURS;

  const days: DayHours[] = [];

  for (const line of weekdayDescriptions) {
    const [namePart, ...rest] = line.split(':');
    const dayIndex = DAY_NAMES.findIndex((d) => d.toLowerCase() === namePart?.trim().toLowerCase());
    if (dayIndex === -1) continue;

    const body = rest.join(':').trim();
    if (/closed/i.test(body)) {
      days.push({ day: dayIndex, closed: true, open24: false, blocks: [] });
      continue;
    }
    if (/open 24 hours/i.test(body)) {
      days.push({ day: dayIndex, closed: false, open24: true, blocks: [] });
      continue;
    }

    const blocks = parseBlocks(body);
    if (blocks.length === 0) continue; // unparseable — say nothing rather than guess
    days.push({ day: dayIndex, closed: false, open24: false, blocks });
  }

  if (days.length === 0) return UNKNOWN_HOURS;

  const open = days.filter((d) => !d.closed);

  return {
    published: true,
    days,
    // Only a complete week of 24-hour days. Six parsed days and one missing is not proof
    // of round-the-clock cover, and this flag suppresses a pitch.
    open24x7: days.length === 7 && days.every((d) => d.open24),
    eveningCover: open.some((d) => d.open24 || d.blocks.some((b) => b.close >= EVENING_FROM)),
    weekendCover: open.some((d) => d.day === 0 || d.day === 6),
    closedDays: days.filter((d) => d.closed).map((d) => DAY_NAMES[d.day]!),
  };
}

/** "9:00 AM – 5:00 PM, 6:00 – 9:00 PM" → two blocks in minutes past midnight. */
function parseBlocks(body: string): Array<{ open: number; close: number }> {
  const blocks: Array<{ open: number; close: number }> = [];
  // En dash, em dash and hyphen all appear in this field depending on locale.
  const ranges = body.split(',');

  for (const range of ranges) {
    const parts = range.split(/[–—-]/);
    if (parts.length !== 2) continue;

    // A meridiem stated once applies to both ends: "1:00 – 5:00 PM" is afternoon twice.
    const trailing = /(am|pm)/i.exec(parts[1] ?? '')?.[1];
    const open = toMinutes(parts[0] ?? '', trailing);
    const close = toMinutes(parts[1] ?? '', trailing);
    if (open === null || close === null) continue;

    // Past midnight, e.g. 5:00 PM – 2:00 AM. Clamp to end of day rather than wrap: the
    // only question asked of this is "are they open in the evening", and they are.
    blocks.push({ open, close: close <= open ? 24 * 60 : close });
  }

  return blocks;
}

function toMinutes(text: string, inheritedMeridiem?: string): number | null {
  const match = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(text.trim());
  if (!match) return null;

  let hour = Number(match[1]);
  const minute = Number(match[2] ?? '0');
  const meridiem = (match[3] ?? inheritedMeridiem)?.toLowerCase();

  if (Number.isNaN(hour) || Number.isNaN(minute) || hour > 23) return null;

  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;

  return hour * 60 + minute;
}

/**
 * Whether an after-hours gap can honestly be claimed, and why not when it cannot.
 *
 * Returns null when the claim is fine. Returns a reason when it is not, and that reason is
 * written to be read by a human in the approval queue rather than logged.
 */
export function afterHoursClaimBlocked(hours: HoursSummary): string | null {
  if (!hours.published) return null; // no published hours, no contradiction

  if (hours.open24x7) {
    return 'their Google listing says Open 24 hours every day — an after-hours gap cannot be claimed';
  }
  if (hours.eveningCover && hours.weekendCover) {
    return 'their listing shows both evening and weekend cover — the after-hours angle is weak here';
  }
  return null;
}
