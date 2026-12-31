// @ts-check
// Which pictures of a person the photo stage looks at, and where each is
// shown. Nobody labels them by hand: a label goes stale the day the person
// moves a photo. They are found in the data, every time an audit runs:
//
//   the GitHub avatar            from the account's id; always "GitHub avatar"
//   the profile's photo          the avatar or the uploaded photo, whichever
//                                the owner chose for their PortfolioRank
//                                profile; an upload not in use is not looked at
//   pictures on their site      found by the browser capture (./capture.mjs):
//                                the likeliest picture of a person on the
//                                first screen, and up to two more further down
//
// Finding a picture of a person on a page is a guess from layout (portraitScan
// collects what the page shows, pickPortraits chooses): no face is detected and
// nobody is identified. So a site picture goes to the photo stage marked
// `found`, the model says what each picture is, and code drops a found picture
// that is not one person (./photo.mjs). Two files that are byte for byte the
// same are one picture shown in several places.
import { sha256Hex } from "./image.mjs";

/**
 * A picture the capture kept from the site.
 * @typedef {{ id: string, label: string, data: Uint8Array, where: string, firstScreen: boolean,
 *   shownWidth: number, shownHeight: number, alt: string, src: string,
 *   fileWidth?: number, fileHeight?: number, onPhone?: boolean | null }} SitePortrait `data` is the picture as the page
 *   draws it (its CSS filter, its crop); fileWidth and fileHeight are the size of the file behind it. onPhone: false
 *   when the page hides it at phone width, null when the phone's page does not have it at all
 */

/**
 * What portraitScan reports for one image on the page.
 * @typedef {{ index: number, src: string, alt: string, width: number, height: number, top: number,
 *   firstScreen: boolean, round: boolean, hint: boolean, named: boolean, inAbout: boolean, inWork: boolean,
 *   repeated: number, background: boolean, filter?: string, fit?: string, position?: string }} PortraitCandidate
 *   filter: every CSS filter it is drawn through, its own and its ancestors', "" for none
 */

/** What a filter does to a picture, in words; "" when it changes nothing worth saying. */
export function filterWords(/** @type {string | undefined} */ filter) {
  const words = [];
  for (const m of String(filter ?? "").matchAll(/([a-z-]+)\(([^()]*)\)/g)) {
    const n = m[2].trim().endsWith("%") ? parseFloat(m[2]) / 100 : parseFloat(m[2]);
    if (m[1] === "grayscale" && n >= 0.5) words.push("in black and white");
    else if (m[1] === "sepia" && n >= 0.3) words.push("in brown tones");
    else if (m[1] === "blur" && n >= 1) words.push("blurred");
    else if (m[1] === "invert" && n >= 0.5) words.push("with inverted colours");
    else if (m[1] === "hue-rotate" && n) words.push("with shifted colours");
    else if (m[1] === "saturate" && (n < 0.6 || n > 1.6)) words.push(n < 1 ? "with faded colours" : "with stronger colours");
    else if (m[1] === "brightness" && (n < 0.8 || n > 1.25)) words.push(n < 1 ? "darkened" : "brightened");
  }
  return [...new Set(words)].join(", ");
}

/**
 * Runs in the page (Playwright page.evaluate): every image that could be a
 * picture of a person, with what the layout says about it. Marks each
 * element data-presence-portrait="<index>" so the capture can photograph it.
 * Self-contained: it is sent to the browser as source.
 * @param {{ name: string }} about
 * @returns {{ viewHeight: number, candidates: PortraitCandidate[] }}
 */
export function portraitScan({ name }) {
  const HINT = /(^|[^a-z])(avatar|profile|headshot|portrait|selfie|me|myself|author|face|mugshot|hero[-_ ]?(?:img|image|photo|pic)|about[-_ ]?(?:img|image|photo|pic)|photo[-_ ]?of[-_ ]?me)([^a-z]|$)/i;
  const WORK = /project|work|portfolio|case|testimonial|client|review|team|blog|post|article|sponsor|logo|partner|gallery|card|carousel|slider/i;
  const ABOUT = /about|hero|intro|bio|home|landing|header|banner|whoami|me(?![a-z])/i;
  const nameParts = String(name ?? "").toLowerCase().split(/\s+/).filter((w) => w.length >= 3);
  const visible = (/** @type {Element} */ el) => {
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.2;
  };
  /** Words that describe where an element sits: its own and its ancestors' ids and classes, and the nearest section's heading. */
  const context = (/** @type {Element} */ el) => {
    const words = [];
    let depth = 0;
    for (let e = /** @type {Element | null} */ (el); e && e !== document.body && depth < 8; e = e.parentElement, depth++) {
      words.push(e.id ?? "", typeof e.className === "string" ? e.className : "");
    }
    const section = el.closest("section, article, header, footer, aside, main > div");
    const heading = section?.querySelector("h1, h2, h3");
    return { own: words.slice(0, 4).join(" "), around: `${words.join(" ")} ${section?.id ?? ""} ${(heading?.textContent ?? "").slice(0, 80)}` };
  };
  /** Whether the element, or a box clipping it of about its size, is drawn round or well rounded. */
  const isRound = (/** @type {Element} */ el, /** @type {DOMRect} */ b) => {
    const side = Math.min(b.width, b.height);
    let depth = 0;
    for (let e = /** @type {Element | null} */ (el); e && depth < 4; e = e.parentElement, depth++) {
      const eb = e.getBoundingClientRect();
      if (depth > 0 && (eb.width > b.width * 1.25 || eb.height > b.height * 1.25)) break;
      const cs = getComputedStyle(e);
      if (depth > 0 && cs.overflow === "visible") continue;
      const r = parseFloat(cs.borderTopLeftRadius) || 0;
      const px = cs.borderTopLeftRadius.trim().endsWith("%") ? (r / 100) * side : r;
      if (px >= side * 0.3) return true;
      if (cs.clipPath && /circle|ellipse/.test(cs.clipPath)) return true;
    }
    return false;
  };
  /** Every filter the element is drawn through: its own, then its ancestors'. */
  const filterOf = (/** @type {Element} */ el) => {
    const list = [];
    for (let e = /** @type {Element | null} */ (el); e; e = e.parentElement) {
      const f = getComputedStyle(e).filter;
      if (f && f !== "none") list.push(f);
    }
    return list.join(" ").slice(0, 300);
  };
  /** @type {{ el: Element, src: string, alt: string, background: boolean }[]} */
  const found = [];
  for (const img of document.images) found.push({ el: img, src: img.currentSrc || img.src || "", alt: img.alt ?? "", background: false });
  for (const el of document.querySelectorAll("div, span, a, figure, section > *")) {
    const bg = getComputedStyle(el).backgroundImage;
    const m = /url\(["']?([^"')]+)["']?\)/.exec(bg ?? "");
    if (m && !el.querySelector("img")) found.push({ el, src: new URL(m[1], location.href).href, alt: el.getAttribute("aria-label") ?? el.getAttribute("title") ?? "", background: true });
  }
  /** @type {Map<string, number>} */
  const sizes = new Map();
  const rows = [];
  for (const f of found) {
    const b = f.el.getBoundingClientRect();
    if (b.width < 72 || b.height < 72 || !visible(f.el)) continue;
    const ratio = b.width / b.height;
    // A picture of a person is square or upright; a wide one is a banner or a screenshot.
    if (ratio < 0.5 || ratio > 1.5) continue;
    if (b.width > innerWidth * 0.8) continue;
    if (!f.src || /^data:image\/svg|\.svg(\?|#|$)/i.test(f.src)) continue;
    const key = `${Math.round(b.width / 8)}x${Math.round(b.height / 8)}`;
    sizes.set(key, (sizes.get(key) ?? 0) + 1);
    rows.push({ ...f, b, key });
  }
  /** @type {PortraitCandidate[]} */
  const candidates = [];
  rows.forEach((r, index) => {
    const ctx = context(r.el);
    let file = "";
    try {
      file = decodeURIComponent(new URL(r.src).pathname.split("/").pop() ?? "");
    } catch {}
    const words = `${r.alt} ${ctx.own} ${file}`;
    const alt = r.alt.toLowerCase();
    const named = nameParts.length > 0 && nameParts.some((w) => alt.includes(w) || file.toLowerCase().includes(w));
    r.el.setAttribute("data-presence-portrait", String(index));
    candidates.push({
      index,
      src: r.src.slice(0, 2000),
      alt: r.alt.replace(/\s+/g, " ").trim().slice(0, 200),
      width: r.b.width,
      height: r.b.height,
      top: r.b.top + scrollY,
      firstScreen: r.b.top + scrollY + r.b.height * 0.5 < innerHeight,
      round: isRound(r.el, r.b),
      hint: HINT.test(words),
      named,
      inAbout: ABOUT.test(ctx.around),
      inWork: WORK.test(ctx.around),
      repeated: sizes.get(r.key) ?? 1,
      background: r.background,
      filter: filterOf(r.el),
      fit: r.background ? "" : getComputedStyle(r.el).objectFit,
      position: r.background ? "" : getComputedStyle(r.el).objectPosition,
    });
  });
  return { viewHeight: innerHeight, candidates };
}

/** How likely a candidate is a picture of the site's owner: layout signals only. */
export function portraitScore(/** @type {PortraitCandidate} */ c) {
  const area = Math.min(c.width * c.height, 400 * 400) / (400 * 400);
  return (c.named ? 3 : 0) + (c.hint ? 2 : 0) + (c.round ? 2 : 0) + (c.firstScreen ? 2 : 0) + (c.inAbout ? 1 : 0) + area - (c.inWork ? 2 : 0) - (c.background ? 0.5 : 0);
}

/**
 * The candidates to keep, best first: the likeliest picture of a person on
 * the first screen, then the others that say so themselves (drawn round,
 * named or described as a picture of the person). Left out: one of a row of
 * three or more images of the same size (a grid of projects, logos or
 * testimonials) unless it carries the person's name, and an image inside a
 * projects, work or testimonials section with nothing else pointing at it.
 * @param {PortraitCandidate[]} candidates
 * @param {{ max?: number }} [options]
 * @returns {PortraitCandidate[]}
 */
export function pickPortraits(candidates, { max = 3 } = {}) {
  const usable = (candidates ?? []).filter((c) => {
    if (c.repeated >= 3 && !c.named) return false;
    if (c.inWork && !c.named && !c.hint && !c.round) return false;
    return true;
  });
  const byScore = (/** @type {PortraitCandidate} */ a, /** @type {PortraitCandidate} */ b) => portraitScore(b) - portraitScore(a) || b.width * b.height - a.width * a.height || a.top - b.top;
  // On the first screen a portrait needs little else to count: it is where people put their face.
  const top = usable.filter((c) => c.firstScreen && portraitScore(c) >= 2.2 && (c.named || c.hint || c.round || !c.inWork)).sort(byScore)[0];
  const rest = usable.filter((c) => c !== top && (c.named || c.hint || c.round) && portraitScore(c) >= 3).sort(byScore);
  /** @type {PortraitCandidate[]} */
  const out = [];
  const seen = new Set();
  for (const c of [...(top ? [top] : []), ...rest]) {
    const key = c.src.replace(/[?#].*$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
    if (out.length >= max) break;
  }
  return out;
}

export const SHOWN = { github: "GitHub avatar", profile: "PortfolioRank profile" };

/** The GitHub user id inside an avatar address, or null. */
export const avatarUserId = (/** @type {string} */ url) => /^https:\/\/avatars\.githubusercontent\.com\/u\/(\d{1,12})(?:[?#/]|$)/i.exec(String(url ?? ""))?.[1] ?? null;

/**
 * The pictures for the photo stage, each with where it is shown.
 * @param {{
 *   avatar?: { data: Uint8Array, userId?: string | null } | null,
 *   upload?: { data: Uint8Array } | null,
 *   portraits?: SitePortrait[],
 *   siteHost?: string,
 * }} from `upload` is the uploaded photo, given only while it is the one in use
 * @returns {Promise<import("./types").PhotoInput[]>}
 */
export async function discoverPhotos({ avatar = null, upload = null, portraits = [], siteHost = "" }) {
  /** @type {(import("./types").PhotoInput & { hash: string })[]} */
  const out = [];
  /** Adds a picture, or its places to the picture already there when the bytes are the same. */
  const add = async (/** @type {import("./types").PhotoInput} */ p) => {
    const hash = p.image.data ? await sha256Hex(p.image.data) : `${p.image.id}`;
    const same = out.find((o) => o.hash === hash);
    if (!same) return void out.push({ ...p, hash });
    for (const place of p.shownOn) if (!same.shownOn.includes(place)) same.shownOn.push(place);
    if (p.uploaded) same.uploaded = true;
    // A picture we were handed, or that is the avatar, needs no confirming.
    if (!p.found) delete same.found;
  };
  if (avatar) await add({ image: { id: "avatar-github", label: "GitHub avatar, as GitHub serves it", data: avatar.data }, shownOn: [SHOWN.github, ...(upload ? [] : [SHOWN.profile])] });
  if (upload) await add({ image: { id: "photo-upload", label: "The photo they uploaded to their PortfolioRank profile", data: upload.data }, shownOn: [SHOWN.profile], uploaded: true });
  const host = siteHost || "their site";
  for (const p of portraits ?? []) {
    const place = `${host} ${p.where}${p.onPhone === false ? " (not on phones)" : ""}`;
    // The site serves the GitHub avatar straight from GitHub: the same picture by its address.
    const id = avatarUserId(p.src);
    const gh = out.find((o) => o.image.id === "avatar-github");
    if (gh && id && avatar?.userId && id === String(avatar.userId)) {
      if (!gh.shownOn.includes(place)) gh.shownOn.push(place);
      continue;
    }
    await add({ image: { id: p.id, label: p.label, data: p.data }, shownOn: [place], found: true, ...(p.fileWidth && p.fileHeight ? { fileSize: { width: p.fileWidth, height: p.fileHeight } } : {}) });
  }
  return out.map((p) => ({ image: p.image, shownOn: p.shownOn, ...(p.uploaded ? { uploaded: true } : {}), ...(p.found ? { found: true } : {}), ...(p.fileSize ? { fileSize: p.fileSize } : {}) }));
}
