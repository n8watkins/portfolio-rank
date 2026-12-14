// Sites PortfolioRank took off its list (data/excluded.json, the kinds in
// lib/removed-kinds.mjs), as "Add your portfolio" (/add, app/api/add) and the
// nightly capture of added sites (pipeline/added.mjs addedQueue) see them: an
// excluded site is never added or captured again through /add. Without this,
// an added site that is also excluded would be purged after 30 days
// (pipeline/roster.mjs purgeDelisted), captured again the next night, and
// purged again, every month. A dead or down site comes back by itself through
// the archive's own checks (pipeline/not-working.mjs). Pure: the entries are
// passed in, so the app (which imports the JSON) and the pipeline (which reads
// the file) share it.
import { listKey } from "../pipeline/list-key.mjs";

/** An entry's address: old entries are bare strings (pipeline/list-util.mjs excludedUrl). */
const urlOf = (e) => (typeof e === "string" ? e : e?.url);

/**
 * The exclusions by list key (pipeline/list-key.mjs, the key the purge matches on).
 * @param {unknown[]} entries data/excluded.json
 * @returns {Map<string, { url: string, kind: string | null, duplicateOf: string | null }>}
 */
export function exclusionIndex(entries) {
  const out = new Map();
  for (const e of Array.isArray(entries) ? entries : []) {
    const url = urlOf(e);
    if (typeof url !== "string" || !url) continue;
    const kind = typeof e === "object" && e && typeof e.kind === "string" ? e.kind : null;
    const duplicateOf = typeof e === "object" && e && typeof e.duplicate_of === "string" ? e.duplicate_of : null;
    out.set(listKey(url), { url, kind, duplicateOf });
  }
  return out;
}

/**
 * The exclusion of `url`, under any spelling with the same list key, or null.
 * @param {Map<string, { url: string, kind: string | null, duplicateOf: string | null }>} index exclusionIndex's answer
 * @param {string} url
 */
export function exclusionOf(index, url) {
  return index.get(listKey(url)) ?? null;
}

/** What /add says for an excluded site, by its kind (lib/removed-kinds.mjs). */
export function exclusionMessage(ex) {
  switch (ex?.kind) {
    case "down":
    case "dead":
      return "PortfolioRank took this site off its list because it stopped working. We keep checking it, and it comes back by itself once it works again.";
    case "duplicate":
      return ex.duplicateOf
        ? `This is another address of a portfolio already on PortfolioRank: ${ex.duplicateOf}.`
        : "This is another address of a portfolio already on PortfolioRank.";
    case "not_portfolio":
      return "PortfolioRank took this site off its list because it isn't a portfolio, so it can't be added again.";
    case "owner_request":
      return "The owner of this site asked for it to be removed from PortfolioRank, so it can't be added again.";
    default:
      return "PortfolioRank took this site off its list, so it can't be added again.";
  }
}
