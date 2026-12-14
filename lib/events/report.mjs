// The owner's read-only summary of the measurement events
// (docs/COMMERCIALIZATION_PRD.md "Instrumentation"; scripts/events-report.mjs
// prints it). Every rate comes with its numerator, its denominator and the
// sample size, and a rate that follows a cohort over time (a claim, then a
// re-check) counts only cohorts old enough to have had the chance
// (MATURE_DAYS). People only: bots and internal traffic (the site's own
// checks, the owner's account) are counted apart, never mixed in.

/** Days a claim must be old before its follow-ups (a re-check, a fix) are counted. */
export const MATURE_DAYS = 7;
/** Below this sample size a rate is shown but marked as too few to read. */
export const MIN_SAMPLE = 20;

const DAY = 24 * 60 * 60 * 1000;
const iso = (t) => new Date(t).toISOString();

/** A rate: numerator, denominator, sample size (the denominator) and the share, null with nothing to divide. */
export const rate = (num, den) => ({ num, den, n: den, value: den ? num / den : null, few: den < MIN_SAMPLE });

async function one(db, sql, args) {
  const r = (await db.execute({ sql, args })).rows[0];
  return Number(r ? Object.values(r)[0] ?? 0 : 0);
}

const PEOPLE = "traffic = 'human'";

/**
 * Every rate over the events from `since` to `now`.
 * @param {*} db
 * @param {{ now?: Date, days?: number }} [o]
 */
export async function eventsReport(db, { now = new Date(), days = 30 } = {}) {
  const until = iso(now);
  const since = iso(now.getTime() - days * DAY);
  const mature = iso(now.getTime() - MATURE_DAYS * DAY);
  const W = `${PEOPLE} AND at >= ? AND at < ?`;
  const win = [since, until];

  const traffic = Object.fromEntries(
    (await db.execute({ sql: "SELECT traffic, COUNT(*) AS n FROM events WHERE at >= ? AND at < ? GROUP BY traffic", args: win })).rows.map((r) => [String(r.traffic), Number(r.n)])
  );
  const counts = Object.fromEntries(
    (await db.execute({ sql: `SELECT name, COUNT(*) AS n FROM events WHERE ${W} GROUP BY name ORDER BY name`, args: win })).rows.map((r) => [String(r.name), Number(r.n)])
  );

  // Arrival: of the tabs that saw the home page, how many followed a way in, and how many went on to do something.
  const homeTabs = await one(db, `SELECT COUNT(DISTINCT session) FROM events WHERE ${W} AND name = 'homepage_view' AND session IS NOT NULL`, win);
  const entryTabs = await one(
    db,
    `SELECT COUNT(DISTINCT session) FROM events WHERE ${W} AND name = 'entry_selected' AND session IN (SELECT session FROM events WHERE ${W} AND name = 'homepage_view')`,
    [...win, ...win]
  );
  const OUTCOMES = "('battle_completed', 'grade_started', 'portfolio_claimed')";
  const outcomeTabs = await one(
    db,
    `SELECT COUNT(DISTINCT session) FROM events WHERE ${W} AND name IN ${OUTCOMES} AND session IN (SELECT session FROM events WHERE ${W} AND name = 'homepage_view')`,
    [...win, ...win]
  );
  const bySource = (
    await db.execute({
      sql: `SELECT h.source AS source, COUNT(DISTINCT h.session) AS tabs,
              COUNT(DISTINCT CASE WHEN o.session IS NOT NULL THEN h.session END) AS acted
            FROM (SELECT DISTINCT session, COALESCE(source, 'unknown') AS source FROM events WHERE ${W} AND name = 'homepage_view' AND session IS NOT NULL) h
            LEFT JOIN (SELECT DISTINCT session FROM events WHERE ${W} AND name IN ${OUTCOMES}) o ON o.session = h.session
            GROUP BY h.source ORDER BY tabs DESC`,
      args: [...win, ...win],
    })
  ).rows.map((r) => ({ source: String(r.source), ...rate(Number(r.acted), Number(r.tabs)) }));
  const entries = (
    await db.execute({ sql: `SELECT stage, COUNT(*) AS n FROM events WHERE ${W} AND name = 'entry_selected' GROUP BY stage ORDER BY n DESC`, args: win })
  ).rows.map((r) => ({ entry: String(r.stage), n: Number(r.n) }));

  // The existing site: does a measurement finish, and does an owner act on it?
  const started = counts.grade_started ?? 0;
  const failReasons = (
    await db.execute({ sql: `SELECT reason, COUNT(*) AS n FROM events WHERE ${W} AND name = 'grade_failed' GROUP BY reason ORDER BY n DESC`, args: win })
  ).rows.map((r) => ({ reason: String(r.reason), n: Number(r.n) }));
  // Claims made in the window and at least MATURE_DAYS old: did their owners copy the prompt, re-check, fix, share?
  const cohort = `SELECT DISTINCT site FROM events WHERE ${PEOPLE} AND name = 'portfolio_claimed' AND at >= ? AND at < ? AND site IS NOT NULL`;
  const cohortArgs = [since, mature];
  const claimed = await one(db, `SELECT COUNT(*) FROM (${cohort})`, cohortArgs);
  const followed = (name) =>
    one(
      db,
      `SELECT COUNT(DISTINCT c.site) FROM events c JOIN events f ON f.site = c.site AND f.name = ? AND f.${PEOPLE} AND f.at >= c.at
       WHERE c.${PEOPLE} AND c.name = 'portfolio_claimed' AND c.at >= ? AND c.at < ?`,
      [name, ...cohortArgs]
    );
  const rechecked = await one(db, `SELECT COUNT(DISTINCT site) FROM events WHERE ${W} AND name = 'portfolio_rechecked'`, win);
  const fixedSites = await one(
    db,
    `SELECT COUNT(DISTINCT site) FROM events WHERE ${W} AND name = 'fix_verified' AND site IN (SELECT site FROM events WHERE ${W} AND name = 'portfolio_rechecked')`,
    [...win, ...win]
  );
  const fixes = (
    await db.execute({ sql: `SELECT reason, COUNT(*) AS n FROM events WHERE ${W} AND name = 'fix_verified' GROUP BY reason ORDER BY n DESC`, args: win })
  ).rows.map((r) => ({ check: String(r.reason), n: Number(r.n) }));

  // Votes: are more distinct people deciding face-offs?
  const voters = await one(db, `SELECT COUNT(DISTINCT actor) FROM events WHERE ${W} AND name = 'battle_completed' AND actor IS NOT NULL`, win);
  const battles = counts.battle_completed ?? 0;
  const official = await one(db, `SELECT COUNT(*) FROM events WHERE ${W} AND name = 'battle_completed' AND stage = 'official'`, win);
  const medianDecision = await one(
    db,
    `SELECT duration_ms FROM events WHERE ${W} AND name = 'battle_completed' AND duration_ms IS NOT NULL ORDER BY duration_ms
     LIMIT 1 OFFSET (SELECT COUNT(*) FROM events WHERE ${W} AND name = 'battle_completed' AND duration_ms IS NOT NULL) / 2`,
    [...win, ...win]
  );

  return {
    since,
    until,
    days,
    traffic,
    counts,
    arrival: {
      entryRate: rate(entryTabs, homeTabs),
      outcomeRate: rate(outcomeTabs, homeTabs),
      bySource,
      entries,
      signups: counts.signup_completed ?? 0,
    },
    site: {
      gradeCompleted: rate(counts.grade_completed ?? 0, started),
      gradeFailed: rate(counts.grade_failed ?? 0, started),
      failReasons,
      claimedCohort: { since, before: mature, sites: claimed },
      promptCopied: rate(await followed("fix_prompt_copied"), claimed),
      rechecked: rate(await followed("portfolio_rechecked"), claimed),
      fixVerified: rate(fixedSites, rechecked),
      reportShared: rate(await followed("report_shared"), claimed),
      fixes,
    },
    votes: {
      battles,
      voters,
      perVoter: voters ? battles / voters : null,
      official: rate(official, battles),
      medianDecisionMs: battles ? medianDecision : null,
    },
  };
}

const pct = (r) => (r.value == null ? "  -  " : `${(r.value * 100).toFixed(1).padStart(5)}%`);
const line = (label, r) => `  ${label.padEnd(44)} ${pct(r)}   ${String(r.num).padStart(6)} / ${String(r.den).padEnd(6)} n=${r.n}${r.few ? "  (too few to read)" : ""}`;

/** The report as plain text, one rate a line: share, numerator / denominator, sample size. */
export function formatReport(r) {
  const out = [];
  out.push(`PortfolioRank events, ${r.since.slice(0, 10)} to ${r.until.slice(0, 10)} (${r.days} days). People only.`);
  out.push(`Kept apart: ${r.traffic.bot ?? 0} bot events, ${r.traffic.internal ?? 0} internal; ${r.traffic.human ?? 0} from people.`);
  out.push("");
  out.push("Arrival (tabs that saw the home page)");
  out.push(line("followed a way in (entry_selected)", r.arrival.entryRate));
  out.push(line("went on to vote, add or claim", r.arrival.outcomeRate));
  for (const s of r.arrival.bySource) out.push(line(`  from ${s.source}: went on to act`, s));
  if (r.arrival.entries.length) out.push(`  ways in: ${r.arrival.entries.map((e) => `${e.entry} ${e.n}`).join(", ")}`);
  out.push(`  first sign-ins (signup_completed): ${r.arrival.signups}`);
  out.push("");
  out.push("Existing site");
  out.push(line("/add checks finished (grade_completed)", r.site.gradeCompleted));
  out.push(line("/add checks failed (grade_failed)", r.site.gradeFailed));
  if (r.site.failReasons.length) out.push(`  why: ${r.site.failReasons.map((f) => `${f.reason} ${f.n}`).join(", ")}`);
  out.push(`  claims from ${r.site.claimedCohort.since.slice(0, 10)} to ${r.site.claimedCohort.before.slice(0, 10)} (at least ${MATURE_DAYS} days old): ${r.site.claimedCohort.sites} sites`);
  out.push(line("claimed sites whose owner copied a fix prompt", r.site.promptCopied));
  out.push(line("claimed sites re-checked", r.site.rechecked));
  out.push(line("claimed sites whose report was shared", r.site.reportShared));
  out.push(line("re-checked sites with a fix verified", r.site.fixVerified));
  if (r.site.fixes.length) out.push(`  fixes: ${r.site.fixes.map((f) => `${f.check} ${f.n}`).join(", ")}`);
  out.push("");
  out.push("Votes");
  out.push(`  face-offs decided: ${r.votes.battles}, by ${r.votes.voters} distinct people${r.votes.perVoter == null ? "" : ` (${r.votes.perVoter.toFixed(1)} each)`}`);
  out.push(line("signed-in (official) face-offs", r.votes.official));
  if (r.votes.medianDecisionMs != null) out.push(`  median time to decide: ${(r.votes.medianDecisionMs / 1000).toFixed(1)} s`);
  out.push("  reason_submitted: not built (the face-off asks for no reason).");
  return out.join("\n");
}
