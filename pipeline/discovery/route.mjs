// Stage 4 of a discovery run (docs/DISCOVERY.md): where each kept site goes
// (owner, 2026-12-13: "discovery should just be automatic unless there's a
// question that it's a portfolio ... then it goes to me for review").
//
//   clearly a portfolio (confidence.mjs)  -> approved, decided by RULE_ACTOR;
//       pipeline/discovery/list.mjs lists it, AUTO_LIST_PER_DAY a day
//   anything with a question              -> review: a status_reviews row
//       (batch "discovery") on /admin/review with the reasons, at most
//       REVIEW_WAITING_MAX waiting at once; the rest stay pending for later
//   its verified owner removed it         -> dropped for good (owner_removed)
//   its owner's removal is only held      -> stays pending (he may cancel)
//   no evidence (an old row)              -> back to found, so the code
//       checks and filter look at it first
// A row added through /add (source "tools") is never routed: the nightly
// capture measures it and the owner's OK lists it (pipeline/added.mjs).
//
// The owner's decisions come back here too (syncReviewDecisions): a
// confirmed row is approved (decided by him), a rejected one dropped as not
// a portfolio, and a site left off first and confirmed later is approved
// after all. Trial sites (filter.mjs trialRules) follow the same rule and
// keep their tag. The grader hand-off this replaces never ran in production.
import { NOT_ADDED, queue, settle } from "../../lib/discovery/sites.mjs";
import { DISCOVERY_BATCH, ensureReviewSchema } from "../../lib/reviews/store.mjs";
import { ownerMarks } from "../../lib/ownership/same-site.mjs";
import { REVIEW_WAITING_MAX, confidence, signalsOf, unsureText } from "./confidence.mjs";
import { seen, seenKey } from "../../lib/discovery/sites.mjs";

/** Who cleared a site the rule found clearly a portfolio. */
export const RULE_ACTOR = "rule:discovery-clear";

/**
 * The second answers: sites the owner left off, a run dropped, and the owner then confirmed (Undo, "Add to the
 * list"). Read from the few review rows that carry an Undo, each site by its key: no index covers `dropped`, so
 * asking discovery_sites for them would read the whole seen-set. The drop cleared the name, the notes and the trial
 * tag, which the review row still has: they come back with it.
 */
async function confirmedAfterAll(db) {
  const rows = (
    await db.execute({
      sql: `SELECT url, decided_by, signals FROM status_reviews
            WHERE batch = ? AND status IN ('confirmed', 'auto_applied') AND undone_at IS NOT NULL`,
      args: [DISCOVERY_BATCH],
    })
  ).rows;
  const moves = [];
  for (const r of rows) {
    const site = await seen(db, String(r.url));
    if (site?.status !== "dropped" || site.reason !== "not_portfolio") continue;
    const { person, notes, trial } = JSON.parse(String(r.signals ?? "{}")).discovery ?? {};
    moves.push({
      key: seenKey(String(r.url)),
      status: "approved",
      decidedBy: r.decided_by == null ? "owner" : String(r.decided_by),
      name: person,
      notes: notes ?? {},
      trialRules: trial ?? [],
    });
  }
  return moves;
}

/**
 * The owner's decisions on discovery's review rows: confirmed (or applied)
 * -> approved, decided by him; rejected -> dropped as not a portfolio.
 * A site left off first and confirmed later is approved (confirmedAfterAll).
 * Returns { approved, rejected }.
 */
export async function syncReviewDecisions(db, { now = new Date() } = {}) {
  await ensureReviewSchema(db);
  const rows = (
    await db.execute({
      sql: `SELECT CAST(s.id AS TEXT) AS k, r.status, r.decided_by FROM discovery_sites s
            JOIN status_reviews r ON r.url = s.url AND r.batch = ?
            WHERE s.status = 'review' AND r.status IN ('confirmed', 'auto_applied', 'rejected')`,
      args: [DISCOVERY_BATCH],
    })
  ).rows;
  const out = { approved: 0, rejected: 0 };
  const moves = rows.map((r) => {
    if (String(r.status) === "rejected") {
      out.rejected++;
      return { key: String(r.k), status: "dropped", reason: "not_portfolio", decidedBy: r.decided_by == null ? "owner" : String(r.decided_by) };
    }
    out.approved++;
    return { key: String(r.k), status: "approved", decidedBy: r.decided_by == null ? "owner" : String(r.decided_by) };
  });
  const later = await confirmedAfterAll(db);
  out.approved += later.length;
  await settle(db, [...moves, ...later], { now });
  return out;
}

/** The status_reviews row for a site discovery was unsure about; none for one someone added since the queue was read. */
export function reviewRow(row, why, { now = new Date() } = {}) {
  const e = row.work?.evidence ?? {};
  const trial = row.work?.trialRules?.length ? row.work.trialRules : null;
  return {
    sql: `INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, reason, off_list, shot_key, verdicts, signals, created_at)
          SELECT ?, url, 'discovery_unsure', 'unlisted', 'relist', 0, ?, 1, NULL, '{}', ?, ? FROM discovery_sites WHERE id = ? AND ${NOT_ADDED}
          ON CONFLICT (batch, url) DO NOTHING`,
    args: [
      DISCOVERY_BATCH,
      `Not clearly a portfolio: ${unsureText(why)}.${trial ? ` Trial site (${trial.join(", ")}).` : ""}`,
      JSON.stringify({
        discovery: { why, field: row.work?.field ?? null, notes: row.work?.notes ?? {}, trial, title: e.title ?? null, person: e.person ?? null, source: row.source },
      }),
      now.toISOString(),
      BigInt(row.key),
    ],
  };
}

/** Every `pending` row but /add's, oldest first, `size` to a query (each carries its page's evidence). */
async function* pendingRows(db, size) {
  let page = [];
  do {
    page = await queue(db, "pending", size, { notSource: "tools", after: page.at(-1) });
    yield* page.filter((r) => r.url);
  } while (page.length === size);
}

/**
 * Routes every `pending` row, oldest first: thousands of unsure ones waiting for room in the
 * owner's review never hold up a clear one found after them. Returns counts:
 * { approved, review, waiting, rechecked, ownerRemoved, ownerHeld, decisions }.
 * @param {any} db
 * @param {{ now?: Date, pageSize?: number, waitingMax?: number, log?: (s: string) => void }} [o]
 */
export async function route(db, { now = new Date(), pageSize = 1000, waitingMax = REVIEW_WAITING_MAX, log = () => {} } = {}) {
  const out = { approved: 0, review: 0, waiting: 0, rechecked: 0, ownerRemoved: 0, ownerHeld: 0, why: {} };
  out.decisions = await syncReviewDecisions(db, { now });
  // A site its verified owner removed (under any spelling; lib/ownership/same-site.mjs) never comes
  // back through discovery: dropped for good. One whose removal is only held waits, pending.
  const marks = await ownerMarks(db, { fresh: true });
  const outcomes = [];
  const reviews = [];
  let waitingNow = Number(
    (await db.execute({ sql: "SELECT COUNT(*) AS n FROM status_reviews WHERE batch = ? AND status = 'pending'", args: [DISCOVERY_BATCH] })).rows[0]?.n ?? 0
  );
  for await (const row of pendingRows(db, pageSize)) {
    if (marks.isRemoved(row.url)) {
      outcomes.push({ key: row.key, status: "dropped", reason: "owner_removed" });
      out.ownerRemoved++;
      continue;
    }
    if (marks.isHeld(row.url)) {
      out.ownerHeld++;
      continue;
    }
    if (!row.work?.evidence) {
      outcomes.push({ key: row.key, status: "found" });
      out.rechecked++;
      continue;
    }
    const c = confidence(signalsOf(row.work.evidence, row.work));
    if (c.auto) {
      outcomes.push({ key: row.key, status: "approved", decidedBy: RULE_ACTOR });
      out.approved++;
      continue;
    }
    for (const w of c.why) out.why[w] = (out.why[w] ?? 0) + 1;
    if (waitingNow >= waitingMax) {
      out.waiting++;
      continue;
    }
    reviews.push(reviewRow(row, c.why, { now }));
    // The reasons go to the decision log (lib/discovery/sites.mjs decisionLog); the row keeps none.
    outcomes.push({ key: row.key, status: "review", reason: c.why.join(",") });
    waitingNow++;
    out.review++;
  }
  if (reviews.length) {
    await ensureReviewSchema(db);
    await db.batch(reviews, "write");
  }
  await settle(db, outcomes, { now });
  log(`route: ${out.approved} clear (approved), ${out.review} to the owner's review, ${out.waiting} unsure waiting for room`);
  return out;
}
