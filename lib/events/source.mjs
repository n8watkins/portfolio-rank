// How a browser tab arrived at the site, as one code from a closed list
// (lib/events/core.mjs SOURCES): worked out in the browser from the landing
// page's referrer and its utm_medium (lib/events/client.ts), so neither the
// referrer nor the landing address is ever sent. No Node imports: the browser
// bundle uses it.

/** The headers the browser's own requests carry its tab session id and arrival source in (lib/events/client.ts eventHeaders, lib/events/server.ts). */
export const SESSION_HEADER = "x-pr-session";
export const SOURCE_HEADER = "x-pr-source";

/** A tab session id: random, made in the browser, kept in that tab's sessionStorage only. */
export const SESSION_ID = /^[A-Za-z0-9_-]{16,64}$/;

const SOCIAL = ["t.co", "x.com", "twitter.com", "linkedin.com", "lnkd.in", "facebook.com", "reddit.com", "news.ycombinator.com", "bsky.app", "threads.net", "instagram.com", "youtube.com", "dev.to", "discord.com", "github.com"];

/**
 * direct | search | social | referral | email | internal | unknown.
 * @param {string | null | undefined} referrer document.referrer at landing
 * @param {{ host?: string, medium?: string | null }} [o] host: this site's own host; medium: the landing address's utm_medium
 */
export function sourceOf(referrer, { host = "", medium = "" } = {}) {
  if (/^e-?mail$|newsletter/i.test(String(medium ?? ""))) return "email";
  let ref;
  try {
    ref = referrer ? new URL(referrer) : null;
  } catch {
    return "unknown";
  }
  if (!ref) return "direct";
  const h = ref.hostname.replace(/^www\./, "").toLowerCase();
  if (host && h === String(host).replace(/^www\./, "").toLowerCase()) return "internal";
  if (/^mail\.|\.mail\.|^outlook\.live\.com$/.test(h)) return "email";
  if (/(^|\.)(google|bing|duckduckgo|yahoo|yandex|baidu|ecosia|brave|kagi|startpage|qwant)\./.test(h)) return "search";
  if (SOCIAL.some((d) => h === d || h.endsWith(`.${d}`)) || /^mastodon\./.test(h)) return "social";
  return "referral";
}
