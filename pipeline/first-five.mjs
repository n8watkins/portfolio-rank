// The first five seconds (facts.first_five): what a visitor sees on the first
// screen, with no scrolling and nothing pressed, five seconds after the page
// starts loading, on a phone over a typical mobile connection and on a desktop
// over a fast one. The redesigned profile shows it (lib/profile-next/report.mjs
// firstFiveCard); nothing grades or ranks by it.
//
// Two readings per view, each of the first screen only:
//   at5    five seconds after the navigation started (AT_MS)
//   later  the capture's own settled view of the site, after its waits and
//          after any gate, dialog or picker was passed as a visitor would
// and from them:
//   biggest  the biggest text on the screen (the largest font size), quoted
//   nameHit  the part of the listed name found on the screen, or null
//   way      the text of a visible link or button that reaches the person or
//            shows the work (contact, email, LinkedIn, projects, work...), or null
//   words    how many words the screen shows
//   intro    at five seconds the screen was still an intro or still loading
//            (introAt5): nothing readable yet, or a small part of what the
//            settled page shows on the same screen
//
// Desktop is read during the capture's own visit (pipeline/capture.mjs
// captureOnce): a timer reads the screen five seconds after the navigation
// started, and the capture presses nothing until it has. Mobile needs a load
// of its own, throttled as Lighthouse throttles a phone (MOBILE), so it is a
// second, separate visit in a fresh browser context, made only after the
// capture's visit is over and its page closed (readMobileFirstFive): a site
// whose protection answers a repeat visit with a bot check then only loses
// this reading ("not measured", with the reason), never its capture. The
// mobile visit is bounded (MOBILE_LIMIT_MS) and skipped when the capture's own
// time limit is too near (MOBILE_MIN_LEFT_MS).
//
// Pictures, from the same moment of the same visit as the readings (the owner,
// 2026-12-01: a reading and a picture made on two visits disagreed on real
// sites, as a site's first seconds differ from one load to the next). Each
// five-second reading is pictured as soon as it has answered (readAtFive), and
// a picture from more than PICTURE_GAP_MS after its reading is not kept. A
// picture is the frame the screen is showing, from the browser's compositor
// (watchScreen: a CDP screencast, watched from before the navigation). It
// never waits for the page: a CDP screenshot does, for the page's main
// thread, and on a page still busy loading (a slowed phone above all) it came
// seconds late or not at all, on the very sites whose five seconds most need
// showing (the first 1,192 sites: 55 phone and 39 desktop pictures lost that
// way). The compositor is asked for the frame of the moment; when it has none
// to give (a new document has the page and has drawn nothing yet), the last
// frame the screen was given stands, as it is still what a visitor sees. A
// screen that is still blank gives a blank picture, and that is the right one
// (said on the picture: blank). The phone's visit also takes the main-content moment: Chrome's
// Largest Contentful Paint entries for the visit's document, reported over
// CDP (PerformanceTimeline, so nothing is added to the page), each pictured
// as it comes, until the visit ends (MOBILE_LIMIT_MS less MAIN_MARGIN_MS): the
// last one is the main content, with its picture (main: { lcpMs, settled,
// picture }; settled when it had held for MAIN_QUIET_MS by then). The visit
// runs to its end because an intro can hold the screen for many seconds
// before the main content comes. That time is ours and agrees with the
// pictures; Lighthouse's LCP, from another visit, stays on the Speed card.
// The pictures are small AVIF files (encodePicture: the phone 412 CSS px wide
// at 1x, the desktop scaled to 720 wide), stored beside the full-page images
// as <shot_key>/<v>/five-*.avif (FIRST_FIVE_PICTURES, attachPictures,
// pipeline/shot-store.mjs storeFiles), and named with their times in the
// readings: at5.picture and main.picture = { file, atMs, bytes, blank? }
// (atMs: the frame's own time), or { blank: true, atMs } with no file when the
// screen had been given no frame at all. A picture that could not be taken or
// stored says why ({ error } or notStored), and the reading stands without it.
//
// Every failure is a reading stored as not measured with its reason; nothing
// here throws into the capture.
import sharp from "sharp";

/** The version of the reading (facts.first_five.v); scripts/remeasure-shard.mjs fills it in where it is missing. */
export const FIRST_FIVE_VERSION = 1;
/** When the screen is read: five seconds after the navigation started. */
export const AT_MS = 5000;
/** A reading that came back later than this (a main thread too busy to answer) is not a five-second reading. */
export const LATE_MS = 7000;
/** The longest one reading of the screen may take. */
export const READ_LIMIT_MS = 2000;
/** The longest the mobile visit may take, reading and closing included. */
export const MOBILE_LIMIT_MS = 15000;
/** The mobile visit is made only when at least this much of the capture's time limit is left. */
export const MOBILE_MIN_LEFT_MS = 90000;
/** A settled screen with at least this many words is a page, not an intro. */
export const READY_WORDS = 20;
/** The biggest text is quoted up to this many characters. */
export const BIGGEST_MAX = 80;

/**
 * The pictures' file names inside a version folder (<shot_key>/<v>/<name>);
 * scripts/remeasure-shard.mjs reads this declaration to know the code takes them.
 */
export const FIRST_FIVE_PICTURES = Object.freeze({ phoneAt5: "five-phone.avif", phoneMain: "five-phone-main.avif", desktopAt5: "five-desktop.avif" });
/** The pictures' widths in pixels: the phone at 1x (its CSS width), the desktop scaled down. */
export const PICTURE_WIDTH = Object.freeze({ phone: 412, desktop: 720 });
/** AVIF settings of the pictures (as pipeline/fullpage.mjs AVIF_THUMB: small text stays legible). */
export const AVIF_PICTURE = Object.freeze({ quality: 50, effort: 3, chromaSubsampling: "4:2:0" });
/** A picture from more than this after its reading is not of the same moment, and is not kept. */
export const PICTURE_GAP_MS = 1000;
/** How long a picture waits for the compositor's frame of its moment (it comes in a few milliseconds) before the last frame given stands. */
export const FRESH_FRAME_MS = 300;
/** How long a picture waits before asking the compositor once more, when the page was changing hands as it asked. */
export const RESTART_PAUSE_MS = 100;
/** The longest one message to the browser about the frames may take, and how far a frame's own time may be from when it came. */
export const FRAME_LIMIT_MS = 1000;
/** The frames the screen is watched in: JPEG, light enough to come at every change of the screen (they are stored as AVIF, AVIF_PICTURE). */
export const FRAME_FORMAT = Object.freeze({ format: "jpeg", quality: 90 });
/** A picture whose every channel stays within this many levels (of 255) is one flat colour: a blank screen. */
export const BLANK_SPREAD = 2;
/** The main content had settled (main.settled) when the last Largest Contentful Paint had held this long at the visit's end. */
export const MAIN_QUIET_MS = 2000;
/** The part of the mobile visit's limit kept for the last picture, its encoding and the closing. */
export const MAIN_MARGIN_MS = 3000;

/**
 * The phone, as Lighthouse's mobile run emulates it (its "slow 4G" devtools
 * throttling and its Moto G Power screen): 412 x 823 at 1.75x, 150 ms of
 * round trip x 3.75 = 562.5 ms of latency, 1.6 Mbps x 0.9 = 1474.56 Kbps down,
 * 750 Kbps x 0.9 = 675 Kbps up, and the CPU four times slower.
 */
export const MOBILE = {
  width: 412,
  height: 823,
  scale: 1.75,
  latencyMs: 562.5,
  downKbps: 1474.56,
  upKbps: 675,
  cpuSlowdown: 4,
};
export const MOBILE_APPLIED = `${MOBILE.width}x${MOBILE.height} at ${MOBILE.scale}x; ${MOBILE.latencyMs} ms latency, ${MOBILE.downKbps} Kbps down, ${MOBILE.upKbps} Kbps up; CPU ${MOBILE.cpuSlowdown}x slower`;
/** The desktop view's description, for the capture's viewport. */
export const desktopApplied = ({ width, height }) => `${width}x${height} at 1x; no throttling`;

/** A phone browser's User-Agent for the mobile visit (Chrome on Android, the major version the capture uses). */
export const mobileUA = (desktopUA) => {
  const major = /Chrome\/(\d+)/.exec(String(desktopUA))?.[1] ?? "140";
  return `Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Mobile Safari/537.36`;
};

/**
 * Runs in the page (page.evaluate): the first screen as a visitor sees it,
 * with no scrolling. Only text and controls inside the viewport count, and only
 * what is drawn (not hidden, not fully transparent). Returns { words, biggest,
 * biggestPx, text, controls }: `text` is the screen's words in order (capped),
 * `controls` the visible links and buttons ({ text, href }).
 */
export function readFirstScreen() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const onScreen = (r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < H && r.left < W;
  const drawn = (el) => {
    if (!el) return false;
    if (typeof el.checkVisibility === "function" && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false;
    const st = getComputedStyle(el);
    if (st.visibility === "hidden" || Number(st.opacity) === 0) return false;
    // Text drawn in a fully transparent colour (a reveal not yet run) is not seen.
    if (/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0\s*\)/.test(st.color) && !/text/.test(st.backgroundClip || st.webkitBackgroundClip || "")) return false;
    return true;
  };
  const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  // The box each ancestor clips its content to (overflow other than visible, a clip or a clip-path), or null.
  const clipBoxes = new Map();
  const clipBoxOf = (el) => {
    if (clipBoxes.has(el)) return clipBoxes.get(el);
    const st = getComputedStyle(el);
    const clips = (st.overflowX !== "visible" || st.overflowY !== "visible" || (st.clip && st.clip !== "auto") || (st.clipPath && st.clipPath !== "none")) && el !== document.documentElement && el !== document.body;
    const box = clips ? el.getBoundingClientRect() : null;
    clipBoxes.set(el, box);
    return box;
  };
  // Whether a text rect is seen: inside the window and inside every box an ancestor clips it to (a
  // "visually hidden" skip link of 1 x 1 px, a slide of a carousel outside its frame, are not).
  const seen = (r, el) => {
    let [l, t, rt, b] = [Math.max(0, r.left), Math.max(0, r.top), Math.min(W, r.right), Math.min(H, r.bottom)];
    for (let a = el; a && rt - l > 1 && b - t > 1; a = a.parentElement) {
      const box = clipBoxOf(a);
      if (box) [l, t, rt, b] = [Math.max(l, box.left), Math.max(t, box.top), Math.min(rt, box.right), Math.min(b, box.bottom)];
    }
    return rt - l > 1 && b - t > 1;
  };
  const words = [];
  let biggest = null;
  let biggestPx = 0;
  const blockOf = (el) => {
    let b = el;
    while (b && b.parentElement && b !== document.body) {
      const d = getComputedStyle(b).display;
      if (d !== "inline" && d !== "contents") break;
      b = b.parentElement;
    }
    return b;
  };
  const walker = document.body ? document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT) : null;
  let n = 0;
  while (walker && walker.nextNode() && n < 20000) {
    n++;
    const node = walker.currentNode;
    const t = clean(node.nodeValue);
    if (!t) continue;
    const el = node.parentElement;
    if (!el || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE)$/.test(el.tagName)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()];
    if (!rects.some(onScreen)) continue;
    if (!drawn(el) || !rects.some((r) => seen(r, el))) continue;
    words.push(t);
    const px = parseFloat(getComputedStyle(el).fontSize) || 0;
    if (px > biggestPx + 0.5) {
      biggestPx = px;
      const block = blockOf(el);
      biggest = clean(block?.innerText || t) || t;
    }
  }
  const text = clean(words.join(" ")).slice(0, 4000);
  const controls = [];
  for (const el of document.querySelectorAll("a[href], button, [role=button], [role=link]")) {
    if (controls.length >= 60) break;
    const r = el.getBoundingClientRect();
    if (!onScreen(r) || !drawn(el) || !seen(r, el)) continue;
    const label = clean(el.innerText || el.getAttribute("aria-label") || el.getAttribute("title") || el.querySelector("img[alt]")?.getAttribute("alt") || "");
    controls.push({ text: label.slice(0, 120), href: el.href ? String(el.href) : el.getAttribute?.("href") ?? "" });
  }
  return { words: text ? text.split(" ").length : 0, biggest, biggestPx, text, controls, url: location.href };
}

// ---------------------------------------------------------------- pure reading

const fold = (s) =>
  String(s ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

/** Name parts too common to say a name is shown ("de", "van", initials). */
const NAME_PARTICLES = new Set(["van", "von", "der", "den", "del", "della", "dos", "das", "bin", "binti", "the", "and", "mr", "mrs", "ms", "dr"]);

/** The parts of a listed name worth looking for: words of 3 letters or more, or any part written in a script without spaces. */
export function nameParts(name) {
  return [...new Set(fold(name).split(/[^\p{L}\p{N}]+/u))].filter((p) => p && !NAME_PARTICLES.has(p) && (p.length >= 3 || /[^\p{Script=Latin}\p{N}]/u.test(p)));
}

/** The part of `name` the screen's `text` shows (as a whole word for a Latin name), or null. */
export function nameOnScreen(name, text) {
  const t = fold(text);
  for (const p of nameParts(name)) {
    if (/^[\p{Script=Latin}\p{N}]+$/u.test(p)) {
      if (new RegExp(`(?<![\\p{L}\\p{N}])${p}(?![\\p{L}\\p{N}])`, "u").test(t)) return p;
    } else if (t.includes(p)) return p;
  }
  return null;
}

// A link or button that reaches the person, by its address or its words.
const CONTACT_HREF = /^(mailto:|tel:)|(^|[./])(linkedin\.com\/in\/|calendly\.com|cal\.com|wa\.me|t\.me)|\/(contact|contact-me|get-in-touch|hire(-me)?)(\/|$|[?#])|#(contact|get-?in-?touch)$/i;
const CONTACT_TEXT = /\b(contact|get in touch|let'?s talk|let’s talk|let'?s connect|let’s connect|hire me|work with me|email me|e-mail|email|say hi|say hello|reach out|book a call|schedule a call|linkedin)\b/i;
// A link or button that shows the work.
const WORK_HREF = /(^|[./])github\.com\/[^/?#]+|\/(projects?|work|portfolio|case-stud(y|ies))(\/|$|[?#])|#(projects?|work|portfolio)$/i;
const WORK_TEXT = /\b(projects?|my work|our work|work|portfolio|case stud(y|ies)|explore|see what i|github|demos?)\b/i;

/**
 * The first control on the screen that is a way to reach the person or see
 * their work, as { text, kind: "contact" | "work" }, or null. A link back to
 * the page itself (a logo to "/") is neither.
 * @param {{ text: string, href: string }[]} controls
 */
export function wayOnScreen(controls, pageUrl = "") {
  const here = String(pageUrl).replace(/#.*$/, "").replace(/\/$/, "");
  const kindOf = ({ text, href }) => {
    const h = String(href ?? "");
    const toSelf = h && !/#./.test(h) && h.replace(/#.*$/, "").replace(/\/$/, "") === here;
    if (CONTACT_HREF.test(h) || CONTACT_TEXT.test(text)) return "contact";
    if (toSelf) return null;
    if (WORK_HREF.test(h) || WORK_TEXT.test(text)) return "work";
    return null;
  };
  for (const c of Array.isArray(controls) ? controls : []) {
    const kind = kindOf(c);
    if (!kind) continue;
    const text = String(c.text ?? "").trim() || String(c.href ?? "").replace(/^mailto:/i, "").slice(0, 80);
    return { text: text.slice(0, BIGGEST_MAX), kind };
  }
  return null;
}

const quoteOf = (s) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  if (!t) return null;
  return t.length > BIGGEST_MAX ? `${t.slice(0, BIGGEST_MAX - 1).trimEnd()}…` : t;
};

/**
 * One reading from the page's first screen (readFirstScreen's answer) and the
 * listed name: { atMs, biggest, nameHit, way, wayKind, words }.
 */
export function screenReading(raw, { name = "", atMs = null } = {}) {
  const words = Number(raw?.words) || 0;
  const way = words || raw?.controls?.length ? wayOnScreen(raw?.controls ?? [], raw?.url ?? "") : null;
  return {
    ...(atMs == null ? {} : { atMs: Math.round(atMs) }),
    biggest: words ? quoteOf(raw?.biggest) : null,
    nameHit: nameOnScreen(name, raw?.text ?? ""),
    way: way?.text ?? null,
    wayKind: way?.kind ?? null,
    words,
  };
}

/**
 * Whether at five seconds the screen was still an intro or still loading:
 * nothing readable yet on a site that has words, or, when the settled page
 * fills its first screen (READY_WORDS or more), under READY_WORDS words and
 * under half of what it settles to. A sparse page that looks the same at five
 * seconds and later is not an intro. `siteWords`: how many words the site's
 * settled screen shows in any view, for a view with no settled reading.
 */
export function introAt5(at5, later, siteWords = 0) {
  if (!at5) return null;
  if (at5.words === 0) return Boolean((later?.words ?? siteWords) > 0);
  if (!later || later.words < READY_WORDS || !later.biggest) return false;
  return at5.words < READY_WORDS && at5.words < later.words / 2;
}

/** A view's measured reading: { state: "measured", at, applied, at5, later, intro }. */
export function measuredView({ at5, later = null, applied, at = new Date(), siteWords = 0 }) {
  return { state: "measured", at: at.toISOString(), applied, at5, later, intro: introAt5(at5, later, siteWords) };
}

/** A view that could not be read: { state: "not-measured", reason, at, applied }. */
export const notMeasured = (reason, { applied, at = new Date() } = {}) => ({ state: "not-measured", reason: String(reason ?? "unknown").slice(0, 160), at: at.toISOString(), applied });

/**
 * One capture's first_five from its raw readings (pure):
 *   desktopAt5    readAtFive's answer on the capture's visit, with the main
 *                 document's { status, cfMitigated } at that moment
 *   desktopLater  readNow's answer on the settled desktop page, or null
 *   phoneLater    readFirstScreen's answer on the settled phone view, or null
 *   mobile        readMobileFirstFive's answer, or { error } when it was not made
 * `name` is the listed name; `viewport` the desktop visit's size. The phone's
 * main-content moment (mobile.main) is kept on its measured view; the pictures
 * are attached afterwards (attachPictures).
 */
export function firstFiveOf({ desktopAt5, desktopLater = null, phoneLater = null, mobile, name = "", viewport, at = new Date() }) {
  const dApplied = desktopApplied(viewport);
  const dLater = desktopLater?.raw ? screenReading(desktopLater.raw, { name }) : null;
  const mLater = phoneLater ? screenReading(phoneLater, { name }) : null;
  const siteWords = Math.max(dLater?.words ?? 0, mLater?.words ?? 0);
  let desktop;
  if (!desktopAt5 || desktopAt5.error) desktop = notMeasured(desktopAt5?.error ?? "not read", { applied: dApplied, at });
  else if (blockedAnswer(desktopAt5) || CHECK_TEXT.test(String(desktopAt5.raw?.text ?? "")))
    desktop = notMeasured(`a bot check or an error page (HTTP ${desktopAt5.status}) was showing at five seconds`, { applied: dApplied, at });
  else desktop = measuredView({ at5: screenReading(desktopAt5.raw, { name, atMs: desktopAt5.atMs }), later: dLater, applied: dApplied, at, siteWords });
  const m =
    !mobile || mobile.error
      ? notMeasured(mobile?.error ?? "not read", { applied: MOBILE_APPLIED, at })
      : { ...measuredView({ at5: mobile.at5, later: mLater, applied: MOBILE_APPLIED, at, siteWords }), ...(mobile.main ? { main: mobile.main } : {}) };
  return { v: FIRST_FIVE_VERSION, mobile: m, desktop };
}

/** One frame of the screen (any image sharp reads) as a picture: AVIF, `width` pixels wide (FIRST_FIVE_PICTURES). */
export const encodePicture = (image, width) => sharp(image).resize({ width }).avif(AVIF_PICTURE).toBuffer();

/**
 * Whether a picture (any image sharp reads) is a blank screen: one flat colour
 * from edge to edge (BLANK_SPREAD), as a page that has painted nothing yet is.
 */
export async function isBlankPicture(image) {
  const { channels } = await sharp(image).removeAlpha().stats();
  return channels.every((c) => c.max - c.min <= BLANK_SPREAD);
}

/**
 * Adds the pictures to a capture's first_five (firstFiveOf's answer) and
 * encodes them: returns { firstFive, files }, `files` mapping each picture's
 * path in the version folder (`<v>/<name>`, FIRST_FIVE_PICTURES) to its AVIF
 * bytes, to be stored under the capture's shot key. Only a measured view gets
 * pictures; each reading's picture is { file, atMs, bytes }, with blank: true
 * when the screen was still blank (isBlankPicture: the picture is kept, it is
 * what a visitor saw), { blank: true, atMs } with no file when the screen had
 * been given no frame at all, or { error } when it could not be taken. The phone's
 * main-content picture is the five-second
 * one when the main content had already settled by then (main.sameAsAt5).
 * Never throws.
 */
export async function attachPictures(firstFive, { desktopAt5 = null, mobile = null, v }) {
  const files = {};
  const put = async (shot, name, width) => {
    if (!shot) return undefined;
    if (shot.error) return { error: String(shot.error).slice(0, 160) };
    if (!shot.image) return shot.blank ? { blank: true, atMs: Math.round(shot.atMs) } : { error: "no picture" };
    try {
      const [avif, blank] = await Promise.all([encodePicture(shot.image, width), isBlankPicture(shot.image)]);
      const file = `${v}/${name}`;
      files[file] = avif;
      return { file, atMs: Math.round(shot.atMs), bytes: avif.length, ...(blank ? { blank: true } : {}) };
    } catch (e) {
      return { error: `the picture could not be encoded (${String(e?.message ?? e).slice(0, 80)})` };
    }
  };
  const ff = { ...firstFive };
  if (ff.desktop?.state === "measured" && ff.desktop.at5) {
    const picture = await put(desktopAt5?.picture, FIRST_FIVE_PICTURES.desktopAt5, PICTURE_WIDTH.desktop);
    ff.desktop = { ...ff.desktop, at5: { ...ff.desktop.at5, ...(picture ? { picture } : {}) } };
  }
  if (ff.mobile?.state === "measured" && ff.mobile.at5) {
    const at5Picture = await put(mobile?.pictures?.at5, FIRST_FIVE_PICTURES.phoneAt5, PICTURE_WIDTH.phone);
    const mobileView = { ...ff.mobile, at5: { ...ff.mobile.at5, ...(at5Picture ? { picture: at5Picture } : {}) } };
    const main = ff.mobile.main;
    if (main && !main.error) {
      const picture = main.sameAsAt5 ? at5Picture : await put(mobile?.pictures?.main, FIRST_FIVE_PICTURES.phoneMain, PICTURE_WIDTH.phone);
      mobileView.main = { ...main, ...(picture ? { picture } : {}) };
    }
    ff.mobile = mobileView;
  }
  return { firstFive: ff, files };
}

/** Every picture a first_five names (at5.picture.file and main.picture.file of each view), once each. */
export function pictureFiles(firstFive) {
  const out = new Set();
  for (const view of [firstFive?.mobile, firstFive?.desktop]) {
    for (const p of [view?.at5?.picture, view?.main?.picture]) if (p && typeof p.file === "string" && p.file) out.add(p.file);
  }
  return [...out];
}

/**
 * The first_five with its pictures marked as not stored (no images bucket, or
 * the upload failed): each keeps its time and size, loses its file, and says
 * `notStored` (with `reason` when given), so nothing points at a file that is not there.
 */
export function picturesNotStored(firstFive, reason = "") {
  const strip = (p) => {
    if (!p?.file) return p;
    const rest = { ...p };
    delete rest.file;
    return { ...rest, notStored: true, ...(reason ? { reason: String(reason).slice(0, 160) } : {}) };
  };
  const view = (v) => {
    if (!v || v.state !== "measured") return v;
    const out = { ...v };
    if (v.at5?.picture) out.at5 = { ...v.at5, picture: strip(v.at5.picture) };
    if (v.main?.picture) out.main = { ...v.main, picture: strip(v.main.picture) };
    return out;
  };
  return { ...firstFive, mobile: view(firstFive?.mobile), desktop: view(firstFive?.desktop) };
}

/** The pictures `stored` names that `next` no longer does: to delete once the row points at `next`. */
export const stalePictures = (stored, next) => {
  const keep = new Set(pictureFiles(next));
  return pictureFiles(stored).filter((f) => !keep.has(f));
};

/**
 * The stored facts' first_five with a new capture's readings: a view the new
 * capture measured replaces the stored one; a view it could not measure keeps
 * a stored measured reading (with its own date), else stores why it could not.
 */
export function withFirstFive(stored, next) {
  const prev = stored && typeof stored === "object" && Number(stored.v) === FIRST_FIVE_VERSION ? stored : null;
  const pick = (k) => (next?.[k]?.state === "measured" || prev?.[k]?.state !== "measured" ? next?.[k] ?? prev?.[k] ?? null : prev[k]);
  // When this capture tried (a kept view keeps its own date): scripts/remeasure-shard.mjs hasFirstFivePictures.
  const tried = next?.desktop?.at ?? next?.mobile?.at ?? null;
  return { v: FIRST_FIVE_VERSION, ...(tried ? { tried } : {}), mobile: pick("mobile"), desktop: pick("desktop") };
}

// ---------------------------------------------------------------- in the browser

/** The screen before any document arrived. */
const BLANK = Object.freeze({ words: 0, biggest: null, biggestPx: 0, text: "", controls: [], url: "about:blank" });
/** How long the mobile visit waits past five seconds for its first answer, to tell a slow site from a bot check. */
export const ANSWER_WAIT_MS = 4000;
/** A screen that is a bot or security check, not the site (Cloudflare's and the common ones' own words). */
export const CHECK_TEXT = /verifying you are human|checking (?:your|if the site connection is) (?:browser|secure)|just a moment\.\.\.|needs to review the security of your connection|attention required/i;
/** Whether the main document's answer is a bot check or an error: the reading is then about this visit, not the site. */
export const blockedAnswer = ({ status = 0, cfMitigated = "" } = {}) => status >= 400 || /challenge/i.test(String(cfMitigated));

/** `promise`, or a rejection once `ms` have passed. */
const within = (promise, ms, what) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} took over ${ms} ms`)), ms)))]).finally(() => clearTimeout(timer));
};

/**
 * The picture of a moment (pure): `frame` is the last frame the screen had
 * been given when the moment came ({ data: base64, atMs }), and it is what the
 * screen was showing then, however long before it was drawn (a frame only
 * comes when the screen changes). Returns { image, atMs } with the frame's own
 * time. No frame at all: nothing had been drawn, a blank screen, said as
 * { blank: true, atMs } with the moment's time and no image.
 */
export function pictureOfFrame(frame, momentMs) {
  if (!frame?.data) return { blank: true, atMs: Math.round(momentMs) };
  return { image: Buffer.from(frame.data, "base64"), atMs: Math.round(frame.atMs) };
}

/**
 * Watches the screen of a page over its CDP session, from now on: a
 * screencast, whose frames come from the browser's compositor each time the
 * screen changes. Nothing here waits for the page. (Page.captureScreenshot
 * asks the page to draw a new frame first, and so waits for its main thread:
 * on a page busy loading it came seconds late or timed out.) Only the last
 * frame is kept. Returns:
 *   ready      settles once the watching has begun (never rejects)
 *   picture()  the picture of this moment: { image, atMs } (JPEG, the viewport
 *              in CSS pixels, a phone's at 1x; atMs the frame's own time from
 *              `startedAt`), { blank: true, atMs } when no frame ever came, or
 *              { error } when the screen could not be watched. The compositor
 *              is asked for the frame it is showing now (a screencast started
 *              anew begins with it, in a few milliseconds). When none comes
 *              within `freshMs`, as while a new document takes the page over
 *              and has drawn nothing yet, the last frame given stands: it is
 *              still on the screen. A frame that comes after that is never
 *              used for this picture. One picture at a time; never throws.
 *   stop()     ends the watching (never rejects)
 */
export function watchScreen(cdp, startedAt, { freshMs = FRESH_FRAME_MS } = {}) {
  let last = null;
  let frames = 0;
  let failure = "it was not started";
  let ended = false;
  let onNext = null;
  const send = (method, params) => within(Promise.resolve().then(() => cdp.send(method, params)), FRAME_LIMIT_MS, method);
  const onFrame = (f) => {
    send("Page.screencastFrameAck", { sessionId: f?.sessionId }).catch(() => {});
    if (!f?.data) return;
    const came = Date.now() - startedAt;
    // The frame's own time (seconds since the epoch, the browser's clock), when it is a time near now.
    const own = Number(f.metadata?.timestamp) * 1000 - startedAt;
    last = { data: f.data, atMs: Number.isFinite(own) && Math.abs(own - came) <= FRAME_LIMIT_MS ? own : came };
    frames++;
    onNext?.();
  };
  const start = () =>
    send("Page.startScreencast", FRAME_FORMAT).then(
      () => (failure = null),
      (e) => (failure = String(e?.message ?? e).slice(0, 80))
    );
  const take = async () => {
    const moment = Date.now() - startedAt;
    if (ended) return last ? pictureOfFrame(last, moment) : { error: "the picture could not be taken (the screen was no longer watched)" };
    const before = frames;
    let timer;
    const fresh = new Promise((resolve) => {
      onNext = resolve;
      timer = setTimeout(resolve, freshMs);
    });
    if (!failure) await send("Page.stopScreencast").catch(() => {});
    await start();
    // The page was changing hands just then (a new document taking it over): asked once more, a moment later.
    if (failure && frames === before) {
      await new Promise((r) => setTimeout(r, Math.min(RESTART_PAUSE_MS, freshMs)));
      await start();
    }
    if (frames === before) await fresh;
    clearTimeout(timer);
    onNext = null;
    if (!last && failure) return { error: `the picture could not be taken (${failure})` };
    return pictureOfFrame(last, moment);
  };
  cdp.on("Page.screencastFrame", onFrame);
  const ready = start();
  let queue = ready;
  return {
    ready,
    picture: () => (queue = queue.then(take)),
    stop: () =>
      (queue = queue.then(async () => {
        ended = true;
        cdp.off?.("Page.screencastFrame", onFrame);
        await send("Page.stopScreencast").catch(() => {});
      })),
  };
}

/**
 * Whether a picture is of its reading's moment: taken, and not from more
 * than PICTURE_GAP_MS after the reading. A frame from before the reading is
 * what the screen was still showing (pictureOfFrame), however long before.
 * Returns the picture, or { error } saying why not.
 */
export function sameMoment(picture, readingAtMs, gapMs = PICTURE_GAP_MS) {
  if (!picture || picture.error) return picture ?? { error: "no picture" };
  const late = Math.round(picture.atMs - readingAtMs);
  return late > gapMs ? { error: `the picture came ${late} ms after the reading` } : picture;
}

/**
 * Reads the screen of `page` at `startedAt + AT_MS`. Never throws: returns
 * { raw, atMs } or { error }. A reading made while a new document replaced the
 * old one is tried once more at once. With `cdp` (the page's CDP session) the
 * screen is watched from this call on, so call it before the navigation
 * starts, and the reading is pictured the moment it has answered
 * (watchScreen: the frame on screen then, however long the page took to
 * answer): { raw, atMs, picture: { image, atMs } | { blank, atMs } | { error } }.
 * `screen`: a watchScreen already running, used instead and left running.
 * @param {import("playwright").Page} page
 */
export async function readAtFive(page, startedAt, { atMs = AT_MS, lateMs = LATE_MS, cdp = null, screen = null } = {}) {
  const own = !screen && cdp ? watchScreen(cdp, startedAt) : null;
  try {
    return await readAt(page, startedAt, { atMs, lateMs, screen: screen ?? own });
  } finally {
    await own?.stop();
  }
}

async function readAt(page, startedAt, { atMs, lateMs, screen }) {
  const wait = startedAt + atMs - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  // No document yet at five seconds (the site has not answered, or its page has not begun to arrive):
  // the visitor sees a blank screen. Asked now, since a reading asked for would wait for the document.
  if (!page.isClosed() && /^about:blank$/.test(page.url())) {
    const at = Date.now() - startedAt;
    return { raw: BLANK, atMs: at, ...(screen ? { picture: sameMoment(await screen.picture(), at) } : {}) };
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (page.isClosed()) return { error: "the page closed before five seconds" };
      const raw = await within(page.evaluate(readFirstScreen), READ_LIMIT_MS, "reading the screen");
      const at = Date.now() - startedAt;
      if (at > lateMs) return { error: `the page was too busy to read until ${(at / 1000).toFixed(1)} s` };
      return { raw, atMs: at, ...(screen ? { picture: sameMoment(await screen.picture(), at) } : {}) };
    } catch (e) {
      const msg = String(e?.message ?? e);
      if (attempt === 0 && /context was destroyed|navigat/i.test(msg)) continue;
      if (/took over/.test(msg)) return { error: "the page did not answer at five seconds" };
      return { error: `the screen could not be read (${msg.slice(0, 80)})` };
    }
  }
  return { error: "the page kept loading a new document at five seconds" };
}

/** Reads the settled screen of `page` now: { raw, atMs } or { error }. Never throws. */
export async function readNow(page, startedAt) {
  try {
    const raw = await within(page.evaluate(readFirstScreen), READ_LIMIT_MS, "reading the screen");
    return { raw, atMs: Date.now() - startedAt };
  } catch (e) {
    return { error: String(e?.message ?? e).slice(0, 80) };
  }
}

/**
 * The latest Largest Contentful Paint of the main frame's current document,
 * as Chrome reports it over `cdp` (PerformanceTimeline; nothing is added to
 * the page): `latest()` gives { lcpMs, seenAt } (lcpMs from `startedAt`,
 * seenAt the wall-clock time it was reported) or null. A new document in the
 * main frame starts over.
 */
export async function watchLargestPaint(cdp, startedAt) {
  let latest = null;
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const mainId = frameTree?.frame?.id;
  cdp.on("Page.frameNavigated", ({ frame }) => {
    if (frame && !frame.parentId) latest = null;
  });
  cdp.on("PerformanceTimeline.timelineEventAdded", ({ event }) => {
    if (event?.type !== "largest-contentful-paint" || (mainId && event.frameId && event.frameId !== mainId)) return;
    const d = event.lcpDetails ?? {};
    const sec = d.renderTime || d.loadTime || event.time;
    if (!sec) return;
    latest = { lcpMs: Math.round(sec * 1000 - startedAt), seenAt: Date.now() };
  });
  await cdp.send("Page.enable");
  await cdp.send("PerformanceTimeline.enable", { eventTypes: ["largest-contentful-paint"] });
  return { latest: () => latest };
}

/**
 * The phone's main-content moment, after its five-second reading: the visit
 * goes on until `endAt` (wall clock), and each new Largest Contentful Paint
 * that comes is pictured as soon as it is seen (within `pollMs`), so the last
 * one before the visit ends has its picture (`screen`: the visit's
 * watchScreen). When none came after the five-second reading (`at5AtMs`, else
 * its picture's time), the five-second picture stands for it (sameAsAt5).
 * `settled`: the last one had held for MAIN_QUIET_MS when the visit ended.
 * Returns { main, picture }: main { lcpMs, settled, sameAsAt5? } or { error };
 * picture as watchScreen gives it, or null.
 */
export async function mainMoment({ lcp, screen, startedAt, endAt, at5Picture = null, at5AtMs = null, quietMs = MAIN_QUIET_MS, pollMs = 100 }) {
  const at5Seen = at5Picture && !at5Picture.error ? startedAt + Math.max(at5Picture.atMs, at5AtMs ?? -Infinity) : -Infinity;
  let pictured = null;
  let picture = null;
  for (;;) {
    const l = lcp.latest();
    // A paint after the five-second picture, not yet pictured: pictured now.
    if (l && l !== pictured && l.seenAt > at5Seen) {
      pictured = l;
      picture = await screen.picture();
    }
    if (Date.now() >= endAt) break;
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(0, endAt - Date.now()))));
  }
  const l = lcp.latest();
  if (!l) return { main: { error: `no main content was painted by ${((endAt - startedAt) / 1000).toFixed(1)} s` }, picture: null };
  const settled = Date.now() - l.seenAt >= quietMs;
  // A paint seen after the last picture (in the last poll): pictured now.
  if (l !== pictured && l.seenAt > at5Seen) return { main: { lcpMs: l.lcpMs, settled }, picture: await screen.picture() };
  // Already painted when the five-second picture was taken: that picture shows it.
  if (!pictured && at5Picture && !at5Picture.error) return { main: { lcpMs: l.lcpMs, settled, sameAsAt5: true }, picture: at5Picture };
  return { main: { lcpMs: l.lcpMs, settled }, picture: picture ?? (await screen.picture()) };
}

/**
 * The phone's first five seconds: a separate visit to `url` in a fresh
 * context of `browser`, throttled as MOBILE, read at AT_MS with its picture,
 * then held to its end for the main content's moment and picture
 * (mainMoment), and closed. Returns { at5, main, pictures: { at5, main } } or { error };
 * never throws, and takes at most `limitMs` (the closing of the context
 * included, bounded too).
 * `isBlocked({ status, cfMitigated })`: whether the visit's main document
 * answered with a bot check or an error (the capture's own rule), which makes
 * the reading not measured.
 * @param {import("playwright").Browser} browser
 */
export async function readMobileFirstFive(browser, url, { name = "", userAgent, limitMs = MOBILE_LIMIT_MS, isBlocked = blockedAnswer } = {}) {
  let ctx = null;
  const run = async () => {
    ctx = await browser.newContext({
      viewport: { width: MOBILE.width, height: MOBILE.height },
      deviceScaleFactor: MOBILE.scale,
      isMobile: true,
      hasTouch: true,
      userAgent: mobileUA(userAgent),
      ignoreHTTPSErrors: true,
    });
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: MOBILE.latencyMs,
      downloadThroughput: (MOBILE.downKbps * 1024) / 8,
      uploadThroughput: (MOBILE.upKbps * 1024) / 8,
    });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: MOBILE.cpuSlowdown });
    const doc = { status: 0, cfMitigated: "" };
    page.on("response", (res) => {
      try {
        if (res.request().isNavigationRequest() && res.request().frame() === page.mainFrame()) {
          doc.status = res.status();
          doc.cfMitigated = res.headers()["cf-mitigated"] ?? "";
        }
      } catch {
        /* a response without a frame: not the document */
      }
    });
    const startedAt = Date.now();
    const lcp = await watchLargestPaint(cdp, startedAt);
    // The screen is watched from before the navigation, so every picture has the frames that came before it.
    const screen = watchScreen(cdp, startedAt);
    await screen.ready;
    page.goto(url, { waitUntil: "commit", timeout: limitMs }).catch(() => {});
    const r = await readAtFive(page, startedAt, { screen });
    // Nothing had answered by five seconds: a blank screen is what a visitor sees, unless the answer
    // that comes is a bot check or an error, which is about this visit, not the site. A few seconds tell.
    const until = Date.now() + ANSWER_WAIT_MS;
    while (doc.status === 0 && Date.now() < until && !page.isClosed()) await new Promise((res) => setTimeout(res, 200));
    if (isBlocked(doc) || CHECK_TEXT.test(String(r.raw?.text ?? "")))
      return { error: doc.status >= 400 ? `the second visit was answered with HTTP ${doc.status}${doc.cfMitigated ? ` (${doc.cfMitigated})` : ""}` : "the second visit was answered with a bot check" };
    if (r.error) return { error: r.error };
    const at5 = screenReading(r.raw, { name, atMs: r.atMs });
    const { main, picture } = await mainMoment({ lcp, screen, startedAt, endAt: startedAt + limitMs - MAIN_MARGIN_MS, at5Picture: r.picture, at5AtMs: r.atMs });
    return { at5, main, pictures: { at5: r.picture ?? null, main: picture } };
  };
  try {
    return await within(run(), limitMs, "the mobile visit");
  } catch (e) {
    return { error: String(e?.message ?? e).slice(0, 120) };
  } finally {
    if (ctx) await within(ctx.close(), 10000, "closing the mobile visit").catch(() => {});
  }
}
