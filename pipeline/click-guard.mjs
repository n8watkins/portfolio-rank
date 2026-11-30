// The click guard (owner, 2026-11-29): to get past a splash gate, a dialog on
// top and a mode picker, the capture clicks buttons and presses keys on the
// site (./splash.mjs). Such a click must never send anything on the
// visitor's behalf: a dialog's main button can be a newsletter sign-up, a
// contact form or a vote. From just before each click until the pass that
// made it has waited out its effects, every request of the browser context
// that would send data is held back and answered locally, and what was held
// back is recorded (the capture stores it as meta.clickGuard).
//
// Held back, never sent:
//   - any request with a method other than GET, HEAD or OPTIONS (a form
//     posted, a fetch or XHR POST/PUT/PATCH/DELETE, a sendBeacon), from the
//     page, its frames, a popup or a service worker of the same context;
//   - a form submitted with method GET (its fields travel in the address):
//     the submit event is cancelled in the page, and form.submit() and
//     form.requestSubmit() on a GET form do nothing while the window is open.
//     A request cannot tell a GET form's load from a link's, so this is
//     done in the page, in every frame there when the window opens.
// Let through: every GET, HEAD and OPTIONS (pages, scripts, styles, images,
// fonts, a "Skip intro" link), and a form with method="dialog" (it closes a
// dialog and sends nothing).
//
// A held-back request is answered with an empty 204, not aborted: an abort
// writes "Failed to load resource" to the console, which the capture counts
// in its stored diagnostics (meta.consoleErrors), and a 204 to a form post
// keeps the page where it was. Nothing reaches the site's server either way.
//
// Only the click windows are guarded, never the whole visit: the site's own
// analytics beacons are POSTs whose answers can set the tracking cookies the
// cookie check reads (./cookie-check.mjs), and every held-back request would
// be missing from the request count and page weight (meta.requests, bytes).
// While a window is open the browser's HTTP cache is off (Playwright routing).
//
// Not covered: data a script sends over an open WebSocket, a GET whose
// address a script builds from a form's fields itself (fetch("/s?email=..."),
// indistinguishable from any other GET), and frames that appear after the
// window opened (their GET forms; their POSTs are still held back).

/** Methods that only read: everything else sends data. */
export const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/** At most this many distinct entries are kept (repeats are counted, not listed). */
export const MAX_BLOCKED = 10;
/** A click's label as stored, at most this long. */
const LABEL_MAX = 60;

/** A URL's host without www, "" for a bad one. Never the path or query: those can carry the data. */
const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};

// The page side: installed in each frame when a window opens, removed when it closes.
const KEY = "__portfolioRankClickGuard";

/** In the browser: cancel GET form submissions until uninstalled; returns false when already installed. */
function installFormGuard(key) {
  if (window[key]) return false;
  const held = [];
  const methodOf = (form, submitter) => String(submitter?.getAttribute?.("formmethod") || form.getAttribute("method") || "get").toLowerCase();
  const actionOf = (form, submitter) => {
    try {
      return new URL(submitter?.getAttribute?.("formaction") || form.getAttribute("action") || location.href, location.href).href;
    } catch {
      return location.href;
    }
  };
  const onSubmit = (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    // A POST is held back on the wire, by the route; "dialog" sends nothing.
    if (methodOf(form, e.submitter) !== "get") return;
    // Cancelled here, before the site's own handlers. One that cancels it too (and sends with
    // fetch, which the route sees) would not have loaded the address: then nothing is recorded.
    const action = actionOf(form, e.submitter);
    let bySite = false;
    const cancel = e.preventDefault.bind(e);
    e.preventDefault = () => {
      bySite = true;
      cancel();
    };
    cancel();
    setTimeout(() => {
      if (!bySite) held.push(action);
    }, 0);
  };
  // form.submit() fires no submit event: a GET form's is held back here. requestSubmit() fires one (above).
  const proto = HTMLFormElement.prototype;
  const submit = proto.submit;
  proto.submit = function () {
    if (methodOf(this, null) === "get") return void held.push(actionOf(this, null));
    return submit.call(this);
  };
  window.addEventListener("submit", onSubmit, true);
  Object.defineProperty(window, key, {
    configurable: true,
    enumerable: false,
    value: {
      held,
      remove() {
        window.removeEventListener("submit", onSubmit, true);
        proto.submit = submit;
        delete window[key];
        return held;
      },
    },
  });
  return true;
}

/** In the browser: remove the form guard; the GET form actions it held back. */
function removeFormGuard(key) {
  return window[key]?.remove() ?? [];
}

/** How long the page side may take to install or report, so a busy page never holds up the capture. */
const PAGE_SIDE_MS = 2000;
const within = (p, ms, fallback) => {
  let timer;
  return Promise.race([p.catch(() => fallback), new Promise((r) => (timer = setTimeout(() => r(fallback), ms)))]).finally(() => clearTimeout(timer));
};

/**
 * A click guard for one visit's page. `during(label, fn)` runs fn with the
 * guard on; `blocked` is the record ({ after, method, host, n? }[], at most
 * MAX_BLOCKED entries, repeats counted in n), never a request's path, query
 * or body. The guard itself never throws and never fails the click: a frame
 * it cannot reach goes without the form part.
 * @param {import("playwright").Page} page
 */
export function clickGuard(page) {
  const blocked = [];
  let label = null;
  const record = (method, url) => {
    const entry = { after: label ?? "", method, host: hostOf(url) };
    const same = blocked.find((b) => b.after === entry.after && b.method === entry.method && b.host === entry.host);
    if (same) same.n = (same.n ?? 1) + 1;
    else if (blocked.length < MAX_BLOCKED) blocked.push(entry);
  };
  const handler = (route) => {
    const req = route.request();
    const method = req.method().toUpperCase();
    if (READ_METHODS.has(method)) return route.fallback().catch(() => {});
    record(method, req.url());
    return route.fulfill({ status: 204, body: "" }).catch(() => {});
  };
  const ctx = () => {
    try {
      return page.context();
    } catch {
      return null;
    }
  };
  const frames = () => {
    try {
      return page.frames();
    } catch {
      return [];
    }
  };

  return {
    blocked,
    /**
     * Runs fn (the click and the wait for its effects) with the guard on.
     * @template T
     * @param {string} what the click's label ("Skip intro", "Escape")
     * @param {() => Promise<T>} fn
     * @returns {Promise<T>}
     */
    async during(what, fn) {
      if (label !== null) return fn(); // already inside a window
      label = String(what ?? "").replace(/\s+/g, " ").trim().slice(0, LABEL_MAX);
      const c = ctx();
      const routed = c ? await c.route("**/*", handler).then(() => true, () => false) : false;
      const guarded = await Promise.all(frames().map((f) => within(f.evaluate(installFormGuard, KEY).then(() => f), PAGE_SIDE_MS, null)));
      try {
        return await fn();
      } finally {
        const held = await Promise.all(guarded.filter(Boolean).map((f) => within(f.evaluate(removeFormGuard, KEY), PAGE_SIDE_MS, [])));
        for (const action of held.flat()) record("GET", action);
        if (routed) await c.unroute("**/*", handler).catch(() => {});
        label = null;
      }
    },
  };
}

/** The guard's record for the capture's meta, or null when nothing was held back. */
export function clickGuardNote(...guards) {
  const all = [];
  for (const g of guards) for (const b of g?.blocked ?? []) if (all.length < MAX_BLOCKED) all.push({ ...b });
  return all.length ? all : null;
}
