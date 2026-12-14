import { SESSION_HEADER, SOURCE_HEADER, sourceOf } from "./source.mjs";

// The browser's side of the measurement events (lib/events/core.mjs).
//
// A tab gets a random session id and its arrival source (lib/events/source.mjs,
// worked out once, when the tab lands) in sessionStorage: both end with the
// tab, no cookie is set, and nothing ties one tab to another. track() sends
// one of the few events the server can't see (POST /api/events, which hashes
// the ids); eventHeaders() lets the site's own requests (a vote, a claim, an
// add, a re-check) carry the same two values, so the server's events can say
// which arrival led to them.
//
// A browser that asks not to be tracked (Global Privacy Control or Do Not
// Track) sends neither: its actions are still counted by the server, without
// a tab session or a source.

const KEY = "pr_events";

type TabState = { s: string; src: string };

function optedOut(): boolean {
  if (typeof navigator === "undefined") return true;
  const n = navigator as Navigator & { globalPrivacyControl?: boolean };
  return n.globalPrivacyControl === true || n.doNotTrack === "1";
}

function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** This tab's session id and arrival source, made on the first call (call it as the tab lands: components/EventSession.tsx). */
export function tabState(): TabState | null {
  if (typeof window === "undefined" || optedOut()) return null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as TabState | null;
    if (saved && typeof saved.s === "string" && typeof saved.src === "string") return saved;
    const medium = new URLSearchParams(location.search).get("utm_medium");
    const fresh = { s: randomId(), src: sourceOf(document.referrer, { host: location.host, medium }) };
    sessionStorage.setItem(KEY, JSON.stringify(fresh));
    return fresh;
  } catch {
    // Storage blocked: no session, no source.
    return null;
  }
}

/** Headers for the site's own API calls: the tab session and arrival source, or none. */
export function eventHeaders(): Record<string, string> {
  const t = tabState();
  return t ? { [SESSION_HEADER]: t.s, [SOURCE_HEADER]: t.src } : {};
}

type ClientEvent = "homepage_view" | "entry_selected" | "fix_prompt_copied" | "report_shared";

/** Sends one browser event (lib/events/intake.mjs says what it may carry). Fire and forget. */
export function track(name: ClientEvent, fields: { stage?: string; site?: string; durationMs?: number } = {}): void {
  const t = tabState();
  if (!t) return;
  try {
    void fetch("/api/events", {
      method: "POST",
      keepalive: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, id: randomId(), session: t.s, source: t.src, ...fields }),
    }).catch(() => {});
  } catch {
    // Never let measuring break the page.
  }
}
