/**
 * Kigali working days and the daily digest window. Kigali is UTC+2 all year (no daylight saving).
 * Public holidays are not known to the system, so they count as working days.
 */
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const KIGALI_OFFSET_MS = 2 * HOUR_MS;

/** The first-reply promise (docs/20). A test keeps it equal to SUPPORT.firstReplyWorkingDays on the website. */
export const REPLY_WORKING_DAYS = 2;
/** The digest goes out from this hour, Kigali time. */
export const DIGEST_HOUR = 7;

/** An enquiry still unanswered that arrived at or before this moment has waited longer than the promise. */
export function replyCutoff(now: Date): Date {
  let at = now.getTime();
  for (let left = REPLY_WORKING_DAYS; left > 0;) {
    at -= DAY_MS;
    const weekday = new Date(at + KIGALI_OFFSET_MS).getUTCDay();
    if (weekday !== 0 && weekday !== 6) left -= 1;
  }
  return new Date(at);
}

/**
 * The 24 hours a digest sent now covers: `from` (inclusive) to `to` (exclusive), both 07:00 Kigali. Null before
 * 07:00. Every instance and every retry on one day gets the same answer.
 */
export function digestWindow(now: Date): { day: string; from: Date; to: Date } | null {
  const local = new Date(now.getTime() + KIGALI_OFFSET_MS);
  if (local.getUTCHours() < DIGEST_HOUR) return null;
  const day = local.toISOString().slice(0, 10);
  const to = new Date(Date.parse(`${day}T00:00:00Z`) + DIGEST_HOUR * HOUR_MS - KIGALI_OFFSET_MS);
  return { day, from: new Date(to.getTime() - DAY_MS), to };
}
