// Sites for tests. The nightly jobs change data/*.json (sites come, go and
// move), so a test never names a listed site and never takes one by its place
// in the list. It asks here instead:
//
//   madeUpSites(n)       fixed, invented sites: for code that is given its
//                        sites (a pipeline step on a throwaway database);
//   rosterSites(n)       ordinary sites on the list as it is now: for a script
//                        that syncs its own throwaway database to the list
//                        first, and so drops a site that isn't on it;
//   listedSites(test)    the same for the running site, which only knows the
//                        list it was built with. Each test file gets its own,
//                        so no two files meet on one site's votes, claims or
//                        cached page;
//   listedPagesSite(test) the same for a <login>.github.io site.
//
// tests/listed-sites.test.mjs checks this and that tests keep to it.
import feed from "../../data/feed.json" with { type: "json" };

/** How many portfolios the site was built with. */
export const LISTED_COUNT = feed.length;

/** n invented sites, always the same: { name, url, tagline }. */
export function madeUpSites(n) {
  return Array.from({ length: n }, (_, i) => ({ name: `Person ${i}`, url: `https://person-${i}.example`, tagline: "Developer" }));
}

/**
 * An ordinary listing: a bare https address (no www, path, query, fragment or
 * port), not a GitHub Pages one (its owner's login alone proves it), and a
 * name of plain letters short enough for any layout. Tests of unusual
 * addresses or names bring their own.
 */
export function isOrdinary(p) {
  return /^https:\/\/(?!www\.)[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(p.url) && p.url.length <= 40 && !p.url.endsWith(".github.io") && /^[A-Za-z]+([ -][A-Za-z]+)*$/.test(p.name) && p.name.length <= 24;
}
/** A short tagline of plain words. */
export const hasPlainTagline = (p) => /^[A-Za-z]+([ -][A-Za-z]+)*$/.test(p.tagline ?? "") && p.tagline.length <= 40;

/** One entry per value of `of`, the first. */
function distinct(list, of) {
  const seen = new Set();
  return list.filter((p) => !seen.has(of(p)) && seen.add(of(p)));
}

/** How many ordinary sites each test file of the running site uses. The first gets the ones with a tagline. */
export const SITES_OF = {
  "profile-next-e2e": 5,
  "claim-panel-e2e": 8,
  "games-api": 23,
  "leaderboard-api": 4,
  "not-working-e2e": 1,
  "ownership-e2e": 3,
  "play-ui": 10,
  "polls-api": 2,
  "presence-profile-e2e": 1,
  "problem-reports-e2e": 4,
  // Three for each state of TOOLS_ENABLED.
  "profile-pages": 6,
  "psi-cache": 8,
  "recheck-notice": 1,
  "sitemap-pages": 2,
  "tiers-flag-off": 1,
  "tiers-on-e2e": 20,
  "tools-api": 2,
  "undo-ui": 8,
  "vote-integrity": 21,
  "claim-account-e2e": 4,
};
/** The test files that use one <login>.github.io site each. */
export const PAGES_SITE_OF = ["claim-panel-e2e", "events-e2e", "ownership-e2e"];

/** The ordinary sites of `list`, one per name, the ones with a plain tagline first. */
function ordinarySites(list) {
  const ordinary = distinct(list.filter(isOrdinary), (p) => p.name);
  return [...ordinary.filter(hasPlainTagline), ...ordinary.filter((p) => !hasPlainTagline(p))];
}
/** `n` of `pool` from `from` on, or an error that says what is wrong. */
function cut(pool, from, n, who) {
  if (pool.length < from + n) throw new Error(`data/feed.json has ${pool.length} ordinary sites, too few for ${who}: is the list cut short?`);
  return pool.slice(from, from + n);
}

/** @returns {{ name: string, url: string, tagline?: string }[]} */
export function rosterSites(n) {
  return cut(ordinarySites(feed), 0, n, `rosterSites(${n})`);
}

/** @returns {{ name: string, url: string, tagline?: string }[]} */
export function listedSites(test, list = feed) {
  const names = Object.keys(SITES_OF);
  const at = names.indexOf(test);
  if (at < 0) throw new Error(`tests/helpers/sites.mjs: add ${test} to SITES_OF`);
  const from = names.slice(0, at).reduce((n, name) => n + SITES_OF[name], 0);
  return cut(ordinarySites(list), from, SITES_OF[test], test);
}

/** A listed GitHub Pages site and the login that owns it: { url, login }. */
export function listedPagesSite(test, list = feed) {
  const at = PAGES_SITE_OF.indexOf(test);
  if (at < 0) throw new Error(`tests/helpers/sites.mjs: add ${test} to PAGES_SITE_OF`);
  const pages = distinct(list.map((p) => p.url.match(/^https:\/\/([a-z0-9][a-z0-9-]{0,38})\.github\.io$/)).filter(Boolean), (m) => m[1]);
  if (!pages[at]) throw new Error(`data/feed.json has ${pages.length} <login>.github.io sites, too few for ${test}: is the list cut short?`);
  return { url: pages[at][0], login: pages[at][1] };
}
