// The discovery trial (owner, 2026-12-13): sites kept only because of the
// wider rules of that day (a field that is not software, a work link that is
// not GitHub) carry a tag on their discovery_sites row (trial, trial_rules;
// lib/discovery/sites.mjs) "so we can compare the portfolios from these
// instances ... a trial for the data that we can clean up later".
//
// The tag stays in the database only: never on a public page, the share card
// or the public data files. Two readers:
//   scripts/discovery-trial-report.mjs   trial sites against regular ones
//   scripts/discovery-trial-cleanup.mjs  unlists them, reversibly
import { TRIAL } from "./sites.mjs";

/** The field rule of a trial site's rules ("field:video" -> "video"), or "software" when its trial was only the work link. */
export function trialField(rules) {
  const f = (rules ?? []).find((r) => String(r).startsWith("field:"));
  return f ? String(f).slice(6) : "software";
}

/**
 * Every trial site with what it is now: its address, discovery status,
 * rules and field, and whether the site has a portfolios row (listed on the
 * site). `field` keeps only that field's.
 * @param {any} db
 * @param {{ field?: string | null, trial?: string }} [o]
 */
export async function trialSites(db, { field = null, trial = TRIAL } = {}) {
  const r = await db.execute({
    sql: `SELECT CAST(s.id AS TEXT) AS k, s.url, s.status, s.trial_rules, s.listed_at, s.name,
                 (SELECT p.url FROM portfolios p WHERE p.url = s.url) AS portfolio
          FROM discovery_sites s WHERE s.trial = ? AND s.url IS NOT NULL ORDER BY s.first_seen, s.id`,
    args: [trial],
  });
  return r.rows
    .map((row) => {
      const rules = row.trial_rules == null ? [] : JSON.parse(String(row.trial_rules));
      return {
        key: String(row.k),
        url: String(row.url),
        status: String(row.status),
        rules,
        field: trialField(rules),
        listedAt: row.listed_at == null ? null : String(row.listed_at),
        onSite: row.portfolio != null,
      };
    })
    .filter((s) => !field || s.field === field);
}
