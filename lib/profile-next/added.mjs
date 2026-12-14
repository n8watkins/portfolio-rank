// How far a site added through "Add your portfolio" (/add) is, for its
// profile (components/profile-next/ProfileNext.tsx AddedSteps). Pure.
//
//   waiting    added and checked while the visitor waited (lib/tools/run.ts:
//              the basics, the link preview, Lighthouse and the polish check);
//              the nightly capture takes it next (pipeline/added.mjs)
//   retrying   the nightly capture could not take its pictures; it tries again
//              on `retryOn`
//   measured   captured: pictures, the first five seconds, the design reading
//              and a code score from the same facts as a listed site
//
// and, once measured, where it is with the owner (`review`): "waiting" for his
// OK on /admin/review, "approved" (it is listed with the next daily list
// update and joins the face-offs), or "declined" (it stays unlisted).

/** @typedef {"waiting" | "retrying" | "measured"} AddedStage */
/** @typedef {"waiting" | "approved" | "declined"} AddedReview */
/**
 * @typedef {{ stage: AddedStage, review: AddedReview | null, addedOn: string | null, checkedOn: string | null, retryOn: string | null }} AddedState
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
 * @param {{ listed: boolean, captured: boolean, failedUntil?: string | null, review?: AddedReview | null, addedAt: string | null, checkedAt: number | null }} o
 *   captured: it has a good capture; failedUntil: its last capture failed and is retried then
 * @returns {AddedState | null} null for a listed site
 */
export function addedState({ listed, captured, failedUntil = null, review = null, addedAt, checkedAt }) {
  if (listed) return null;
  const stage = captured ? "measured" : failedUntil ? "retrying" : "waiting";
  return {
    stage,
    review: captured ? (review ?? "waiting") : null,
    addedOn: day(addedAt),
    checkedOn: day(checkedAt),
    retryOn: stage === "retrying" ? day(failedUntil) : null,
  };
}
