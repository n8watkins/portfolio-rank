// How far a site that is not listed is, for its profile
// (components/profile-next/AddedSteps.tsx). Pure.
//
// One added through "Add your portfolio" (/add) or a free tool:
//
//   waiting    added and checked while the visitor waited (lib/tools/run.ts:
//              the basics, the link preview, Lighthouse and the polish check);
//              the nightly capture takes it next (pipeline/added.mjs)
//   retrying   the nightly capture could not take its pictures; it tries again
//              on `retryOn`
//   measured   captured: pictures, the first five seconds, the design reading
//              and a code score from the same facts as a listed site
//
// and where it is with the owner (`review`): once measured, "waiting" for their
// OK on /admin/review; then "approved" (it is listed with the next daily list
// update and joins the face-offs) or "declined" (it stays unlisted), also for
// one they answered without pictures while the capture still tries.
//
// One nobody added has a page too, so its owner can claim or remove it: a site
// discovery came across (lib/discovery/sites.mjs seenForAdd). It has no day it
// was added, no capture takes it while it is not listed, and what discovery or
// a rule made of it is never said:
//
//   not_added  nobody added it
//   joining    it joins the list with the next daily update
//   left_off   the owner ruled it out, or the site is in under another
//              address: it stays unlisted
//   taken_off  it was taken off the lists (data/excluded.json)
//
// `measured` says whether it has a capture all the same (it was listed once).

/** @typedef {"waiting" | "retrying" | "measured"} AddedStage */
/** @typedef {"not_added" | "joining" | "left_off" | "taken_off"} NotAddedStage */
/** @typedef {"waiting" | "approved" | "declined"} AddedReview */
/**
 * @typedef {{ stage: AddedStage | NotAddedStage, review: AddedReview | null, addedOn: string | null, checked?: string | null, checkedOn: string | null, retryOn: string | null, measured?: boolean }} AddedState
 * @typedef {Partial<Record<"quick" | "share" | "inspect" | "mobile" | "desktop", number | null>>} CheckTimes when each free check saved
 *   its good result (ms): the basics, the link preview, the polish check and Lighthouse on a phone and a laptop; null or left out without one
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "13 Dec 2026" (UTC) for an ISO time, an SQLite datetime or ms, or null. */
function day(t) {
  const s = typeof t === "string" && /^\d{4}-\d\d-\d\d \d/.test(t) ? `${t.replace(" ", "T")}Z` : t;
  const ms = typeof s === "number" ? s : Date.parse(String(s ?? ""));
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/**
 * The checks that have a result, in words: "The basics, the link preview and speed on a phone and a laptop"; null when none has.
 * @param {CheckTimes} at
 */
function checkedWords({ quick, share, mobile, desktop }) {
  const speed = [mobile && "a phone", desktop && "a laptop"].filter(Boolean).join(" and ");
  const named = [quick && "the basics", share && "the link preview", speed && `speed on ${speed}`].filter(Boolean);
  const words = [named.slice(0, -1).join(", "), named.at(-1)].filter(Boolean).join(" and ");
  return words ? words[0].toUpperCase() + words.slice(1) : null;
}

/**
 * @param {{ listed: boolean, forAdd?: "added" | NotAddedStage, captured: boolean, failedUntil?: string | null, review?: AddedReview | null, addedAt: string | null, checkedAt: CheckTimes }} o
 *   forAdd: whether someone added it, or where it stands without that; captured: it has a good capture;
 *   failedUntil: its last capture failed and is retried then
 * @returns {AddedState | null} null for a listed site
 */
export function addedState({ listed, forAdd = "added", captured, failedUntil = null, review = null, addedAt, checkedAt }) {
  if (listed) return null;
  const newest = Math.max(0, ...Object.values(checkedAt).map((at) => at || 0));
  const checkedOn = newest ? day(newest) : null;
  if (forAdd !== "added") return { stage: forAdd, review: null, addedOn: null, checkedOn, retryOn: null, measured: captured };
  const stage = captured ? "measured" : failedUntil ? "retrying" : "waiting";
  return {
    stage,
    review: captured ? (review ?? "waiting") : review === "waiting" ? null : review,
    addedOn: day(addedAt),
    checked: checkedWords(checkedAt),
    checkedOn,
    retryOn: stage === "retrying" ? day(failedUntil) : null,
  };
}
