// @ts-check
// What "Delete my account" in Settings (app/settings/page.tsx) can truthfully
// say after DELETE /api/account answered, or did not. "Nothing was deleted" is
// said only when the route said so: an answer can also be lost after the
// account is gone.
//
//   done      deleted, and every session ended: sign out here
//   still-in  deleted, but signing out did not work
//   kept      nothing was deleted
//   ended     turned away because this browser is signed out already
//   unsure    no answer, or one that does not say

/** @typedef {"done" | "still-in" | "kept" | "ended" | "unsure"} DeleteOutcome */

/** The route's own words for "nothing was deleted" (app/api/account/route.ts). */
const NOTHING_DELETED = ["bad_origin", "confirm_mismatch", "not_deleted"];

/**
 * @param {{ status: number, body?: any } | null} answer null when none came
 * @param {DeleteOutcome | null} [before] what the press before this one ended in
 * @returns {DeleteOutcome}
 */
export function deleteOutcome(answer, before = null) {
  if (!answer) return before === "still-in" ? "still-in" : "unsure";
  const { status, body } = answer;
  if (status >= 200 && status < 300) return body?.signedOut === false ? "still-in" : "done";
  // Pressed again after the account went: the ended session is what was missing.
  if (before === "still-in") return status === 401 ? "done" : "still-in";
  if (status === 401) return "ended";
  // After an unsure press, "nothing was deleted" would be about this press only.
  return before !== "unsure" && NOTHING_DELETED.includes(body?.error) ? "kept" : "unsure";
}

/** @type {Record<Exclude<DeleteOutcome, "done">, string>} */
export const DELETE_WORDS = {
  "still-in": "Your account was deleted, but signing you out didn't work. Try again.",
  kept: "That didn't work. Nothing was deleted; try again.",
  ended: "You've been signed out, so this couldn't run. Sign in again to see whether your data is still there.",
  unsure: "Something went wrong, and it's not clear whether your account was deleted. Try again; doing it twice does no harm.",
};
