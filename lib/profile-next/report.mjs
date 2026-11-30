// The redesigned profile's report (app/p/[slug]/next, the owner's "Banner"
// pick): what code measured about a portfolio, card by card, and "What we
// recommend changing", made from exactly the findings the cards show. Pure:
// no request, no model. Only what the product measures today is here, from
// the same saved checks the automated checks read (lib/tiers-store.mjs
// checkSources):
//
//   inspect   the polish fetch (cache inspect:<url>, app/api/inspect): share
//             image, search description, HTTPS and own domain, resume,
//             contact, GitHub, footer year
//   facts     the capture's measured facts (portfolios.facts, pipeline/facts.mjs):
//             resume, GitHub, contact, project links, footer year, site builder,
//             and the cookie check's reading (facts.privacy, lib/cookie-check.mjs),
//             and the first five seconds (facts.first_five, pipeline/first-five.mjs),
//             and the design reading (facts.design, pipeline/design.mjs),
//             and the writing reading (facts.writing, pipeline/writing.mjs)
//   psi       one Lighthouse run on mobile (cache psi:<url>, lib/tools/psi.ts),
//             and the desktop one (psi-desktop:<url>) for the first five seconds'
//             main content row
//
// No score and no points: a presence check reads yes or no, a measured thing
// shows its number. A fact nobody measured is left out, never shown as a
// placeholder, and a card with nothing measured is left out with it.
//
// Adding a card: write a builder (below) that returns
//   { id, name, kind, wide?, data, findings: [{ fix, prompt }] }
// and add it to CARD_BUILDERS; the page draws it with the body for its
// `kind` (components/profile-next/ProfileNext.tsx CardBody). Each finding is one
// thing to fix: the card's "N things to fix" counts them, and their `fix`
// and `prompt` sentences become the recommendations, in card order.
//
// When something was measured is the time its row was saved: the cache
// table's `at` for the polish check and Lighthouse (lib/cache.ts; the saved
// value itself carries no time), and the facts' own `measured_at`.
import { MIN_PROJECT_LINKS, newProjectRule, projectLinksPass, projectLinksText } from "../../pipeline/facts.mjs";
import { STALE_FOOTER_YEARS } from "../../pipeline/rubric.mjs";
import { cookieCheckView } from "../cookie-check.mjs";
import { animationKinds, isDarkHex } from "../../pipeline/design.mjs";
import { BODY_MIN_PX, LINE_MAX_CHARS, LINE_MIN_CHARS, PARA_MAX, SMALL_SHARE_MIN, WORDS_MAX, comfortable } from "../../pipeline/writing.mjs";

/**
 * One card of the report: `kind` picks how the page draws `data`; each finding is one thing to fix.
 * `notice`: what the card notes that is not a fix (shown in place of "Nothing to fix").
 * `wide`: the card runs the full width above the columns on wide screens.
 * `tally`: false for a card that is shown, never counted (its tile says nothing).
 * @typedef {{ id: string, name: string, kind: string, data: Record<string, any>, findings: { fix: string, prompt: string }[], notice?: string | null, wide?: boolean, tally?: boolean }} Card
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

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

/** PageSpeed Insights for an address, on mobile: where "Run this test yourself" goes. */
export const pageSpeedUrl = (url) => `https://pagespeed.web.dev/analysis?url=${encodeURIComponent(url)}&form_factor=mobile`;

/** A Lighthouse score's state: 90 and up is good, 50 to 89 needs work, under 50 is poor. */
export const scoreState = (n) => (n >= 90 ? "yes" : n >= 50 ? "warn" : "no");

// ---------------------------------------------------------------- First five seconds

/** The card's caption (the owner's round 7 preview, FIRST5_CAP), true to how pipeline/first-five.mjs reads the screen. */
export const FIRST_FIVE_CAPTION =
  "The first screen only, with no scrolling, read by code five seconds after the page starts loading. Mobile on a typical mobile connection, Desktop on a fast one.";

/** Largest Contentful Paint at or under this many seconds is good (Google's threshold). */
export const LCP_GOOD_S = 2.5;

/** A stored Lighthouse result's Largest Contentful Paint in seconds (one decimal), or null. */
export function lcpSeconds(result) {
  if (result?.ok !== true || !Array.isArray(result.metrics)) return null;
  const m = result.metrics.find((x) => x?.id === "largest-contentful-paint");
  if (!m) return null;
  if (typeof m.numeric === "number" && Number.isFinite(m.numeric)) return Math.round(m.numeric / 100) / 10;
  const s = /^([\d.]+)\s*s$/.exec(String(m.value ?? "").trim());
  return s ? Number(s[1]) : null;
}

/** How many Lighthouse runs a stored result holds (lib/psi-runs.mjs runCount): `runs`, or 1 for an old row. */
const runsOf = (result) => (Number.isInteger(result?.runs) && result.runs > 0 ? result.runs : 1);

const NOT_MEASURED = { v: "Not measured", st: "info" };

/**
 * The first five seconds (facts.first_five, pipeline/first-five.mjs): what the
 * first screen shows five seconds after the page starts loading, Mobile and
 * Desktop side by side, and when the main content appears (Largest Contentful
 * Paint from the stored Lighthouse results, a row only when one exists). The
 * card is shown, never counted (the owner's round 7: no tally of any kind),
 * but on mobile a name that is not on the first screen and a screen still on
 * an intro are recommendations. Null when neither view was read.
 */
function firstFiveCard({ facts, firstFive, psi, psiDesktop }) {
  const ff = firstFive ?? facts?.first_five ?? null;
  const read = (v) => (v?.state === "measured" && v.at5 && typeof v.at5 === "object" ? v : null);
  const fm = read(ff?.mobile);
  const fd = read(ff?.desktop);
  if (!fm && !fd) return null;
  const cell = (view, f) => (view ? f(view) : NOT_MEASURED);
  const yn = (yes, goodWhenYes = true) => ({ v: yes ? "Yes" : "No", st: yes === goodWhenYes ? "yes" : "no" });
  const said = (v) => ({ v: v.at5.biggest ? `“${v.at5.biggest}”` : "Nothing readable yet", st: "info", quote: true });
  const rows = [
    { id: "says", label: "The first screen says", def: "The biggest text on screen at that moment, quoted.", m: cell(fm, said), d: cell(fd, said) },
    { id: "name", label: "Your name is visible", m: cell(fm, (v) => yn(Boolean(v.at5.nameHit))), d: cell(fd, (v) => yn(Boolean(v.at5.nameHit))) },
    { id: "way", label: "A way to reach you or see your work is visible", m: cell(fm, (v) => yn(Boolean(v.at5.way))), d: cell(fd, (v) => yn(Boolean(v.at5.way))) },
    // "loading", not "loader": a nearly empty screen at five seconds can be an intro or a slow load; the reading cannot tell which.
    { id: "intro", label: "Still on an intro or loading", m: cell(fm, (v) => yn(v.intro === true, false)), d: cell(fd, (v) => yn(v.intro === true, false)) },
  ];
  const lm = lcpSeconds(psi);
  const ld = lcpSeconds(psiDesktop);
  if (lm != null || ld != null) {
    const lcp = (s) => (s == null ? NOT_MEASURED : { v: `${s.toFixed(1)} s`, st: s <= LCP_GOOD_S ? "yes" : "warn" });
    const how = (r) => (runsOf(r) >= 2 ? "the average of two runs" : "one run");
    const [hm, hd] = [lm != null ? how(psi) : null, ld != null ? how(psiDesktop) : null];
    const runs = hm && hd && hm !== hd ? ` (Mobile: ${hm}; Desktop: ${hd})` : `, ${hm ?? hd}`;
    rows.push({ id: "lcp", label: "Main content appears after", def: `From Google Lighthouse${runs}. Under ${LCP_GOOD_S} seconds is good.`, m: lcp(lm), d: lcp(ld) });
  }
  const why = (label, v) => (v?.state === "not-measured" ? `${label} was not measured: ${String(v.reason ?? "it could not be read").replace(/\.$/, "")}.` : null);
  const notes = [why("Mobile", ff?.mobile), why("Desktop", ff?.desktop)].filter(Boolean);

  const findings = [];
  if (fm && !fm.at5.nameHit)
    findings.push({
      fix: "Show your name on the first screen on mobile.",
      prompt: `Show my name on the first screen on mobile. Five seconds after the page starts loading on mobile, the first screen does not show my name (${fm.at5.biggest ? `the biggest text there is "${fm.at5.biggest}"` : "nothing readable shows there yet"}). Put my name near the top of the hero so it shows without scrolling at 390 px wide.`,
    });
  if (fm && fm.intro === true)
    findings.push({
      fix: "Shorten or remove the intro: on mobile the first screen is still loading after five seconds.",
      prompt:
        "Shorten or remove the intro. Five seconds after loading on mobile over a slow 4G connection, the first screen is still on an intro or still loading. Show the real page within the first second or two, or remove the intro.",
    });
  const times = [fm?.at, fd?.at].map((t) => Date.parse(String(t ?? ""))).filter(Number.isFinite);
  return {
    id: "first5",
    name: "First five seconds",
    kind: "first5",
    wide: true,
    tally: false,
    data: { caption: FIRST_FIVE_CAPTION, rows, notes, measuredAt: times.length ? Math.max(...times) : null },
    findings,
  };
}

// ---------------------------------------------------------------- Design

/** "1.98", "3.3", "21": a ratio as the card writes it. */
const ratioText = (n) => String(Math.round(Number(n) * 100) / 100);

/**
 * The design (facts.design, pipeline/design.mjs): the page's main colours
 * with their share of the screen, its text contrast by WCAG 2.x, whether it
 * is light or dark and whether it offers the other, and its animation (the
 * owner's round 7 "Design" card, without its browse filter sentences: there
 * are no browse filters). Shown, never counted (no tally), but text that falls
 * short of the contrast minimum is a recommendation. Null when the capture has
 * no measured reading.
 */
function designCard({ facts, design }) {
  const d = design ?? facts?.design ?? null;
  if (d?.state !== "measured") return null;
  const rows = [];
  const findings = [];

  const c = d.contrast;
  if (c && typeof c.checked === "number" && (c.checked > 0 || c.unknown > 0)) {
    const one = c.unknown === 1;
    const notChecked = !c.unknown
      ? ""
      : c.checked
        ? `${c.unknown} more ${one ? "sits" : "sit"} on a picture or gradient and ${one ? "was" : "were"} not checked.`
        : one
          ? "The one text block sits on a picture or gradient and was not checked."
          : `All ${c.unknown} text blocks sit on a picture or gradient and were not checked.`;
    const w = c.failed > 0 && c.worst ? c.worst : null;
    const named = w && /[\p{L}\p{N}]/u.test(String(w.text ?? ""));
    /** The detail as parts: text, and the worst block's colours as a sample ("Aa" in its own colours). */
    const more = w
      ? [
          { t: `Worst: ${named ? `“${w.text}”` : "a block with no readable words"} ` },
          { chip: { fg: w.fg, bg: w.bg } },
          { t: ` ${ratioText(w.ratio)} to 1, where ${ratioText(w.need)} to 1 is the minimum.${notChecked ? ` ${notChecked}` : ""}` },
        ]
      : [{ t: [c.checked ? `All ${c.checked} blocks on a plain background pass.` : "", notChecked].filter(Boolean).join(" ") }];
    rows.push({
      id: "contrast",
      label: "Text contrast",
      def: "How clearly text stands out from its background.",
      value: !c.checked ? "Not checked" : c.failed === 0 ? "Passes" : `${c.failed} of ${c.checked} blocks fall short`,
      st: !c.checked ? "info" : c.failed === 0 ? "yes" : "warn",
      more,
    });
    if (w)
      findings.push({
        fix: `Fix text contrast: ${c.failed} of the ${c.checked} text blocks ${c.failed === 1 ? "falls" : "fall"} below the minimum.`,
        prompt: `Fix text contrast. ${c.failed} of the ${c.checked} text blocks on a plain background ${c.failed === 1 ? "falls" : "fall"} below the WCAG minimum; the worst is ${named ? `the text "${w.text}"` : "a block of text (with no readable words)"}, ${w.fg} on ${w.bg}, at ${ratioText(w.ratio)} to 1 where ${ratioText(w.need)} to 1 is needed. Adjust those colours until each block meets the minimum.`,
      });
  }

  // Light or dark: the colour behind the first screen, else the screen's main colour.
  const bg = d.pageBg ?? d.colours?.[0]?.hex ?? null;
  const dark = isDarkHex(bg);
  if (dark != null)
    rows.push({
      id: "theme",
      label: "Light or dark",
      // Whether it follows the device unread (a picture behind the page on a moving screen): neither "follows" nor "only".
      value: `${dark ? "Dark" : "Light"}${d.toggle ? `, with a ${dark ? "light" : "dark"} switch` : d.followsSystem === true ? ", follows the device" : d.followsSystem === false ? " only" : ""}`,
      st: "info",
    });

  const mo = d.motion;
  if (mo && typeof mo === "object") {
    const kinds = animationKinds(mo);
    const calm = mo.reducedMotionRules > 0 ? "Calms down for visitors who ask for less motion." : "No setting found for visitors who ask for less motion.";
    rows.push({
      id: "anim",
      label: "Animation",
      value: kinds.length ? "Yes" : "None found",
      st: "info",
      more: kinds.length ? [{ t: `${kinds.join(", ").replace(/^./, (x) => x.toUpperCase())}. ${calm}` }] : null,
    });
  }

  const colours = Array.isArray(d.colours) ? d.colours.filter((x) => /^#[0-9a-f]{6}$/i.test(String(x?.hex)) && typeof x.share === "number") : [];
  if (!colours.length && !rows.length) return null;
  const at = Date.parse(String(d.at ?? ""));
  return {
    id: "design",
    name: "Design",
    kind: "design",
    tally: false,
    data: { colours, rows, measuredAt: Number.isFinite(at) ? at : null },
    findings,
  };
}

// ---------------------------------------------------------------- Writing

/** "1,234": a count as the card writes it. */
const countText = (n) => String(Math.round(Number(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
/** "16", "15.5", "1.61": a measure without trailing zeros. */
const measureText = (n, d = 2) => String(Math.round(Number(n) * 10 ** d) / 10 ** d);
const isNum = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;

/**
 * The writing (facts.writing, pipeline/writing.mjs): a sample of the body
 * text drawn at its measured size, line height and line length, then how many
 * words the home page has, its average paragraph, its body text, its line
 * length on a phone and whether it links a blog (the owner's round 7 "Writing"
 * card, without its browse filter sentence: there are no browse filters).
 * Shown, never counted (no tally); small body text and a long home page are
 * recommendations, as the preview has them. A row not measured is left out;
 * the card is null when the capture has no measured reading.
 */
function writingCard({ facts, writing }) {
  const w = writing ?? facts?.writing ?? null;
  if (w?.state !== "measured") return null;
  const rows = [];
  const findings = [];
  const px = isNum(w.bodySize) ? w.bodySize : null;
  const lh = isNum(w.lineHeight) ? w.lineHeight : null;
  const cpl = isNum(w.charsPerLine) ? Math.round(w.charsPerLine) : null;
  const small = typeof w.smallTextShare === "number" && Number.isFinite(w.smallTextShare) ? w.smallTextShare : null;
  const manySmall = small != null && small >= SMALL_SHARE_MIN;

  if (typeof w.words === "number" && Number.isFinite(w.words) && w.words >= 0) {
    rows.push({ id: "words", label: "Words on the home page", value: countText(w.words), st: w.words <= WORDS_MAX ? "yes" : "warn", more: "Under about 1,000 reads easily." });
    if (w.words > WORDS_MAX)
      findings.push({
        fix: `Shorten the home page: it has ${countText(w.words)} words.`,
        prompt: `Shorten the home page. It has ${countText(w.words)} words. Move detail to sub-pages so the home page stays under about 1,000.`,
      });
  }
  if (typeof w.paragraphs === "number") {
    const para = isNum(w.avgPara) ? Math.round(w.avgPara) : null;
    rows.push({
      id: "para",
      label: "Average paragraph",
      value: para ? `${countText(para)} words` : "No paragraphs",
      st: para && para <= PARA_MAX ? "yes" : "info",
      more: "Under about 60 words is easy to scan on mobile.",
    });
  }
  if (px) {
    const comfy = comfortable(px, lh);
    const feel = comfy ? "comfortable" : px < BODY_MIN_PX ? "small" : "tight";
    // Small words on a phone are this row's too: the recommendation it makes is shown here.
    const smallNote = manySmall ? ` On mobile, ${Math.round(small)}% of the words are under 12 px (repeated text counted once).` : "";
    rows.push({
      id: "body",
      label: "Body text",
      value: `${measureText(px, 1)} px, ${feel}`,
      st: comfy && !manySmall ? "yes" : "warn",
      more: `${lh ? `Line height ${measureText(lh)}. ` : ""}Comfortable is 16 px or larger with a line height of 1.4 to 1.8.${smallNote}`,
    });
    if (manySmall)
      findings.push({
        fix: `Make the text larger on mobile: ${Math.round(small)}% of the words are under 12 px.`,
        prompt: `Make the text larger on mobile. ${Math.round(small)}% of the words are under 12 px (repeated text counted once)${px < BODY_MIN_PX ? `, and the most common size is ${measureText(px, 1)} px` : ""}. Make body text at least 16 px with a line height of 1.4 to 1.8, and keep all text at 12 px or more.`,
      });
    else if (px < BODY_MIN_PX)
      findings.push({
        fix: `Raise the body text size: the most common size is ${measureText(px, 1)} px.`,
        prompt: `Raise the body text size. The most common text size is ${measureText(px, 1)} px; make it at least 16 px with a line height of 1.4 to 1.8.`,
      });
  }
  if (cpl)
    rows.push({
      id: "line",
      label: "Line length on mobile",
      value: `${cpl} characters`,
      st: cpl >= LINE_MIN_CHARS && cpl <= LINE_MAX_CHARS ? "yes" : "info",
      more: "30 to 50 characters a line is comfortable on mobile.",
    });
  // A blog: its address opens in a new tab; only an http(s) one is ever linked.
  const blogHref = typeof w.blog?.href === "string" && /^https?:\/\//i.test(w.blog.href) ? w.blog.href : null;
  rows.push({ id: "blog", label: "Blog", value: blogHref ? "Yes" : "No", st: "info", href: blogHref });

  if (!px && rows.length <= 1) return null;
  const at = Date.parse(String(w.at ?? ""));
  return {
    id: "writing",
    name: "Writing",
    kind: "writing",
    tally: false,
    data: { sample: px ? { px, lineHeight: lh, charsPerLine: cpl } : null, rows, measuredAt: Number.isFinite(at) ? at : null },
    findings,
  };
}

// ---------------------------------------------------------------- Basics

/**
 * The presence checks: each { id, label, chip, value, st, explain }, `st`
 * "yes" or "no" ("info" for a fact that is not a fault). GitHub is a button in
 * the header when found, so it is listed here only when it is missing.
 */
function basicsCard({ inspect, facts, now }) {
  const ins = inspect?.ok === true ? inspect : null;
  const items = [];
  const findings = [];
  const add = (item, finding) => {
    items.push(item);
    if (finding) findings.push(finding);
  };

  const github = bool(facts?.github, ins ? Boolean(ins.githubUrl || ins.hasGithubLink) : null);
  if (github === false)
    add(
      { id: "github", icon: "github", label: "GitHub link", chip: "GitHub link", value: "None found", st: "no", explain: "No link to a GitHub profile was found on the home page." },
      {
        fix: "Link your GitHub profile from the home page.",
        prompt: "Link my GitHub profile. No link to a GitHub profile (github.com/<user>) was found on the home page. Add one in the navigation or the footer. Done when it is on the home page.",
      },
    );

  const resume = bool(facts?.resume, ins?.hasResume);
  if (resume != null)
    add(
      { id: "resume", icon: "resume", label: "Resume", chip: "Resume", value: resume ? "Yes" : "None found", st: resume ? "yes" : "no", explain: resume ? "A link to a resume or CV is on the home page." : "No link to a resume or CV was found on the home page." },
      resume
        ? null
        : {
            fix: "Link your resume from the home page.",
            prompt: "Link my resume. No link to a resume or CV was found on the home page. Add one in the navigation or the hero, to a PDF or a page. Done when a link whose text or address says resume or CV is on the home page.",
          },
    );

  const contact = bool(facts?.contact, ins ? Boolean(ins.hasContact || ins.linkedinUrl) : null);
  if (contact != null)
    add(
      { id: "contact", icon: "mail", label: "A way to reach them", chip: "A way to reach them", value: contact ? "Yes" : "None found", st: contact ? "yes" : "no", explain: contact ? "An email link, a contact form or a LinkedIn link is on the home page." : "No email link, contact form or LinkedIn link was found on the home page." },
      contact
        ? null
        : {
            fix: "Add a way to reach you: an email link, a contact form or LinkedIn.",
            prompt: "Add a way to reach me. No email link, contact form or LinkedIn link was found on the home page. Add a mailto: link or a contact form. Done when it is on the home page.",
          },
    );

  if (ins) {
    const loads = ins.ogImageLoads === true;
    const named = Boolean(ins.ogImage);
    add(
      {
        id: "share",
        icon: "image",
        label: "Share image",
        chip: "Share image",
        value: loads ? "Yes" : named ? "Does not load" : "None",
        st: loads ? "yes" : "no",
        explain: loads
          ? "The picture shown when the link is posted."
          : named
            ? "The page names a share image, but it does not load, so links to this site look bare on social media and in chat."
            : "The picture shown when the link is posted. Without one, links to this site look bare on social media and in chat.",
      },
      loads
        ? null
        : {
            fix: named ? "Fix the share image: the page names one, but it does not load." : "Add a share image, the picture shown when the link is posted.",
            prompt: named
              ? `Fix the share image. The home page's og:image (${ins.ogImage}) does not load, so links to it look bare when posted. Serve a 1200 by 630 px PNG or JPG at that address, or point og:image and twitter:image at one that loads. Done when the image loads.`
              : "Add a share image. The home page has no Open Graph image, so links to it look bare when posted. Create a 1200 by 630 px PNG or JPG, serve it from the site, and add <meta property=\"og:image\"> and <meta name=\"twitter:image\"> tags pointing at it to the <head> of the home page. Done when both tags are in the page source and the image loads.",
          },
    );

    const described = Boolean(ins.description);
    add(
      { id: "desc", icon: "search", label: "Search description", chip: "Search description", value: described ? "Yes" : "None", st: described ? "yes" : "no", explain: described ? "The summary search engines show under the title." : "The summary search engines show under the title. Without one, search engines pick some text from the page themselves." },
      described
        ? null
        : {
            fix: "Add a search description (<meta name=\"description\">).",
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
        label: "Own domain, secure",
        chip: "Own domain, secure",
        value: ok ? "Yes" : !own ? "Shared host" : "Not secure",
        st: ok ? "yes" : "no",
        explain: ok ? "Its own address, served over HTTPS." : !own ? `It is on a shared host's address (${host}).` : "It is not served over HTTPS.",
      },
      ok
        ? null
        : !https
          ? {
              fix: "Serve the site over HTTPS.",
              prompt: "Serve my portfolio over HTTPS. The home page does not load over HTTPS. Turn on HTTPS at the host and redirect http:// to https://. Done when the address opens over https:// with a valid certificate.",
            }
          : {
              fix: "Move the site to a domain of your own.",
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
      {
        id: "year",
        icon: "calendar",
        label: "Footer year",
        chip: year == null ? "Footer year: not shown" : `Footer year: ${year}`,
        value: year == null ? "Not shown" : String(year),
        st: year == null ? "info" : fresh ? "yes" : "no",
        explain: year == null ? "No year in the footer, which is fine." : fresh ? "A current year in the footer." : `The footer says ${year}, so the site looks unattended.`,
      },
      fresh
        ? null
        : {
            fix: `Update the footer year (it says ${year}).`,
            prompt: `Update the footer year. The footer says ${year}. Show the current year, or drop the year. Done when the footer shows ${current} or no year.`,
          },
    );
  }

  const tracking = trackingItem(facts);
  if (tracking) add(tracking.item, tracking.finding);

  if (!items.length) return null;
  return { id: "basics", name: "Basics", kind: "basics", data: { items }, findings };
}

// The chip for each thing the cookie check can show (lib/cookie-check.mjs cookieCheckView `kind`). Only the
// site's own tracking that started before a choice is a fault; a site that asks first reads as a yes; an
// embed's, a widget's or an ad's cookies, and a consent tool that showed no banner, are information.
const TRACKING_CHIP = {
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

/**
 * The Basics row for tracking, from the capture's cookie check: a reading
 * taken on arrival, before anything was clicked, on a visit from the United
 * States. Null when the site has no reading (never a placeholder). The owner's
 * rule (2026-11-25): tracking is not a fault, tracking before asking is. The
 * sentences are the cookie check's own, stated as what was observed on that
 * visit; nothing here says a law was broken.
 */
function trackingItem(facts) {
  const view = cookieCheckView(facts);
  const chip = TRACKING_CHIP[view.kind];
  if (view.level === "not-measured" || !chip) return null;
  const explain = [view.sentence, ...view.notes.map((n) => n.sentence)].join(" ");
  const item = { id: "tracking", icon: "cookie", label: "Tracking", chip: chip[0], value: view.title, st: chip[1], explain };
  if (view.level !== "fix") return { item, finding: null };
  return {
    item,
    finding: {
      fix: `Ask before tracking visitors: ${view.recommendation.charAt(0).toLowerCase()}${view.recommendation.slice(1)}`,
      prompt: `Ask before tracking visitors. ${view.sentence} ${view.recommendation} Done when no tracker runs and no tracking cookie is set until the visitor has agreed.`,
    },
  };
}

// ---------------------------------------------------------------- Projects

const num = (v) => Number(v) || 0;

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
// row is named by its address instead, as a link with no text is.
export const GENERIC_LINK_NAMES = new Set([
  "view", "live", "demo", "live demo", "visit", "visit site", "website", "site", "link", "here", "click here", "open",
  "launch", "preview", "view project", "view site", "view live", "view demo", "see more", "learn more", "read more",
  "more", "details", "project", "source", "code", "source code", "github", "repo", "repository",
]);

const isGenericLinkName = (name) => GENERIC_LINK_NAMES.has(name.toLowerCase().replace(/[^\p{L}\p{N}]+$/u, "").trim());

/**
 * The checked project links as rows, or null when the capture stored no list:
 * each { url, name, address, word, st }. `name` is the link's text on the page,
 * or its address when it had none; `address` is the host and path, shown under
 * a name. Only http and https addresses are listed, since each row is a link
 * that opens.
 */
function linkRows(links) {
  if (!Array.isArray(links.items)) return null;
  const rows = [];
  for (const it of links.items) {
    const shown = LINK_VERDICT[it?.verdict];
    // Links that were not counted are named in the counts line, not listed.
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
  return rows.length ? rows : null;
}

const sentence =(s) => `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;

/**
 * The project links the capture checked, in the product's own words and
 * counting (pipeline/facts.mjs projectLinksText and projectLinksPass, as the
 * current profile reads them): links a site turned away are left out of the
 * total and named, as are the site's own pages that could not be verified and
 * links that were not counted. Under the counts, the links themselves when the
 * capture stored them (project_links.items, linkRows): a row measured before
 * the list was stored shows the counts alone. "Built with" when a site builder
 * was recognised.
 */
function projectsCard({ facts }) {
  const links = facts?.project_links;
  const has = links && typeof links === "object" && typeof links.checked === "number";
  const builder = typeof facts?.builder === "string" && facts.builder ? facts.builder : null;
  if (!has && !builder) return null;
  const findings = [];
  /** @type {string | null} */
  let notice = null;
  let data = { links: null, builtWith: builder };
  if (has) {
    const rule = newProjectRule(facts.v);
    const ok = num(links.ok);
    // Under the current rule a link behind a bot check is neither loading nor failing: out of the total.
    const tested = rule ? links.checked - num(links.blocked) : links.checked;
    const bad = Math.max(0, tested - ok);
    // The line about links that were not counted never reads lower than the rows the capture stored for them.
    const hidden = Array.isArray(links.items) ? links.items.filter((it) => it?.verdict === "not_counted").length : 0;
    const counted = hidden > num(links.not_counted) ? { ...links, not_counted: hidden } : links;
    const [headline, ...notes] = String(projectLinksText(counted, facts.v)).split("; ");
    const pass = projectLinksPass(links, facts.v);
    data = { links: { ok, bad, headline, notes: notes.map(sentence), rule, min: MIN_PROJECT_LINKS, items: linkRows(links) }, builtWith: builder };
    // Enough links load for the product's rule, but a tested one does not: information, not a fix, and never
    // "Nothing to fix" beside a red mark.
    if (pass === true && bad > 0) notice = `${bad} ${bad === 1 ? "link does" : "links do"} not load`;
    const where = "on the home page and its projects page";
    if (pass === false && links.checked === 0) {
      const others = num(links.not_counted);
      findings.push({
        fix: `Link at least ${MIN_PROJECT_LINKS} projects, each to a live demo or its repository.`,
        prompt: `Link my projects. No project links were found in a projects section ${where}${others ? ` (${others} other ${others === 1 ? "link" : "links"} on the page ${others === 1 ? "was" : "were"} not counted, as they are not in a projects section)` : ""}. Link at least ${MIN_PROJECT_LINKS} projects in a projects section, each to a live demo or its repository. Done when at least ${MIN_PROJECT_LINKS} project links load.`,
      });
    } else if (pass === false && bad > 0) {
      findings.push({
        fix: `Fix or remove the ${bad === 1 ? "project link that does" : `${bad} project links that do`} not load.`,
        prompt: `Fix the project links that do not load. ${bad} of the ${tested} project links checked ${where} did not load (a 404, a server error, an empty page or no answer within 8 seconds). Open each project link there, then fix or remove the ones that fail.${rule ? ` Done when at least ${MIN_PROJECT_LINKS} project links load and none fails.` : " Done when every project link loads."}`,
      });
    } else if (pass === false) {
      findings.push({
        fix: `Link more projects: ${ok} load, and ${MIN_PROJECT_LINKS} is the least that counts.`,
        prompt: `Link more projects. Only ${ok} project link${ok === 1 ? "" : "s"} ${where} load${ok === 1 ? "s" : ""}. Link at least ${MIN_PROJECT_LINKS} projects, each to a live demo or its repository. Done when at least ${MIN_PROJECT_LINKS} project links load.`,
      });
    }
  }
  return { id: "projects", name: "Projects", kind: "projects", data, findings, notice };
}

// ---------------------------------------------------------------- Lighthouse

const LIGHTHOUSE_ROWS = [
  { key: "accessibility", label: "Accessibility", def: "Labels, contrast, order." },
  { key: "seo", label: "Search", def: "Can search engines read it." },
  { key: "best-practices", label: "Best practices", def: "Safe, current web code." },
];

/** One Lighthouse run on mobile: speed as the ring, the other scores under it. */
function mobileCard({ url, psi, psiAt }) {
  const scores = psi?.ok === true ? psi.scores ?? {} : null;
  const speed = typeof scores?.performance === "number" ? Math.round(scores.performance) : null;
  if (speed == null) return null;
  const rows = LIGHTHOUSE_ROWS.filter((r) => typeof scores[r.key] === "number").map((r) => ({ ...r, value: Math.round(scores[r.key]), st: scoreState(Math.round(scores[r.key])) }));
  const findings = [];
  if (speed < 90)
    findings.push({
      fix: `Speed up the page on mobile: Lighthouse gives it ${speed} of 100.`,
      prompt: `Speed up the page on mobile. Its Lighthouse mobile performance is ${speed} of 100. Run Lighthouse on mobile (${pageSpeedUrl(url)}) and fix the largest issues it lists, aiming for 90 or more.`,
    });
  for (const r of rows) {
    if (r.value >= 90) continue;
    const what = r.key === "seo" ? "search" : r.label.toLowerCase();
    findings.push({
      fix: `Raise ${what} on mobile: Lighthouse gives it ${r.value} of 100.`,
      prompt: `Fix the ${what} issues Lighthouse lists on mobile. Its ${what} score is ${r.value} of 100. Run Lighthouse on mobile (${pageSpeedUrl(url)}) and fix what it lists under ${r.label}, aiming for 90 or more.`,
    });
  }
  return {
    id: "mobile",
    name: "Mobile",
    kind: "lighthouse",
    data: { speed, speedState: scoreState(speed), rows, measuredOn: dayOf(psiAt), testUrl: pageSpeedUrl(url) },
    findings,
  };
}

/** The cards, in the order they show. */
export const CARD_BUILDERS = [firstFiveCard, basicsCard, projectsCard, mobileCard, designCard, writingCard];

/**
 * The order of the recommendations, by card (the owner's round 7 list: the
 * basics first, then the first five seconds, then the rest, text contrast,
 * then the body text and the home page's length, before the Lighthouse
 * scores); a card not named here comes after, in card order.
 */
export const RECOMMENDATION_ORDER = ["basics", "first5", "projects", "design", "writing", "mobile"];

/**
 * The whole report: `cards` (each with `fixes`, how many things it found to
 * fix; a card with `tally: false` is shown, never counted, and its tile says
 * nothing), `recommendations` (one sentence each, in RECOMMENDATION_ORDER),
 * `prompt` (the same list ready to paste into an AI coding tool) and
 * `checkedOn`, the day of the newest measurement shown. `inspectAt` and
 * `psiAt` are when those results were saved (ms, the cache row's `at`).
 * `firstFive`: the capture's first five seconds (facts.first_five) when the
 * facts given are an older copy without it; `psiDesktop`: the stored desktop
 * Lighthouse result, for the first five seconds' main content row; `design`:
 * the capture's design reading (facts.design), likewise; `writing`: the
 * capture's writing reading (facts.writing), likewise.
 * @param {{ url: string, inspect?: any, facts?: any, psi?: any, psiDesktop?: any, firstFive?: any, design?: any, writing?: any, inspectAt?: number | null, psiAt?: number | null, now?: Date }} input
 */
export function profileReport({ url, inspect = null, facts = null, psi = null, psiDesktop = null, firstFive = null, design = null, writing = null, inspectAt = null, psiAt = null, now = new Date() }) {
  const input = { url, inspect, facts, psi, psiDesktop, firstFive, design, writing, psiAt, now };
  /** @type {(Card & { fixes: number })[]} */
  const cards = [];
  for (const build of CARD_BUILDERS) {
    const c = build(input);
    if (c) cards.push({ ...c, fixes: c.findings.length });
  }
  const rank = (id) => (RECOMMENDATION_ORDER.includes(id) ? RECOMMENDATION_ORDER.indexOf(id) : RECOMMENDATION_ORDER.length);
  const findings = [...cards].sort((a, b) => rank(a.id) - rank(b.id)).flatMap((c) => c.findings);
  // Only the measurements the cards show count.
  const shown = new Set(cards.map((c) => c.id));
  const times = [
    shown.has("basics") && inspect?.ok === true ? inspectAt : null,
    (shown.has("basics") || shown.has("projects")) && facts ? Date.parse(String(facts.measured_at ?? "")) : null,
    shown.has("mobile") ? psiAt : null,
    shown.has("first5") ? cards.find((c) => c.id === "first5")?.data.measuredAt ?? null : null,
    shown.has("design") ? cards.find((c) => c.id === "design")?.data.measuredAt ?? null : null,
    shown.has("writing") ? cards.find((c) => c.id === "writing")?.data.measuredAt ?? null : null,
  ].filter((t) => typeof t === "number" && Number.isFinite(t));
  const checkedOn = times.length ? dayOf(Math.max(...times)) : null;
  return {
    cards,
    checkedOn,
    recommendations: findings.map((f) => f.fix),
    prompt: fixPrompt({ url, checkedOn, items: findings.map((f) => f.prompt) }),
  };
}

/**
 * The recommendations as a prompt for an AI coding tool: what was checked,
 * when, and each change with what "done" looks like.
 * @param {{ url: string, checkedOn: string | null, items: string[] }} p
 */
export function fixPrompt({ url, checkedOn, items }) {
  const addr = String(url).replace(/\/$/, "");
  const head = `My portfolio at ${addr} was checked${checkedOn ? ` on ${checkedOn}` : ""}. Please make the changes below in its code. Each says what was found and what done looks like. Do not change anything else, and tell me which files you changed.`;
  return `${head}\n\n${items.map((t, i) => `${i + 1}. ${t}`).join("\n\n") || "Nothing was found to fix."}`;
}
