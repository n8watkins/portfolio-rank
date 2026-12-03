// The newsletter's subscriber count (AUTOMATION.md "Newsletter"): Kit's
// confirmed subscribers, read through lib/newsletter/server.ts
// subscriberCount and shown on the admin's Newsletter page always, and in the
// public sign-up box ("Join 37 readers") only from PUBLIC_COUNT_MIN, so the
// box never says 0 or 3.

/** How long Kit's count is kept before it is asked again: close to live, while page views never reach Kit (one call per five minutes at most, against Kit's 120 a minute). */
export const COUNT_TTL_MS = 5 * 60 * 1000;

/** The public sign-up box shows the count only from this many confirmed subscribers. */
export const PUBLIC_COUNT_MIN = 10;

/**
 * The count the sign-up box may show, or null below PUBLIC_COUNT_MIN (or without a count).
 * @param {number | null | undefined} count @returns {number | null}
 */
export const publicReaders = (count) => (Number.isInteger(count) && count >= PUBLIC_COUNT_MIN ? count : null);

/**
 * GET /api/newsletter/status's answer: { on: false } while the newsletter is
 * off (no count, whatever Kit says), else { on: true, readers } with readers
 * from publicReaders.
 * @param {{ on: boolean, count?: number | null }} s
 */
export const statusBody = ({ on, count = null }) => (on ? { on: true, readers: publicReaders(count) } : { on: false });

/**
 * The sign-up box's line for a count publicReaders allowed.
 * @param {number} n
 */
export const readersLine = (n) => `Join ${n.toLocaleString("en-US")} readers.`;
