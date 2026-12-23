// The copies of a person's own pages that an audit's browser capture kept
// (../audit/artifacts.mjs), as downloads: listed by lib/account.mjs for the
// settings page, served by /api/presence/audit/shots.
import { isPresenceKey } from "../keys.mjs";

const hostOf = (url) => {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/**
 * The page copies a capture's manifest lists, by id ("page-copy-1" is the
 * scored site), as `{ id, label, key }`.
 */
export function manifestPages(manifest) {
  const pages = [manifest?.site, ...(manifest?.also ?? [])].filter((p) => isPresenceKey(p?.html));
  return new Map(
    pages.map((p, i) => {
      const id = `page-copy-${i + 1}`;
      const host = hostOf(p.url);
      return [id, { id, label: `Copy of the page${host ? `, ${host}` : ""}`, key: p.html }];
    })
  );
}
