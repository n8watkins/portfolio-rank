// The profile's report (app/p/[slug], round six of the
// owner's preview): what code measured about a portfolio. "Ways to improve"
// at the top, each said once, then a section per area that shows what was
// measured without repeating the sentence: First five seconds, Basics,
// Projects, Speed, Design. Pure: no request, no model. Only what the product
// measures today is here, from the same saved checks the automated checks
// read (lib/tiers-store.mjs checkSources):
//
//   inspect   the polish fetch (cache inspect:<url>, app/api/inspect): share
//             image, search description, HTTPS and own domain, resume,
//             contact, GitHub, footer year
//   facts     the capture's measured facts (portfolios.facts, pipeline/facts.mjs):
//             resume, GitHub, contact, project links, footer year, site builder,
//             the cookie check's reading (facts.privacy, lib/cookie-check.mjs),
//             the first five seconds (facts.first_five, pipeline/first-five.mjs)
//             and the design reading (facts.design, pipeline/design.mjs)
//   psi       the stored Lighthouse result of each device (cache psi:<url> and
//             psi-desktop:<url>, lib/psi-runs.mjs): the four scores, the five
//             timings, the failing audits with a plain fix (`fixes`,
//             lib/psi-fixes.mjs) and the page's weight
//
// No score and no points: a presence check reads yes or no, a measured thing
// shows its number. A fact nobody measured is left out, never shown as a
// placeholder, and a section with nothing measured is left out with it.
//
// Adding a section: write a builder (below) that returns
//   { id, name, kind, data, ways: [{ id, title, detail, prompt, count?, scores? }] }
// and add it to SECTION_BUILDERS; the page draws it with the body for its
// `kind` (components/profile-next/ProfileNext.tsx SectionBody). Each way is
// one recommendation: a `title` that is a short command with no full stop, a
// `detail` that is one full sentence, and the `prompt` paragraph for an AI
// coding tool. A section's pill counts its ways (`count` when one card stands
// for several things, as the Lighthouse scores do).
//
// The rule that keeps the page honest: whatever a section draws in red is one
// of its ways, so a red mark never sits under "All good".
//
// When something was measured is the time its row was saved: the cache
// table's `at` for the polish check and Lighthouse (lib/cache.ts; the saved
// value itself carries no time), and the facts' own `measured_at`.
import { MIN_PROJECT_LINKS, newProjectRule, projectLinksPass, projectLinksText } from "../../pipeline/facts.mjs";
import { STALE_FOOTER_YEARS } from "../../pipeline/rubric.mjs";
import { cookieCheckView, cookieReading } from "../cookie-check.mjs";
import { animationKinds, isDarkHex } from "../../pipeline/design.mjs";
import { methodSentence } from "../psi-runs.mjs";
import { fixPrompt } from "./prompt.mjs";

export { fixPrompt };

/**
 * One recommendation. `section` is the section it belongs to; `count` how many things it stands for (1 unless given).
 * @typedef {{ id: string, section: string, title: string, detail: string, prompt: string, count?: number, scores?: { label: string, value: number, st: string }[] }} Way
 * @typedef {{ id: string, name: string, kind: string, data: Record<string, any>, fixes: number }} Section
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * A share image's address as a page can show it: og:image resolved against the page it was read on (sites often
 * write "/meta.png"), and only over https. Null when it is missing, not a web address, or plain http.
 */
export function shareImageUrl(ogImage, pageUrl) {
  if (typeof ogImage !== "string" || !ogImage.trim()) return null;
  try {
    const u = new URL(ogImage.trim(), typeof pageUrl === "string" && pageUrl ? pageUrl : undefined);
    return u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

/** "23 Nov 2026" for an ISO time or a ms timestamp (UTC), or null. */
export function dayOf(t) {
  const ms = typeof t === "number" ? t : Date.parse(String(t ?? ""));
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return String(url ?? "");
  }
};

/** The first boolean among the values, or null. */
const bool = (...vs) => {
  for (const v of vs) if (typeof v === "boolean") return v;
  return null;
};

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const num = (v) => Number(v) || 0;
/** "A", "A and B", "A, B and C". */
const joined = (xs) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const NUMBER_WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
/** "two" for 2 (up to ten), else the digits. */
const numberWord = (n) => NUMBER_WORDS[n] ?? String(n);
const capital = (s) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

/** Failures first, then what needs a look, then what is only information, then passes (a stable sort keeps the rest in order). */
const ST_ORDER = { no: 0, warn: 1, info: 2, yes: 3 };
export const failuresFirst = (items) => [...items].sort((a, b) => (ST_ORDER[a.st] ?? 2) - (ST_ORDER[b.st] ?? 2));

/** PageSpeed Insights for an address on a device: where "Run it yourself" goes. */
export const pageSpeedUrl = (url, device = "mobile") => `https://pagespeed.web.dev/analysis?url=${encodeURIComponent(url)}&form_factor=${device === "desktop" ? "desktop" : "mobile"}`;

/** A Lighthouse score's state: 90 and up is good, 50 to 89 needs work, under 50 is poor. */
export const scoreState = (n) => (n >= 90 ? "yes" : n >= 50 ? "warn" : "no");

// ---------------------------------------------------------------- First five seconds

/** The main content counts as loaded in time when it appeared within this many milliseconds. */
export const MAIN_BY_MS = 5000;

/** A stored Lighthouse result's Largest Contentful Paint in seconds (one decimal), or null. */
export function lcpSeconds(result) {
  if (result?.ok !== true || !Array.isArray(result.metrics)) return null;
  const m = result.metrics.find((x) => x?.id === "largest-contentful-paint");
  if (!m) return null;
  if (isNum(m.numeric)) return Math.round(m.numeric / 100) / 10;
  const s = /^([\d.]+)\s*s$/.exec(String(m.value ?? "").trim());
  return s ? Number(s[1]) : null;
}

/**
 * The conditions a view was read under, as chips, from the capture's own
 * record of what it applied (`applied`: "412x823 at 1.75x; 562.5 ms latency,
 * 1474.56 Kbps down, 675 Kbps up; CPU 4x slower", pipeline/first-five.mjs);
 * what the capture is set to when a view carries no record.
 */
export function conditionChips(device, applied) {
  const text = String(applied ?? "");
  const size = /(\d{3,4})x(\d{3,4})/.exec(text);
  const latency = /([\d.]+) ms latency/.exec(text);
  const down = /([\d.]+) Kbps down/.exec(text);
  const cpu = /CPU ([\d.]+)x slower/.exec(text);
  if (device === "desktop") {
    const out = [{ icon: "screen", text: size ? `${size[1]} × ${size[2]}` : "1440 × 900" }];
    if (latency || down) out.push({ icon: "net", text: `${down ? `${(Number(down[1]) / 1000).toFixed(1)} Mbps` : "Slowed"}${latency ? ` with ${Math.round(Number(latency[1]))} ms latency` : ""}` });
    else out.push({ icon: "net", text: "Full speed" });
    if (cpu) out.push({ icon: "cpu", text: `CPU ${cpu[1]}× slower` });
    return out;
  }
  const measured = Boolean(latency || down || cpu);
  return [
    { icon: "screen", text: size ? `${size[1]} × ${size[2]}` : "412 × 823" },
    {
      icon: "net",
      text: measured && !latency && !down ? "Full speed" : `Slow 4G at ${down ? (Number(down[1]) / 1000).toFixed(1) : "1.5"} Mbps with ${latency ? Math.round(Number(latency[1])) : 563} ms latency`,
    },
    ...(measured && !cpu ? [] : [{ icon: "cpu", text: `CPU ${cpu ? cpu[1] : "4"}× slower` }]),
  ];
}

/**
 * A picture of the first five seconds the capture stored (`{ file: "<v>/five-*.avif", atMs, blank? }`), as an
 * address under `base`, or null. `blank`: the screen was one flat colour, nothing painted on it yet. A screen
 * that had been given nothing to show at all is stored with no file (`{ blank: true, atMs }`): it has no
 * address (`src` null), and the card draws an empty screen for it.
 */
function pictureOf(picture, base) {
  if (!picture || typeof picture !== "object") return null;
  const atMs = isNum(picture.atMs) ? picture.atMs : null;
  if (picture.blank === true && picture.file == null && !picture.error && !picture.notStored) return { src: null, atMs, blank: true };
  const file = String(picture.file ?? "");
  if (!base || !/^[\w.-]+\/five-[\w.-]+\.avif$/.test(file) || file.includes("..")) return null;
  return { src: `${String(base).replace(/\/+$/, "")}/${file}`, atMs, blank: picture.blank === true };
}

/**
 * A view's pictures for its card: the first screen at five seconds, then the
 * moment its main content appeared. One picture when the main content was
 * already showing at five seconds (the capture stores one file for both
 * moments, main.sameAsAt5), never the same picture twice. A blank screen is
 * said in the label, so an empty frame is not taken for a picture that failed
 * to load. The main picture is labelled with the time the card's "Main
 * content loaded by 5 s" row gives (`mainMs`, the capture's own reading), so
 * the two never read as two different times; the picture's own time is used
 * only when there is no such reading.
 */
function firstFivePictures({ device, at5, main, mainMs }) {
  const same = Boolean(at5 && main && at5.src === main.src && (at5.src || main.blank));
  const at = mainMs ?? main?.atMs ?? null;
  return [
    at5 && {
      src: at5.src,
      label: at5.blank ? "At 5 s: blank screen" : same ? "At 5 s, main content showing" : "At 5 s",
      alt: at5.blank ? `The first screen on ${device} five seconds in: still blank.` : `The first screen on ${device} five seconds in.`,
    },
    main && !same && { src: main.src, label: at != null ? `Main content, at ${secondsText(at)}` : "Main content", alt: `The first screen on ${device} when its main content appeared.` },
  ].filter(Boolean);
}

const secondsText = (ms) => `${(Math.round(ms / 100) / 10).toFixed(1)} s`;

/** What each check of the first screen is called. */
const FIRST_FIVE_CHECKS = {
  name: { label: "Name on screen" },
  way: { label: "Contact or work link on screen" },
  real: { label: "Real page showing (not a loader or intro)" },
  main: { label: "Main content loaded by 5 s" },
};

/** The one sentence under a device's recommendation: what was missing at five seconds, in plain words. */
function firstFiveDetail(missing, ms) {
  const real = missing.includes("real");
  const main = missing.includes("main");
  const parts = [];
  if (missing.includes("name")) parts.push("your name");
  if (missing.includes("way")) parts.push("a contact or work link");
  if (main) parts.push("the main content");
  else if (real) parts.push("the real page");
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  const tail = real ? "; it was still loading or on an intro" : main && ms != null ? `; it appeared after ${secondsText(ms)}` : "";
  return `At five seconds ${list} ${parts.length > 1 ? "were" : "was"} not on screen yet${tail}.`;
}

/** The prompt for a device's recommendation: every missing item in full. */
function firstFivePrompt(device, missing, v, ms) {
  const steps = {
    name: `The first screen does not show my name (${v?.at5?.biggest ? `the biggest text there is "${v.at5.biggest}"` : "nothing readable shows there yet"}). Put my name near the top of the hero so it shows without scrolling.`,
    way: "The first screen has no link or button to reach me or to see my work. Add one to the hero or the menu, visible without scrolling.",
    real: "The first screen is still on an intro or still loading. Show the real page within the first second or two, or remove the intro.",
    main: `The largest element of the first screen appeared after ${ms != null ? secondsText(ms) : "more than 5 s"}. Make the hero text or image part of the first HTML, do not lazy-load it, and cut what blocks the first paint.`,
  };
  return `Speed up the first five seconds on ${device}. Five seconds after the page starts loading on ${device}, the first screen is missing things a visitor needs. ${missing.map((id, i) => `${i + 1}. ${steps[id]}`).join(" ")} Done when all of it shows on the first screen within five seconds on ${device}.`;
}

/**
 * The first five seconds (facts.first_five, pipeline/first-five.mjs): what the
 * first screen shows five seconds after the page starts loading, a card for
 * Mobile and one for Desktop, each with the conditions it was read under, the
 * biggest text on the screen and four checks. "Main content loaded by 5 s" is
 * the capture's own reading (`main.lcpMs`) when it has one, else the stored
 * Lighthouse result's Largest Contentful Paint of that device, and the card
 * says which. The pictures show when the capture stored them. A device with a
 * failing check is one recommendation (so the section's "N to fix" counts devices). Null when
 * neither view was read.
 */
function firstFiveSection({ facts, firstFive, psi, psiDesktop, picturesBase }) {
  const ff = firstFive ?? facts?.first_five ?? null;
  const read = (v) => (v?.state === "measured" && v.at5 && typeof v.at5 === "object" ? v : null);
  const measured = { mobile: read(ff?.mobile), desktop: read(ff?.desktop) };
  if (!measured.mobile && !measured.desktop) return null;
  const lighthouse = { mobile: lcpSeconds(psi), desktop: lcpSeconds(psiDesktop) };

  const views = [];
  /** check id -> [{ device, view, ms }] for each device where it fails. */
  const failed = { name: [], way: [], real: [], main: [] };
  for (const device of ["mobile", "desktop"]) {
    const v = measured[device];
    if (!v) continue;
    const yn = (id, good) => ({ id, label: FIRST_FIVE_CHECKS[id].label, st: good ? "yes" : "no", value: good ? "Yes" : "No" });
    const checks = [yn("name", Boolean(v.at5.nameHit)), yn("way", Boolean(v.at5.way)), yn("real", v.intro !== true)];
    const own = isNum(v.main?.lcpMs) ? v.main.lcpMs : null;
    const ms = own ?? (lighthouse[device] != null ? lighthouse[device] * 1000 : null);
    let source = null;
    if (ms != null) {
      const good = ms <= MAIN_BY_MS;
      source = own != null ? "capture" : "lighthouse";
      checks.push({ id: "main", label: FIRST_FIVE_CHECKS.main.label, st: good ? "yes" : "no", value: secondsText(ms) });
    }
    for (const c of checks) if (c.st === "no") failed[c.id].push({ device, view: v, ms });
    const pictures = firstFivePictures({ device, at5: pictureOf(v.at5.picture, picturesBase), main: pictureOf(v.main?.picture, picturesBase), mainMs: own });
    views.push({
      id: device,
      name: device === "mobile" ? "Mobile" : "Desktop",
      chips: conditionChips(device, v.applied),
      says: v.at5.biggest ? String(v.at5.biggest) : null,
      checks: failuresFirst(checks),
      pictures,
      note: source === "lighthouse" ? "The main content time is Lighthouse's, for now." : null,
    });
  }
  const why = (label, v) => (v?.state === "not-measured" ? `${label} was not measured: ${String(v.reason ?? "it could not be read").replace(/\.$/, "")}.` : null);
  const notes = [why("Mobile", ff?.mobile), why("Desktop", ff?.desktop)].filter(Boolean);

  // One recommendation per device that fails anything, so "N to fix" counts those cards (each is one).
  const ways = [];
  for (const device of ["mobile", "desktop"]) {
    const missing = ["name", "way", "real", "main"].filter((id) => failed[id].some((f) => f.device === device));
    if (!missing.length) continue;
    const v = measured[device];
    const ms = failed.main.find((f) => f.device === device)?.ms ?? null;
    ways.push({
      id: `first5-${device}`,
      title: `Slow first five seconds on ${device}`,
      detail: firstFiveDetail(missing, ms),
      prompt: firstFivePrompt(device, missing, v, ms),
    });
  }
  const times = [measured.mobile?.at, measured.desktop?.at].map((t) => Date.parse(String(t ?? ""))).filter(Number.isFinite);
  return {
    id: "first5",
    name: "First five seconds",
    kind: "first5",
    data: { views, notes, measuredAt: times.length ? Math.max(...times) : null },
    ways,
  };
}

// ---------------------------------------------------------------- Basics

// The tile for each thing the cookie check can show (lib/cookie-check.mjs cookieCheckView `kind`). Only the
// site's own tracking that started before a choice is a fault; a site that asks first reads as a yes; an
// embed's, a widget's or an ad's cookies, and a consent tool that showed no banner, are information.
const TRACKING_TILE = {
  none: ["No tracking", "yes"],
  asks: ["Asks before tracking", "yes"],
  "sets-cookies": ["Tracks before asking", "no"],
  tracks: ["Tracks before asking", "no"],
  "region-only": ["Tracks without asking", "info"],
  "tool-no-banner": ["No tracking seen", "info"],
  embed: ["Cookies from an embed", "info"],
  widget: ["Cookies from a widget", "info"],
  ad: ["Tracking from an ad", "info"],
  "ad-cookies": ["Advertising cookies", "info"],
};

const REGION_NAMES = { US: "the United States", EU: "the European Union", UK: "the United Kingdom" };

/**
 * Exactly what the cookie check saw, as rows for the Basics section: which
 * tracker set which cookie (or sent data where), that it was before any
 * click, when and from where we visited, and what the page showed about
 * cookies. From the stored reading (pipeline/cookie-check.mjs makeReading).
 */
function trackingRows(facts, view) {
  const r = cookieReading(facts);
  if (!r) return [];
  const rows = [];
  const vendors = Array.isArray(r.vendors) ? r.vendors : [];
  for (const vendor of vendors) {
    const cookies = [...new Set((r.own_cookies ?? []).filter((c) => c?.vendor === vendor).map((c) => String(c.name)))];
    const hosts = [...new Set((r.beacons ?? []).filter((b) => b?.vendor === vendor).map((b) => String(b.host)))];
    const did = [cookies.length ? `set ${cookies.length === 1 ? "the cookie" : "the cookies"} ${joined(cookies.slice(0, 6))}` : "", hosts.length ? `sent data to ${joined(hosts.slice(0, 3))}` : ""].filter(Boolean);
    rows.push({ k: vendor, v: did.length ? `${capital(did.join(" and "))}.` : "Ran on the page." });
  }
  rows.push({ k: "When", v: "As the page loaded, before any click." });
  const day = dayOf(r.at);
  const region = REGION_NAMES[r.region ?? view.region] ?? r.region ?? view.region;
  rows.push({ k: "Our visit", v: `${day ? `${day}, from` : "From"} ${region}.` });
  const strict = r.banner === true;
  rows.push({
    k: "Cookie banner",
    v: strict
      ? "Shown, but the tracking had already started."
      : r.state === "with-notice" && r.notice_decision === true
        ? "A message about cookies was on the page, but the tracking had already started."
        : "None offering a choice was found.",
  });
  return rows;
}

/**
 * The tracking tile, from the capture's cookie check: a reading taken on
 * arrival, before anything was clicked, on a visit from the United States.
 * Null when the site has no reading (never a placeholder). The owner's rule
 * (2026-11-25): tracking is not a fault, tracking before asking is. The words
 * are the cookie check's own, stated as what was observed on that visit;
 * nothing here says a law was broken.
 */
function trackingTile(facts) {
  const view = cookieCheckView(facts);
  const tile = TRACKING_TILE[view.kind];
  if (view.level === "not-measured" || !tile) return null;
  const item = { id: "tracking", icon: "cookie", label: tile[0], st: tile[1] };
  if (view.level !== "fix") {
    // What is only information keeps the cookie check's own sentence as its detail; a pass needs none.
    const said = view.level === "pass" ? null : [view.sentence, ...view.notes.map((n) => n.sentence)].join(" ");
    return { item: { ...item, detail: said ? { title: view.title, text: said, rows: [] } : null }, way: null };
  }
  const notes = view.notes.map((n) => n.sentence).join(" ");
  return {
    item: { ...item, detail: { title: view.title, text: notes || null, rows: trackingRows(facts, view) } },
    way: {
      id: "tracking",
      title: "Ask before tracking visitors",
      detail: view.recommendation,
      prompt: `Ask before tracking visitors. ${view.sentence} ${view.recommendation} Done when no tracker runs and no tracking cookie is set until the visitor has agreed.`,
    },
  };
}

/**
 * The presence checks as tiles: each { id, icon, label, st, detail? }, `st`
 * "yes" or "no" ("info" for a fact that is not a fault), failures first. The
 * share image is not a tile: it is one card with the picture in it (`share`).
 * GitHub is a button in the hero when found, so it is a tile only when it is
 * missing. The page's language is not checked: a portfolio in any language is
 * fine (owner, round six).
 */
function basicsSection({ inspect, facts, now }) {
  const ins = inspect?.ok === true ? inspect : null;
  const tiles = [];
  const ways = [];
  const add = (tile, way) => {
    tiles.push(tile);
    if (way) ways.push(way);
  };

  const github = bool(facts?.github, ins ? Boolean(ins.githubUrl || ins.hasGithubLink) : null);
  if (github === false)
    add(
      { id: "github", icon: "github", label: "GitHub", st: "no" },
      {
        id: "github",
        title: "Link your GitHub profile from the home page",
        detail: "No link to a GitHub profile was found on the home page.",
        prompt: "Link my GitHub profile. No link to a GitHub profile (github.com/<user>) was found on the home page. Add one in the navigation or the footer. Done when it is on the home page.",
      },
    );

  const resume = bool(facts?.resume, ins?.hasResume);
  if (resume != null)
    add(
      { id: "resume", icon: "resume", label: "Resume", st: resume ? "yes" : "no" },
      resume
        ? null
        : {
            id: "resume",
            title: "Link your resume from the home page",
            detail: "No link to a resume or CV was found on the home page.",
            prompt: "Link my resume. No link to a resume or CV was found on the home page. Add one in the navigation or the hero, to a PDF or a page. Done when a link whose text or address says resume or CV is on the home page.",
          },
    );

  const contact = bool(facts?.contact, ins ? Boolean(ins.hasContact || ins.linkedinUrl) : null);
  if (contact != null)
    add(
      { id: "contact", icon: "mail", label: "Contact", st: contact ? "yes" : "no" },
      contact
        ? null
        : {
            id: "contact",
            title: "Add a way to reach you",
            detail: "No email link, contact form or LinkedIn link was found on the home page.",
            prompt: "Add a way to reach me. No email link, contact form or LinkedIn link was found on the home page. Add a mailto: link or a contact form. Done when it is on the home page.",
          },
    );

  /** The share image: its own card, with the picture when it loads over https. */
  let share = null;
  if (ins) {
    const loads = ins.ogImageLoads === true;
    const named = Boolean(ins.ogImage);
    const src = loads ? shareImageUrl(ins.ogImage, ins.finalUrl ?? facts?.final_url) : null;
    const host = hostOf(ins.finalUrl ?? facts?.final_url ?? "");
    share = {
      st: loads ? "yes" : "no",
      image: src,
      text: loads ? `What chat and social apps show when someone posts ${host || "the link"}.` : named ? "The page names one, but it does not load." : "None set.",
    };
    if (!loads)
      ways.push({
        id: "share",
        title: named ? "Fix the share image" : "Add a share image",
        detail: named ? "The page names one, but it does not load, so a posted link shows no picture." : "Without one, a posted link shows no picture in chat and social apps.",
        prompt: named
          ? `Fix the share image. The home page's og:image (${ins.ogImage}) does not load, so links to it look bare when posted. Serve a 1200 by 630 px PNG or JPG at that address, or point og:image and twitter:image at one that loads. Done when the image loads.`
          : "Add a share image. The home page has no Open Graph image, so links to it look bare when posted. Create a 1200 by 630 px PNG or JPG, serve it from the site, and add <meta property=\"og:image\"> and <meta name=\"twitter:image\"> tags pointing at it to the <head> of the home page. Done when both tags are in the page source and the image loads.",
      });

    const described = Boolean(ins.description);
    add(
      { id: "desc", icon: "search", label: "Search text", st: described ? "yes" : "no" },
      described
        ? null
        : {
            id: "desc",
            title: "Add a search description",
            detail: "Without one, search engines pick some text from the page themselves.",
            prompt: "Add a search description. The home page has no <meta name=\"description\">. Add one to the <head>: 120 to 160 characters saying who I am and what I build. Done when it is in the page source.",
          },
    );
  }

  const own = ins ? bool(ins.customDomain) : bool(facts?.own_domain);
  const https = ins ? bool(ins.https) : typeof facts?.final_url === "string" ? facts.final_url.startsWith("https:") : null;
  if (own != null && https != null) {
    const ok = own && https;
    const host = hostOf(ins?.finalUrl ?? facts?.final_url ?? "");
    add(
      {
        id: "domain",
        icon: "lock",
        label: ok ? "Own domain" : !https ? "Not secure" : "Shared host",
        st: ok ? "yes" : "no",
        detail: ok ? null : !https ? null : { title: "Shared host", text: `The address is ${host}, a shared host's.`, rows: [] },
      },
      ok
        ? null
        : !https
          ? {
              id: "https",
              title: "Serve the site over HTTPS",
              detail: "The home page does not load over HTTPS.",
              prompt: "Serve my portfolio over HTTPS. The home page does not load over HTTPS. Turn on HTTPS at the host and redirect http:// to https://. Done when the address opens over https:// with a valid certificate.",
            }
          : {
              id: "domain",
              title: "Move the site to a domain of your own",
              detail: `It is on a shared host's address (${host}).`,
              prompt: `Move my portfolio to a domain of my own. It is on a shared host's address (${host}). Buy a short domain (my name, for example), point it at the host and keep HTTPS on. Done when the site opens at the new domain over HTTPS.`,
            },
    );
  }

  const year = typeof facts?.footer_year === "number" ? facts.footer_year : typeof ins?.copyrightYear === "number" ? ins.copyrightYear : null;
  // null is measured, with no year found; a missing key was never measured.
  const yearMeasured = (facts != null && facts.footer_year !== undefined) || (ins != null && ins.copyrightYear !== undefined);
  if (yearMeasured) {
    const current = now.getUTCFullYear();
    // The rubric's rule (pipeline/rubric.mjs codeChecks fresh_footer): stale when more than STALE_FOOTER_YEARS old.
    const fresh = year == null || current - year <= STALE_FOOTER_YEARS;
    add(
      // No year in the footer is fine: information, never a fault.
      { id: "year", icon: "calendar", label: year == null ? "Footer year not shown" : `Footer ${year}`, st: year == null ? "info" : fresh ? "yes" : "no" },
      fresh
        ? null
        : {
            id: "year",
            title: "Update the footer year",
            detail: `The footer says ${year}, so the site looks unattended.`,
            prompt: `Update the footer year. The footer says ${year}. Show the current year, or drop the year. Done when the footer shows ${current} or no year.`,
          },
    );
  }

  const tracking = trackingTile(facts);
  if (tracking) add(tracking.item, tracking.way);

  if (!tiles.length && !share) return null;
  const sorted = failuresFirst(tiles);
  return {
    id: "basics",
    name: "Basics",
    kind: "basics",
    data: { tiles: sorted, share, details: sorted.filter((t) => t.detail).map((t) => ({ id: t.id, st: t.st, ...t.detail })) },
    ways,
  };
}

// ---------------------------------------------------------------- Projects

// What each stored verdict (pipeline/facts.mjs LINK_VERDICTS) reads as, and its mark. "not_checked" (an address the
// check never asked for: a private host, one that cannot be read) is in no count and is not listed.
const LINK_VERDICT = {
  ok: ["Loads", "yes"],
  broken: ["Does not load", "no"],
  blocked: ["Behind a bot check", "info"],
  own_unverified: ["Could not be verified", "warn"],
  not_counted: ["Not counted", "info"],
};

// Link texts that say nothing about the project (compared lowercase, without trailing punctuation or arrows): such a
// card is named by its address instead, as a link with no text is.
export const GENERIC_LINK_NAMES = new Set([
  "view", "live", "demo", "live demo", "visit", "visit site", "website", "site", "link", "here", "click here", "open",
  "launch", "preview", "view project", "view site", "view live", "view demo", "see more", "learn more", "read more",
  "more", "details", "project", "source", "code", "source code", "github", "repo", "repository",
]);

const isGenericLinkName = (name) => GENERIC_LINK_NAMES.has(name.toLowerCase().replace(/[^\p{L}\p{N}]+$/u, "").trim());

/**
 * The checked project links as cards, failures first, or null when the
 * capture stored no list: each { url, name, address, word, st }. `name` is
 * the link's text on the page, or its address when it had none; `address` is
 * the host and path, shown under a name. Only http and https addresses are
 * listed, since each card is a link that opens.
 */
function linkCards(links) {
  if (!Array.isArray(links.items)) return null;
  const rows = [];
  for (const it of links.items) {
    const shown = LINK_VERDICT[it?.verdict];
    // Links that were not counted are named in the notes, not listed.
    if (!shown || it.verdict === "not_counted") continue;
    let u;
    try {
      u = new URL(String(it.url));
    } catch {
      continue;
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") continue;
    const address = `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/$/, "")}`;
    const given = typeof it.name === "string" ? it.name.trim() : "";
    const name = given && !isGenericLinkName(given) ? given : address;
    rows.push({ url: u.href, name, address, word: shown[0], st: shown[1] });
  }
  return rows.length ? failuresFirst(rows) : null;
}

const sentence = (s) => `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;

/**
 * The project links the capture checked, by the product's own counting
 * (pipeline/facts.mjs projectLinksText and projectLinksPass): a bar of how
 * many load, then a card per link, failures first, when the capture stored
 * them (project_links.items; a row measured before the list was stored shows
 * the bar alone). Links a site turned away, the site's own pages that could
 * not be verified and links that were not counted are named in `notes`. No
 * links at all is `none`, drawn as a failure card. Two that load is the bar
 * (MIN_PROJECT_LINKS). A link that does not load is a recommendation even
 * when enough others load, so a red card is always counted. "Built with" when
 * a site builder was recognised.
 */
function projectsSection({ facts }) {
  const links = facts?.project_links;
  const has = links && typeof links === "object" && typeof links.checked === "number";
  const builder = typeof facts?.builder === "string" && facts.builder ? facts.builder : null;
  if (!has && !builder) return null;
  const ways = [];
  const min = MIN_PROJECT_LINKS;
  let data = { links: null, none: null, builtWith: builder, min };
  if (has) {
    const rule = newProjectRule(facts.v);
    const ok = num(links.ok);
    const blocked = rule ? num(links.blocked) : 0;
    // Under the current rule a link behind a bot check is neither loading nor failing: out of the total.
    const tested = links.checked - blocked;
    const bad = Math.max(0, tested - ok);
    // The line about links that were not counted never reads lower than the rows the capture stored for them.
    const hidden = Array.isArray(links.items) ? links.items.filter((it) => it?.verdict === "not_counted").length : 0;
    const counted = hidden > num(links.not_counted) ? { ...links, not_counted: hidden } : links;
    const [, ...notes] = String(projectLinksText(counted, facts.v)).split("; ");
    const pass = projectLinksPass(links, facts.v);
    const where = "on the home page and its projects page";
    const bar = `${capital(numberWord(min))} that load is the bar.`;
    if (links.checked === 0) {
      data = { ...data, none: { title: "No project links", text: `Nothing on the home page or a projects page links to a project. ${bar}`, notes: notes.map(sentence) } };
      const others = num(counted.not_counted);
      ways.push({
        id: "projects-none",
        title: `Link at least ${min} projects`,
        detail: "No project links were found; each should go to a live demo or its repository.",
        prompt: `Link my projects. No project links were found in a projects section ${where}${others ? ` (${others} other ${others === 1 ? "link" : "links"} on the page ${others === 1 ? "was" : "were"} not counted, as they are not in a projects section)` : ""}. Link at least ${min} projects in a projects section, each to a live demo or its repository. Done when at least ${min} project links load.`,
      });
    } else {
      data = {
        ...data,
        links: { ok, bad, blocked, tested, headline: tested > 0 ? `${ok} of ${tested} ${ok === 1 ? "loads" : "load"}` : "None could be checked", bar: rule ? bar : null, notes: notes.map(sentence), items: linkCards(links) },
      };
      if (bad > 0)
        ways.push({
          id: "projects-broken",
          title: `Fix or remove the ${bad === 1 ? "project link that does" : `${bad} project links that do`} not load`,
          detail: `${bad} of the ${tested} project links checked did not load.`,
          prompt: `Fix the project links that do not load. ${bad} of the ${tested} project links checked ${where} did not load (a 404, a server error, an empty page or no answer within 8 seconds). Open each project link there, then fix or remove the ones that fail.${rule ? ` Done when at least ${min} project links load and none fails.` : " Done when every project link loads."}`,
        });
      else if (pass === false)
        ways.push({
          id: "projects-few",
          title: "Link more projects",
          detail: `${capital(numberWord(ok))} ${ok === 1 ? "loads" : "load"}, and ${numberWord(min)} is the least that counts.`,
          prompt: `Link more projects. Only ${ok} project link${ok === 1 ? "" : "s"} ${where} load${ok === 1 ? "s" : ""}. Link at least ${min} projects, each to a live demo or its repository. Done when at least ${min} project links load.`,
        });
    }
  }
  return { id: "projects", name: "Projects", kind: "projects", data, ways };
}

// ---------------------------------------------------------------- Speed

/** Lighthouse's four scores, in the order it shows them. */
const LIGHTHOUSE_SCORES = [
  { key: "performance", label: "Performance", word: "Speed" },
  { key: "accessibility", label: "Accessibility", word: "Accessibility" },
  { key: "best-practices", label: "Best practices", word: "Best practices" },
  { key: "seo", label: "SEO", word: "SEO" },
];

/** Google's thresholds for each timing on a phone (good at or under the first, poor over the second): used only when a stored timing has no Lighthouse score of its own. */
const METRIC_LIMITS = {
  "largest-contentful-paint": [2500, 4000],
  "first-contentful-paint": [1800, 3000],
  "total-blocking-time": [200, 600],
  "cumulative-layout-shift": [0.1, 0.25],
  "speed-index": [3400, 5800],
};

/** A timing's colour by Google's thresholds: Lighthouse's own score of it (0.9 and up is good, 0.5 and up needs work), else the limits above. */
export function metricState(m) {
  if (isNum(m?.score)) return m.score >= 0.9 ? "yes" : m.score >= 0.5 ? "warn" : "no";
  const limits = METRIC_LIMITS[m?.id];
  if (!limits || !isNum(m?.numeric)) return "info";
  return m.numeric <= limits[0] ? "yes" : m.numeric <= limits[1] ? "warn" : "no";
}

/** A page is flagged as heavy only over this many bytes or this many requests. */
export const HEAVY_BYTES = 3_000_000;
export const HEAVY_REQUESTS = 100;

// The stored Lighthouse findings (lib/psi-fixes.mjs ids) the page shows, in the order it shows them, each with
// the short name it goes by here. Everything else Lighthouse found stays stored and is not shown (old-browser
// JavaScript, HTTP/2, a duplicate library, DOM size, forced layout, chained requests, a main image found late,
// fonts, heading order, list structure, landmarks, aria-hidden focus, robots.txt, canonical, "click here" link
// text, long JavaScript tasks, the page's language).
const SLOW_FINDINGS = [
  ["image-delivery-insight", "Images bigger than needed"],
  ["cache-insight", "Files not cached between visits"],
  ["heavy", "Heavy page"],
  ["render-blocking-insight", "Stylesheets and scripts hold up the first paint"],
  ["document-latency-insight", "Slow server"],
  ["cls-culprits-insight", "Layout jumps while loading"],
  ["third-parties-insight", "Third-party scripts"],
];
const ACCESS_FINDINGS = [
  ["image-alt", "Images without alt text"],
  ["link-name", "Links without names"],
  ["button-name", "Buttons without names"],
  ["label", "Form fields without labels"],
  ["target-size", "Small tap targets"],
  ["document-title", "No page title"],
  ["is-crawlable", "Hidden from search (noindex)"],
  ["errors-in-console", "Errors in the console"],
  ["viewport-insight", "Not set up for phones"],
];

const megabytes = (bytes) => `${(bytes / 1_000_000).toFixed(1)} MB`;

/** The findings of `list` a stored result has, as { id, title, tip, savings }. The heavy page comes from the page's weight, not from an audit. */
function findings(result, list) {
  const stored = Array.isArray(result?.fixes) ? result.fixes : [];
  const out = [];
  for (const [id, title] of list) {
    if (id === "heavy") {
      const bytes = isNum(result?.weight?.bytes) ? result.weight.bytes : null;
      const requests = isNum(result?.weight?.requests) ? result.weight.requests : null;
      if ((bytes != null && bytes > HEAVY_BYTES) || (requests != null && requests > HEAVY_REQUESTS)) {
        const size = [bytes != null ? megabytes(bytes) : "", requests != null ? `${requests} requests` : ""].filter(Boolean).join(" over ");
        out.push({ id, title, savings: size, tip: "Compress images and video, and drop scripts and fonts the page does not need." });
      }
      continue;
    }
    const f = stored.find((x) => x?.id === id);
    if (f) out.push({ id, title, savings: typeof f.savings === "string" && f.savings ? f.savings : null, tip: String(f.tip ?? "") });
  }
  return out;
}

/** How Lighthouse measures each device (PageSpeed Insights' own settings). */
const DEVICE_HOW = {
  mobile: "A Moto G Power on slow 4G, with the CPU 4× slower.",
  desktop: "A desktop on a fast connection, at full speed.",
};

/**
 * Speed (the stored Lighthouse results, lib/psi-runs.mjs): a tab for Mobile
 * and one for Desktop, each with Lighthouse's four scores as rings, its five
 * timings coloured by Google's thresholds, how many runs were averaged
 * (methodSentence), then "What slows it down" and "Accessibility and search"
 * from the stored failing audits and the page's weight. The scores under 90
 * on mobile are one recommendation, "Raise your Lighthouse scores on mobile",
 * counted as that many things to fix; desktop's alone when only desktop falls
 * short. Null when neither device has a result.
 */
function speedSection({ url, psi, psiDesktop, psiAt, psiDesktopAt }) {
  const devices = [];
  for (const [id, result, at] of [["mobile", psi, psiAt], ["desktop", psiDesktop, psiDesktopAt]]) {
    if (result?.ok !== true) continue;
    const scores = LIGHTHOUSE_SCORES.filter((r) => isNum(result.scores?.[r.key])).map((r) => ({ ...r, value: Math.round(result.scores[r.key]), st: scoreState(Math.round(result.scores[r.key])) }));
    if (!scores.length) continue;
    const metrics = (Array.isArray(result.metrics) ? result.metrics : []).filter((m) => m && typeof m.value === "string").map((m) => ({ id: m.id, label: String(m.label ?? m.id), value: m.value, st: metricState(m) }));
    // The day comes from the result's own `ranAt`, else from when its row was saved.
    const method = methodSentence(result.ranAt || !isNum(at) ? result : { ...result, measuredAt: at });
    devices.push({
      id,
      name: id === "mobile" ? "Mobile" : "Desktop",
      scores,
      metrics,
      how: DEVICE_HOW[id],
      method: method ? `${method}.` : null,
      slow: findings(result, SLOW_FINDINGS),
      access: findings(result, ACCESS_FINDINGS),
      testUrl: pageSpeedUrl(url, id),
      at: isNum(Date.parse(String(result.ranAt ?? ""))) ? Date.parse(result.ranAt) : isNum(at) ? at : null,
    });
  }
  if (!devices.length) return null;
  const ways = [];
  const low = (d) => (d ? d.scores.filter((s) => s.value < 90) : []);
  const mobile = devices.find((d) => d.id === "mobile");
  const desktop = devices.find((d) => d.id === "desktop");
  const on = low(mobile).length ? mobile : low(desktop).length ? desktop : null;
  if (on) {
    const scores = low(on);
    const listed = [...on.slow, ...on.access];
    ways.push({
      id: "lighthouse",
      title: `Raise your Lighthouse scores on ${on.id}`,
      detail: "90 and up is good.",
      scores: scores.map((s) => ({ label: s.word, value: s.value, st: s.st })),
      count: scores.length,
      prompt: `Raise my Lighthouse scores on ${on.id}. ${scores.map((s) => `${s.word} is ${s.value} of 100`).join(", ")}; 90 and up is good.${listed.length ? ` Lighthouse found: ${listed.map((f) => `${f.title.charAt(0).toLowerCase()}${f.title.slice(1)}${f.savings ? ` (${f.savings})` : ""}`).join("; ")}.` : ""} Run Lighthouse on ${on.id} (${on.testUrl}) and fix what it lists, the largest first. Done when each score is 90 or more.`,
    });
  }
  const times = devices.map((d) => d.at).filter(isNum);
  return { id: "speed", name: "Speed", kind: "speed", data: { devices, measuredAt: times.length ? Math.max(...times) : null }, ways };
}

// ---------------------------------------------------------------- Design

/** "1.98", "3.3", "21": a ratio as the page writes it. */
const ratioText = (n) => String(Math.round(Number(n) * 100) / 100);

/**
 * The design (facts.design, pipeline/design.mjs): the page's main colours as
 * a strip, its text contrast by WCAG 2.x with the worst pair as an "Aa"
 * sample and its details (how many fail out of how many, the worst text and
 * its colours, how many sit on pictures and were not checked), whether it is
 * light or dark and whether it offers the other, and its motion. Text that
 * falls short of the contrast minimum is a recommendation. Null when the
 * capture has no measured reading.
 */
function designSection({ facts, design }) {
  const d = design ?? facts?.design ?? null;
  if (d?.state !== "measured") return null;
  const ways = [];

  // Light or dark: the colour behind the first screen, else the screen's main colour.
  const bg = d.pageBg ?? d.colours?.[0]?.hex ?? null;
  const dark = isDarkHex(bg);
  const mode = dark ? "dark" : "light";

  let contrast = null;
  const c = d.contrast;
  if (c && typeof c.checked === "number" && (c.checked > 0 || c.unknown > 0)) {
    const one = c.unknown === 1;
    const unchecked = !c.unknown
      ? null
      : c.checked
        ? `${c.unknown} more ${one ? "sits" : "sit"} on a picture or gradient and ${one ? "was" : "were"} not checked.`
        : one
          ? "The one text block sits on a picture or gradient and was not checked."
          : `All ${c.unknown} text blocks sit on a picture or gradient and were not checked.`;
    const w = c.failed > 0 && c.worst ? c.worst : null;
    const named = w && /[\p{L}\p{N}]/u.test(String(w.text ?? ""));
    contrast = {
      st: !c.checked ? "info" : c.failed === 0 ? "yes" : "no",
      headline: !c.checked ? "Not checked" : c.failed === 0 ? `All ${c.checked} text blocks pass` : `${c.failed} of ${c.checked} text blocks fail`,
      worst: w ? { fg: w.fg, bg: w.bg, ratio: `Worst ${ratioText(w.ratio)} to 1, needs ${ratioText(w.need)} to 1.`, text: `${named ? `“${w.text}”` : "A block with no readable words"}, ${w.fg} on ${w.bg}.` } : null,
      unchecked,
    };
    if (w)
      ways.push({
        id: "contrast",
        title: "Fix text contrast",
        detail: `${c.failed} of the ${c.checked} text blocks ${c.failed === 1 ? "falls" : "fall"} below the minimum.`,
        prompt: `Fix text contrast. ${c.failed} of the ${c.checked} text blocks on a plain background ${c.failed === 1 ? "falls" : "fall"} below the WCAG minimum; the worst is ${named ? `the text "${w.text}"` : "a block of text (with no readable words)"}, ${w.fg} on ${w.bg}, at ${ratioText(w.ratio)} to 1 where ${ratioText(w.need)} to 1 is needed. Adjust those colours until each block meets the minimum.`,
      });
  }

  let theme = null;
  if (dark != null) {
    const other = Boolean(d.toggle) || d.followsSystem === true;
    theme = {
      dark,
      other,
      // Whether it follows the device unread (a picture behind the page on a moving screen): neither sentence.
      text: d.toggle
        ? `Has a ${dark ? "light" : "dark"} switch.`
        : d.followsSystem === true
          ? `Follows the device's setting. Contrast checked in ${mode} only, for now.`
          : d.followsSystem === false
            ? `${capital(mode)} on every device; no switch found.`
            : null,
    };
  }

  let motion = null;
  const mo = d.motion;
  if (mo && typeof mo === "object") {
    const kinds = animationKinds(mo);
    const calm = mo.reducedMotionRules > 0 ? "Calms down for visitors who ask for less motion." : "No setting found for visitors who ask for less motion.";
    motion = { word: kinds.length ? "Animated" : "Still", text: kinds.length ? `${capital(kinds.join(", "))}. ${calm}` : "No animation was found." };
  }

  const colours = Array.isArray(d.colours) ? d.colours.filter((x) => /^#[0-9a-f]{6}$/i.test(String(x?.hex)) && typeof x.share === "number") : [];
  if (!colours.length && !contrast && !theme && !motion) return null;
  const at = Date.parse(String(d.at ?? ""));
  return {
    id: "design",
    name: "Design",
    kind: "design",
    data: { colours, contrast, theme, motion, measuredAt: Number.isFinite(at) ? at : null },
    ways,
  };
}

/** The sections, in the order they show. Writing is not one of them (owner, round six): its reading stays stored. */
export const SECTION_BUILDERS = [firstFiveSection, basicsSection, projectsSection, speedSection, designSection];

/**
 * The words above a report with no ways to improve: { title, note }. Every
 * check passes, but the Speed section may still list findings (images bigger
 * than needed, and the like) under devices whose scores are all 90 and up, so
 * then the heading must not say there is nothing to improve.
 */
export function noWaysWords(sections) {
  const extras = (sections ?? []).some((s) => s.kind === "speed" && (s.data?.devices ?? []).some((d) => d.slow?.length || d.access?.length));
  return extras
    ? { title: "Nothing you need to fix", note: "Speed, below, lists extra things you could do if you like." }
    : { title: "Nothing to improve", note: null };
}

/**
 * The whole report: `sections` (each with `fixes`, how many things it found
 * to fix, which its pill counts), `ways` (the recommendations, in the
 * sections' order, each with the section it belongs to), `prompt` (all of
 * them ready to paste into an AI coding tool; the page builds the same for
 * the ticked ones with fixPrompt) and `checkedOn`, the day of the newest
 * measurement shown. `inspectAt`, `psiAt` and `psiDesktopAt` are when those
 * results were saved (ms, the cache row's `at`). `firstFive` and `design`:
 * the capture's own readings when the facts given are an older copy without
 * them. `picturesBase`: where the capture's pictures are served from
 * (`IMAGES_BASE_URL/<shot_key>`), or null.
 * @param {{ url: string, inspect?: any, facts?: any, psi?: any, psiDesktop?: any, firstFive?: any, design?: any, inspectAt?: number | null, psiAt?: number | null, psiDesktopAt?: number | null, picturesBase?: string | null, now?: Date }} input
 */
export function profileReport({ url, inspect = null, facts = null, psi = null, psiDesktop = null, firstFive = null, design = null, inspectAt = null, psiAt = null, psiDesktopAt = null, picturesBase = null, now = new Date() }) {
  const input = { url, inspect, facts, psi, psiDesktop, firstFive, design, psiAt, psiDesktopAt, picturesBase, now };
  /** @type {Section[]} */
  const sections = [];
  /** @type {Way[]} */
  const ways = [];
  for (const build of SECTION_BUILDERS) {
    const s = build(input);
    if (!s) continue;
    const { ways: own, ...section } = s;
    sections.push({ ...section, fixes: own.reduce((n, w) => n + (w.count ?? 1), 0) });
    for (const w of own) ways.push({ ...w, section: s.id });
  }
  // Only the measurements the sections show count.
  const shown = new Map(sections.map((s) => [s.id, s]));
  const times = [
    shown.has("basics") && inspect?.ok === true ? inspectAt : null,
    (shown.has("basics") || shown.has("projects")) && facts ? Date.parse(String(facts.measured_at ?? "")) : null,
    shown.get("speed")?.data.measuredAt ?? null,
    shown.get("first5")?.data.measuredAt ?? null,
    shown.get("design")?.data.measuredAt ?? null,
  ].filter((t) => typeof t === "number" && Number.isFinite(t));
  const checkedOn = times.length ? dayOf(Math.max(...times)) : null;
  return {
    url,
    sections,
    ways,
    checkedOn,
    prompt: fixPrompt({ url, checkedOn, items: ways.map((w) => w.prompt) }),
  };
}
