// How far a site added through "Add your portfolio" (/add) is, for its
// profile (components/profile-next/ProfileNext.tsx AddedSteps). Pure.
//
//   checked     the checks run while the visitor waited (lib/tools/run.ts):
//               the basics, the link preview, Lighthouse and the polish check
//   measuring   its capture is waiting or running: the browser visit that
//               takes the pictures and measures the facts a listed site has
//   measured    captured: pictures, the first five seconds, the design
//               reading and the code score from the same facts as a listed site
//
// A site in none of these (nothing saved yet) reads as "checked" with no date:
// its page says the checks run when it is re-checked.

/** @typedef {"checked" | "measuring" | "measured"} AddedStage */
/**
 * @typedef {{ stage: AddedStage, addedOn: string | null, checkedOn: string | null }} AddedState
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "13 Dec 2026" (UTC) for an ISO time or ms, or null. */
function day(t) {
  const ms = typeof t === "number" ? t : Date.parse(String(t ?? ""));
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Capture statuses that mean "waiting for or in its browser visit". */
const MEASURING = new Set(["queued", "capturing", "awaiting_key", "grading"]);

/**
 * @param {{ listed: boolean, captured: boolean, jobStatus: string | null, addedAt: string | null, checkedAt: number | null }} o
 * @returns {AddedState | null} null for a listed site
 */
export function addedState({ listed, captured, jobStatus, addedAt, checkedAt }) {
  if (listed) return null;
  const stage = captured ? "measured" : jobStatus && MEASURING.has(jobStatus) ? "measuring" : "checked";
  return { stage, addedOn: day(addedAt), checkedOn: day(checkedAt) };
}
