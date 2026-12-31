// The one list of places where a site stands on somebody else's domain. The
// polish check (lib/inspect.ts) and the measured facts (pipeline/facts.mjs)
// both ask isFreeHost whether a person has a domain of their own, so they
// can not disagree. The health check (pipeline/health.mjs registrableDomain)
// and the cookie check (pipeline/cookie-check.mjs siteOf) use the same names
// to tell which part of a host is one person's.
//
// To add a host: put its name here, nothing else. tests/free-hosts.test.mjs
// tries every name in both checks.
//
// Not here, because they answer other questions: the hosts where a link is
// somebody's project (pipeline/portfolio-flags.mjs, pipeline/discovery/check.mjs)
// and the platforms whose addresses are never listed at all
// (pipeline/discovery/normalize.mjs PLATFORM_HOST).

/** Hosting places and site builders that give each site an address of its own under theirs: ana.vercel.app. */
export const FREE_HOSTS = [
  "amplifyapp.com",
  "antideploy.app",
  "azurestaticapps.net",
  "azurewebsites.net",
  "bearblog.dev",
  "bio.link",
  "bitbucket.io",
  "blogspot.com",
  "byethost31.com",
  "carrd.co",
  "chatgpt.site",
  "cloudfront.net",
  "codeberg.page",
  "deno.dev",
  "firebaseapp.com",
  "fly.dev",
  "framer.ai",
  "framer.app",
  "framer.website",
  "github.io",
  "gitlab.io",
  "glitch.me",
  "herokuapp.com",
  "kesug.com",
  "lovable.app",
  "my.site.com",
  "neocities.org",
  "netlify.app",
  "notion.site",
  "onrender.com",
  "pages.dev",
  "railway.app",
  "readthedocs.io",
  "repl.co",
  "replit.app",
  "run.app",
  "squarespace.com",
  "streamlit.app",
  "super.site",
  "surge.sh",
  "translate.goog",
  "up.railway.app",
  "vercel.app",
  "web.app",
  "webflow.io",
  "wikidot.com",
  "wixsite.com",
  "wordpress.com",
  "workers.dev",
  "xo.je",
];

/** Sites that give each person a page on their own address: dinq.me/ana. */
export const PAGE_HOSTS = ["crio.do", "dinq.me", "entry.fyi", "forkfolio.dev", "mylivecv.com", "txtnode.com"];

/**
 * Services that give away only a name (ana.is-a.dev); the site itself is
 * hosted wherever its owner likes. Each name is one person's, but these count
 * as an own domain, as they always have.
 */
export const FREE_NAMES = ["dev.ar", "dpdns.org", "duckdns.org", "eu.cc", "indevs.in", "is-a.dev", "is-cool.dev", "js.org", "qzz.io", "runs-on.dev"];

const NOT_OWN = [...FREE_HOSTS, ...PAGE_HOSTS];

/**
 * True when a site at `host` is not on a domain of its own.
 * @param {string | null | undefined} host a host name, with or without "www."
 */
export function isFreeHost(host) {
  const h = String(host ?? "").toLowerCase().replace(/\.$/, "");
  return NOT_OWN.some((name) => h === name || h.endsWith(`.${name}`));
}
