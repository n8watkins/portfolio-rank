// @ts-check
// The personal site's stage. Code first: one fetch of the page (through the
// caller's safe fetcher), the facts the nightly pipeline already measures
// (pipeline/facts.mjs: own domain, contact, template), its head tags, its
// images' alt text and every link on it. What only a browser can know
// (speed, sideways scrolling, contrast, screenshots) comes from the caller's
// capture (types.ts SiteCapture) and is "not_checked" without one. Then the
// model looks at the screenshots and the page's text for the five criteria
// that need taste, and writes the findings.
import { titleOf, visibleText } from "../../../pipeline/gate.mjs";
import { measureFacts } from "../../../pipeline/facts.mjs";
import { scanPage, decodeEntities } from "../../../pipeline/page-controls.mjs";
import { numericClaims } from "./claims.mjs";
import { JUDGE_BRIEF, checksFromVerdicts, clip, criteriaLines, draftsFromFindings, measuredFactLines, normalizeForQuote, peerParts, subjectLines, surfaceCheckIds } from "./common.mjs";
import { usableImages } from "./image.mjs";
import { LINK_TIMEOUT_MS, checkAllLinks, readCapped } from "./links.mjs";
import { readOwnPages } from "./pages.mjs";
import { keepReading } from "./reading.mjs";
import { redactContacts } from "./redact.mjs";
import { SITE_EXTRA, surfaceSchema } from "./schema.mjs";
import { makeCheck, shareCheck } from "./score.mjs";

export { LINK_CONCURRENCY, LINK_TIMEOUT_MS, checkAllLinks, linkVerdict, readCapped } from "./links.mjs";

/** @typedef {import("./types").Check} Check */
/** @typedef {import("./types").SiteFetcher} SiteFetcher */
/** @typedef {import("./types").SiteCapture} SiteCapture */

export const HTML_MAX_BYTES = 1_500_000;
export const PAGE_TIMEOUT_MS = 15_000;
/** At most this many links are checked: a Worker request has a budget of subrequests. */
export const MAX_LINKS = 150;
/** Room for a whole one-page site: at 9,000 the experience and the case studies of four in five were cut off. */
export const PAGE_TEXT_MAX = 16_000;
/** What is shown of each of their own project pages, and of the words no screen showed. */
const OWN_PAGE_TEXT_MAX = 2500;
const HIDDEN_TEXT_MAX = 2000;
const MAX_SECTION_SHOTS = { desktop: 6, phone: 4 };
/** At most this many other sites of the same person are read alongside the main one. */
export const MAX_EXTRA_SITES = 3;
const EXTRA_TEXT_MAX = 3000;

/**
 * The first screen's lines.
 * namePx: body text is 16px in every browser's defaults, so a name set at 20px or more is set as a heading, not as small print.
 * projectScreens: on a phone, how many screens down the first project may start (a screen is one viewport height).
 * loadErrors: how many failed requests and console errors still count as a partial.
 */
export const FIRST_SCREEN = { namePx: 20, projectScreens: { good: 1.5, poor: 3 }, loadErrors: { partial: 2 } };

/** What a first-screen link or button has to say, or point at, to be "contact me" or "see my work". */
export const ACTION = {
  contact: /\b(contact|get in touch|email|e-mail|hire me|let'?s talk|let'?s chat|say hi|say hello|book a call|schedule a call|message me|work with me|reach out|talk to me)\b/i,
  work: /\b(my work|our work|see work|view work|projects?|portfolio|case stud(?:y|ies)|what i(?:'ve| have) built|selected work)\b/i,
  href: /^mailto:|#(contact|projects?|work|portfolio|case-studies)\b|\/(contact|projects|work)\/?$/i,
};

/** Core Web Vitals' own "good" and "needs improvement" lines, in milliseconds. */
export const SPEED = { fcp: { good: 1800, poor: 3000 }, lcp: { good: 2500, poor: 4000 } };

const attr= (/** @type {string} */ tag, /** @type {string} */ name) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? "").trim() : null;
};
const tags = (/** @type {string} */ html, /** @type {string} */ name) => html.match(new RegExp(`<${name}\\b[^>]*>`, "gi")) ?? [];

/**
 * The head tags a shared link and a browser tab are built from.
 * @param {string} html
 * @param {string} baseUrl
 */
export function headFacts(html, baseUrl) {
  const head = html.slice(0, 400_000);
  /** @type {Record<string, string>} */
  const meta = {};
  for (const t of tags(head, "meta")) {
    const k = (attr(t, "property") ?? attr(t, "name") ?? "").toLowerCase();
    const v = attr(t, "content");
    if (k && v && !(k in meta)) meta[k] = v;
  }
  const abs = (/** @type {string | null | undefined} */ u) => {
    try {
      return u ? new URL(u, baseUrl).href : null;
    } catch {
      return null;
    }
  };
  const icon = tags(head, "link").find((t) => /\bicon\b/i.test(attr(t, "rel") ?? ""));
  return {
    title: decodeEntities(titleOf(head)).trim().slice(0, 200),
    description: meta.description ?? meta["og:description"] ?? "",
    shareImage: abs(meta["og:image"] ?? meta["twitter:image"]),
    icon: abs(icon ? attr(icon, "href") : null),
  };
}

/**
 * The page's images by their alt text: without the attribute at all, with an
 * empty one (fine for decoration), or described.
 */
export function altFacts(/** @type {string} */ html) {
  const imgs = tags(html, "img");
  let missing = 0;
  let empty = 0;
  for (const t of imgs) {
    const alt = attr(t, "alt");
    if (alt == null && !/\salt(\s|>|\/)/i.test(t)) missing++;
    else if (!alt) empty++;
  }
  return { images: imgs.length, missing, empty };
}

/**
 * Links and buttons a screen reader would announce with no name: no text
 * inside, no aria-label, aria-labelledby or title, and no image inside with
 * alt text (or an svg with a title or label). A link wrapped around a picture
 * whose alt is empty is the usual case.
 * @param {string} html
 * @returns {{ tag: "a" | "button", target: string }[]}
 */
export function unnamedControls(html) {
  /** @type {{ tag: "a" | "button", target: string }[]} */
  const out = [];
  for (const m of html.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)) {
    const tag = /** @type {"a" | "button"} */ (m[1].toLowerCase());
    const open = `<${tag}${m[2]}>`;
    const href = attr(open, "href");
    if (tag === "a" && href == null) continue;
    if (attr(open, "aria-hidden") === "true" || attr(open, "tabindex") === "-1" || /\s(?:hidden|disabled)(?=[\s>=])/i.test(open)) continue;
    if (attr(open, "aria-label") || attr(open, "aria-labelledby") || attr(open, "title")) continue;
    const inner = m[3];
    const text = decodeEntities(
      inner
        .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
        .replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => /<title[^>]*>([^<]+)</i.exec(svg)?.[1] ?? "")
        .replace(/<[^>]+>/g, " ")
    ).trim();
    if (text) continue;
    if (tags(inner, "img").some((t) => attr(t, "alt")) || [...tags(inner, "svg"), ...tags(inner, "span"), ...tags(inner, "i")].some((t) => attr(t, "aria-label") || attr(t, "aria-labelledby"))) continue;
    out.push({ tag, target: tag === "a" ? String(href) : (attr(open, "id") ?? attr(open, "class") ?? "button").slice(0, 60) });
  }
  return out;
}

/** The other profiles a page links to. */
export function profileLinks(/** @type {{ href: string }[]} */ links) {
  const find = (/** @type {RegExp} */ re) => [...new Set(links.map((l) => re.exec(l.href)?.[0]).filter(Boolean))];
  return {
    github: find(/github\.com\/[A-Za-z0-9-]+(?=\/?$)/i),
    linkedin: find(/linkedin\.com\/in\/[^/?#]+/i),
    x: find(/(?:twitter|x)\.com\/[A-Za-z0-9_]+(?=\/?$)/i),
    email: links.some((l) => /^mailto:/i.test(l.href)),
  };
}

/**
 * The code half: fetches the page and measures it.
 * @param {{ url: string, capture?: SiteCapture }} site
 * @param {{ fetcher: SiteFetcher, now: Date }} deps
 */
export async function measureSite(site, { fetcher, now }) {
  const got = await fetcher(site.url, { timeoutMs: PAGE_TIMEOUT_MS });
  if (!got) return { ok: /** @type {const} */ (false), error: "We couldn't reach that address (it didn't answer, or it points somewhere we don't visit)." };
  if (got.res.status >= 400) {
    await got.res.body?.cancel().catch(() => {});
    return { ok: /** @type {const} */ (false), error: `The page answered with an error (HTTP ${got.res.status}).` };
  }
  const fetched = await readCapped(got.res, HTML_MAX_BYTES);
  const finalUrl = got.finalUrl;
  const capture = site.capture ?? {};
  const html = capture.renderedHtml || fetched;
  const text = visibleText(html);
  const scan = scanPage(html, finalUrl);
  const facts = /** @type {Record<string, any>} */ (
    measureFacts(/** @type {any} */ ({ html, text, url: site.url, finalUrl, source: capture.renderedHtml ? "rendered" : "http", now, scan }))
  );
  const head = headFacts(html, finalUrl);
  const alt = altFacts(html);
  const links = /** @type {{ href: string, text: string }[]} */ (scan.links);
  const web = [...new Set(links.map((l) => l.href.split("#")[0]).filter((h) => /^https?:\/\//i.test(h) && h !== finalUrl))];
  const linkCheck = await checkAllLinks(web.slice(0, MAX_LINKS), fetcher);
  const unnamed = unnamedControls(html);

  // Does plain http end up on https?
  const host = new URL(finalUrl).host;
  const plain = /^https:/i.test(finalUrl) ? await fetcher(`http://${host}/`, { method: "HEAD", timeoutMs: LINK_TIMEOUT_MS }).catch(() => null) : null;
  await plain?.res.body?.cancel().catch(() => {});
  const shareImage = head.shareImage ? await fetcher(head.shareImage, { method: "GET", timeoutMs: LINK_TIMEOUT_MS }).catch(() => null) : null;
  await shareImage?.res.body?.cancel().catch(() => {});
  const iconUrl = head.icon ?? new URL("/favicon.ico", finalUrl).href;
  const icon = await fetcher(iconUrl, { method: "GET", timeoutMs: LINK_TIMEOUT_MS }).catch(() => null);
  await icon?.res.body?.cancel().catch(() => {});

  return {
    ok: /** @type {const} */ (true),
    finalUrl,
    html,
    text,
    facts,
    head,
    alt,
    linkCheck,
    linksFound: web.length,
    web,
    unnamed,
    https: { final: /^https:/i.test(finalUrl), plainRedirects: plain ? /^https:/i.test(plain.finalUrl) : null },
    shareImageLoads: shareImage ? shareImage.res.status < 400 : false,
    iconLoads: icon ? icon.res.status < 400 : false,
    profiles: profileLinks(links),
  };
}

/**
 * The code checks, from what measureSite and the capture found.
 * @param {Extract<Awaited<ReturnType<typeof measureSite>>, { ok: true }>} m
 * @param {SiteCapture} capture
 * @param {{ name?: string }} [subject] whose site it is: the name looked for on the first screen
 * @returns {Check[]}
 */
export function siteCodeChecks(m, capture, subject = {}) {
  /** @type {Check[]} */
  const checks = [];

  // The first screen, as a browser drew it at desktop width.
  const first = capture.firstScreen;
  const name = String(subject.name ?? "").trim();
  if (!first) checks.push(makeCheck("site", "name_visible", "not_checked", { note: "No browser capture of the first screen yet." }));
  else if (!name) checks.push(makeCheck("site", "name_visible", "not_checked", { note: "We were not given your name, so we could not look for it." }));
  else if (first.fullNamePx != null && first.fullNamePx >= FIRST_SCREEN.namePx) checks.push(makeCheck("site", "name_visible", "pass", { note: `"${name}" is on the first screen at ${first.fullNamePx}px.` }));
  else if (first.fullNamePx != null) checks.push(makeCheck("site", "name_visible", "partial", { note: `"${name}" is on the first screen, but only at ${first.fullNamePx}px, smaller than a heading (${FIRST_SCREEN.namePx}px or more).${first.firstNamePx != null && first.firstNamePx >= FIRST_SCREEN.namePx ? ` Your first name alone is at ${first.firstNamePx}px.` : ""}` }));
  else if (first.firstNamePx != null) checks.push(makeCheck("site", "name_visible", "partial", { note: `Only your first name is on the first screen (at ${first.firstNamePx}px). "${name}" in full is not.` }));
  else checks.push(makeCheck("site", "name_visible", "fail", { note: `"${name}" is not in the text of the first screen.` }));

  if (!first) checks.push(makeCheck("site", "primary_action", "not_checked", { note: "No browser capture of the first screen yet." }));
  else {
    const kind = (/** @type {{ text: string, href: string }} */ a) => (ACTION.contact.test(a.text) ? "contact" : ACTION.work.test(a.text) ? "work" : ACTION.href.test(a.href) ? "contact or work" : null);
    const matching = first.actions.filter((a) => kind(a));
    const button = matching.find((a) => a.button);
    const others = first.actions.filter((a) => a.button && !kind(a)).map((a) => `"${a.text}"`).slice(0, 4);
    const seen = `${first.actions.length} links and buttons are on the first screen`;
    checks.push(
      button
        ? makeCheck("site", "primary_action", "pass", { note: `The first screen has a button to ${kind(button) === "work" ? "see your work" : "contact you"}: "${button.text}".` })
        : matching.length
          ? makeCheck("site", "primary_action", "partial", { note: `"${matching[0].text}" is on the first screen, but as a plain text link, not a button (${seen}${others.length ? `; the buttons are ${others.join(", ")}` : ""}).` })
          : makeCheck("site", "primary_action", "fail", { note: `Nothing on the first screen says "contact me" or "see my work" (${seen}${others.length ? `; the buttons are ${others.join(", ")}` : ""}).` })
    );
  }

  const depth = capture.firstProjectScreens;
  if (depth?.phone != null) {
    const d = depth.phone;
    const line = FIRST_SCREEN.projectScreens;
    checks.push(
      makeCheck("site", "first_project_depth", d <= line.good ? "pass" : d <= line.poor ? "partial" : "fail", {
        note: `On a phone your first project starts ${d.toFixed(1)} screens down${depth.desktop != null ? ` (${depth.desktop.toFixed(1)} on desktop)` : ""}. Within ${line.good} is a pass, up to ${line.poor} a partial.`,
      })
    );
  } else checks.push(makeCheck("site", "first_project_depth", "not_checked", { note: capture.phoneTop ? "No projects or work section was found on the page to measure to." : "No phone-width browser measurement of this page yet." }));

  const perf = capture.perf;
  if (perf && (perf.lcpMs != null || perf.fcpMs != null)) {
    const grade = (/** @type {number | undefined} */ ms, /** @type {{ good: number, poor: number }} */ line) => (ms == null ? null : ms <= line.good ? 1 : ms <= line.poor ? 0.5 : 0);
    const marks = /** @type {number[]} */ ([grade(perf.fcpMs, SPEED.fcp), grade(perf.lcpMs, SPEED.lcp)].filter((x) => x != null));
    const note = [
      perf.fcpMs != null ? `First contentful paint ${(perf.fcpMs / 1000).toFixed(2)}s` : "",
      perf.lcpMs != null ? `largest contentful paint ${(perf.lcpMs / 1000).toFixed(2)}s` : "",
      perf.transferBytes != null ? `${Math.round(perf.transferBytes / 1024)} KB transferred` : "",
    ]
      .filter(Boolean)
      .join(", ");
    checks.push(shareCheck("site", "fast", Math.min(...marks), { note: `${note} (${perf.source}).` }));
  } else checks.push(makeCheck("site", "fast", "not_checked", { note: "No browser measurement of this page yet." }));

  const lay = capture.phoneLayout;
  if (lay) {
    const fits = lay.scrollWidth <= lay.viewportWidth + 1;
    checks.push(makeCheck("site", "phone_fit", fits ? "pass" : "fail", { note: `At ${lay.viewportWidth}px wide the page is ${lay.scrollWidth}px wide${fits ? "" : ", so it scrolls sideways"}.` }));
  } else checks.push(makeCheck("site", "phone_fit", "not_checked", { note: "No phone-width browser measurement of this page yet." }));

  const https = m.https;
  checks.push(
    !https.final
      ? makeCheck("site", "https", "fail", { note: "The page is served over plain http." })
      : https.plainRedirects === false
        ? makeCheck("site", "https", "partial", { note: "https works, but the plain http address does not redirect to it." })
        : makeCheck("site", "https", "pass", { note: https.plainRedirects ? "http redirects to https." : "Served over https (the plain http address did not answer)." })
  );

  const lc = m.linkCheck;
  const blockedNote = lc.blocked.length ? ` ${lc.blocked.length} block automated checks, so those are unsure, not broken.` : "";
  const capNote = m.linksFound > lc.checked ? ` Only the first ${lc.checked} of ${m.linksFound} were checked.` : "";
  checks.push(
    !lc.checked
      ? makeCheck("site", "links", "not_checked", { note: "No links were found in the page's HTML." })
      : lc.broken.length
        ? makeCheck("site", "links", "fail", {
            note: `${lc.broken.length} of ${lc.checked} links broken: ${lc.broken.slice(0, 5).map((b) => `${b.url} (${b.status ?? "no answer"})`).join(", ")}.${blockedNote}${capNote}`,
          })
        : makeCheck("site", "links", "pass", { note: `${lc.checked} links checked, none broken.${blockedNote}${capNote}` })
  );

  const have = { title: Boolean(m.head.title), description: Boolean(m.head.description), "share image": Boolean(m.head.shareImage) && m.shareImageLoads, icon: m.iconLoads };
  const lacking = Object.entries(have).filter(([, ok]) => !ok).map(([k]) => k);
  checks.push(
    shareCheck("site", "meta", (4 - lacking.length) / 4, {
      note: lacking.length ? `Missing or not loading: ${lacking.join(", ")}. Title: "${m.head.title}".` : `Title "${m.head.title}", description, share image and icon are all set.`,
    })
  );

  const a = m.alt;
  const unnamed = m.unnamed.length;
  const altNote = `${a.images} images: ${a.missing} without an alt attribute, ${a.empty} with an empty one. ${unnamed} links or buttons have no text, label or described image a screen reader could read${unnamed ? ` (${m.unnamed.slice(0, 4).map((u) => u.target).join(", ")})` : ""}.`;
  checks.push(
    !a.images && !unnamed
      ? makeCheck("site", "alt_text", "not_checked", { note: "No <img> elements in the page's HTML." })
      : a.images && a.missing / a.images > 0.2
        ? makeCheck("site", "alt_text", "fail", { note: altNote })
        : makeCheck("site", "alt_text", a.missing || unnamed ? "partial" : "pass", { note: altNote })
  );

  const con = capture.contrast;
  if (con?.measured) {
    const share = con.failing.length / con.measured;
    const worst = con.failing.slice(0, 3).map((f) => `"${f.text}" at ${f.ratio}:1 (needs ${f.need}:1)`).join(", ");
    const note = `${con.measured - con.failing.length} of ${con.measured} text elements have enough contrast${worst ? `. Short: ${worst}` : ""}.`;
    checks.push(makeCheck("site", "contrast", share <= 0.01 ? "pass" : share <= 0.1 ? "partial" : "fail", { note }));
  } else checks.push(makeCheck("site", "contrast", "not_checked", { note: "Contrast is measured from rendered pixels, and there is no browser capture of this page yet." }));

  const errs = capture.pageErrors;
  if (errs) {
    const failed = errs.failedRequests ?? [];
    const logged = errs.console ?? [];
    const n = failed.length + logged.length;
    const list = [...failed.slice(0, 3).map((f) => `${f.url} (${f.status ?? "no answer"})`), ...logged.slice(0, 2).map((t) => `console: ${t.slice(0, 120)}`)].join(", ");
    checks.push(
      makeCheck("site", "clean_load", !n ? "pass" : n <= FIRST_SCREEN.loadErrors.partial ? "partial" : "fail", {
        note: n ? `${failed.length} failed requests and ${logged.length} console errors while the page loaded: ${list}.` : "The page loaded in a browser with no failed requests and no console errors.",
      })
    );
  } else checks.push(makeCheck("site", "clean_load", "not_checked", { note: "Errors while loading are seen in a browser, and there is no browser capture of this page yet." }));

  const own = Boolean(m.facts.own_domain);
  const contact = Boolean(m.facts.contact);
  checks.push(
    shareCheck("site", "domain_contact", (Number(own) + Number(contact)) / 2, {
      note: `${own ? "On your own domain" : "On a shared host's address, not your own domain"}; ${contact ? "a way to contact you was found (an email or profile link, a contact link or a form)" : "no way to contact you was found in the page"}.`,
    })
  );
  return checks;
}

const SITE_BRIEF = `${JUDGE_BRIEF}

This call: the person's personal site.
You get its first screen on desktop and phone, more of the page one screen at a time, the page's visible text, and the measured facts.
Judge the first screen as a stranger with five seconds would. The five_second answer has three parts, each "yes", "partly" or "no", with what that stranger saw:
- who: "yes" only when the full name is readable at a glance in heading-size type. A first name alone, or a full name in small print, is "partly". The measured fact site.name_visible settles the size.
- what: "yes" only when the first screen states the role and something specific about it: the kind of work, who it is for, or a result. A job title alone ("Full-Stack Developer") or a slogan that could sit on anyone's site ("Code. Create. Innovate.") is "partly". A specific sentence set in small print, where five seconds would not find it, is "partly" too.
- next: "yes" only when one action stands out as the thing to do next: contact the person or see their work. Several equal links, a resume download alone, or a contact link lost in a menu is "partly". The measured fact site.primary_action settles what is there.
Hold the first screen to the peers' first screens you are shown: say what they do that this one does not.
"page text" is what a visitor sees. Lines after "[a click or a swipe away ...]" are in other slides or folded panels: when you quote one, say that is where it is. A block "not on screen" holds words from the page's code that no screen showed (text for screen readers, a line kept for some visitors): use it only to know that something is there. Never quote it, never ask for a change to it, and never call something missing that stands in it.
Their own project pages: blocks named "page /..." are pages this site links to. Judge best_work_first on the cards and those pages together, and use what they say. When a page already tells the problem, their part or the result, never ask them to write it: ask to bring that line forward to the card, and quote it.
Before you write that something is missing, look for it in every block you were given.
Code turns the three answers into the five_second result, so your five_second verdict's status is ignored; its note and evidence are kept.
Screenshots can catch an animation halfway (text still typing, a carousel between slides). Judge from what is settled, and say so in caveats when it mattered.`;

/**
 * The five-second test's result from its three answers. Each is worth 1
 * ("yes"), 0.5 ("partly") or 0 ("no"); "who" and "next" cannot be worth more
 * than "partly" when code measured that the name or the action is not there.
 * All three "yes" is a pass, a mean of a third or less a fail, anything
 * between a partial worth that mean.
 * @param {Check} check the model's five_second line (note and evidence are kept)
 * @param {any} five the three answers
 * @param {Check[]} codeChecks
 * @returns {Check}
 */
export function fiveSecondCheck(check, five, codeChecks) {
  const worth = /** @type {Record<string, number>} */ ({ yes: 1, partly: 0.5, no: 0 });
  const status = (/** @type {string} */ id) => codeChecks.find((c) => c.id === id)?.status;
  const capped = { who: ["partial", "fail"].includes(status("site.name_visible") ?? ""), next: ["partial", "fail"].includes(status("site.primary_action") ?? "") };
  /** @type {string[]} */
  const said = [];
  let sum = 0;
  let n = 0;
  for (const part of /** @type {const} */ (["who", "what", "next"])) {
    const a = five?.[part];
    if (!a || !(a.answer in worth)) continue;
    const cap = part !== "what" && capped[part] && a.answer === "yes";
    sum += cap ? 0.5 : worth[a.answer];
    n++;
    said.push(`${part === "next" ? "What next" : part === "who" ? "Who" : "What"}: ${cap ? "partly (measured)" : a.answer}. ${String(a.saw ?? "").trim()}`.trim());
  }
  if (!n) return check;
  const mean = sum / n;
  const result = mean >= 1 ? "pass" : mean <= 1 / 3 ? "fail" : "partial";
  return { ...check, status: result, value: result === "pass" ? 1 : result === "fail" ? 0 : mean, note: `${check.note} ${said.join(" ")}`.trim() };
}

/** Several link checks as one. */
function mergeLinkChecks(/** @type {Awaited<ReturnType<typeof checkAllLinks>>[]} */ list) {
  return { checked: list.reduce((n, l) => n + l.checked, 0), ok: list.reduce((n, l) => n + l.ok, 0), blocked: list.flatMap((l) => l.blocked), broken: list.flatMap((l) => l.broken), items: list.flatMap((l) => l.items) };
}

const hostOf = (/** @type {string} */ url) => url.replace(/^https?:\/\//, "").replace(/\/.*$/, "");

/**
 * The site stage: measure, then judge.
 * @param {import("./types").AuditInput} input
 * @param {import("./types").AuditDeps & { emit: (step: Partial<import("./types").ProgressStep>) => void, now: () => Date }} deps
 * @returns {Promise<import("./types").SurfaceDraft>}
 */
export async function auditSite(input, deps) {
  const site = /** @type {NonNullable<typeof input.site>} */ (input.site);
  const capture = site.capture ?? {};
  const label = site.url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  deps.emit({ kind: "start", by: "code", narration: "Opening your site the way a stranger would.", log: `fetching ${label}` });
  const m = await measureSite(site, { fetcher: deps.fetcher, now: deps.now() });
  if (!m.ok) return { id: "site", status: "failed", source: label, summary: "", checks: [], findings: [], facts: {}, corpus: [], imageIds: [], caveats: [], error: m.error };
  // The person's other sites: read for their text, links and first screen; the score is the main site's.
  /** @type {{ url: string, host: string, m: Extract<Awaited<ReturnType<typeof measureSite>>, { ok: true }>, shot?: import("./types").ImageRef }[]} */
  const extras = [];
  /** @type {string[]} */
  const extraCaveats = [];
  for (const also of (site.also ?? []).slice(0, MAX_EXTRA_SITES)) {
    deps.emit({ kind: "log", by: "code", log: `also reading ${hostOf(also.url)}` });
    const em = await measureSite({ url: also.url, capture: also.capture }, { fetcher: deps.fetcher, now: deps.now() });
    if (em.ok) extras.push({ url: em.finalUrl, host: hostOf(em.finalUrl), m: em, shot: also.capture?.desktopTop });
    else extraCaveats.push(`${hostOf(also.url)} could not be read: ${em.error}`);
  }
  if (extras.length) {
    m.linkCheck = mergeLinkChecks([m.linkCheck, ...extras.map((e) => e.m.linkCheck)]);
    m.linksFound += extras.reduce((n, e) => n + e.m.linksFound, 0);
  }
  const own = await readOwnPages({ siteUrl: m.finalUrl, links: m.web, homeText: m.text }, deps.fetcher);
  if (own.pages.length) deps.emit({ kind: "log", by: "code", log: `reading ${own.pages.length} project pages: ${own.pages.map((p) => p.path).join(", ")}` });
  const codeChecks = siteCodeChecks(m, capture, { name: input.subject?.name });
  deps.emit({ kind: "log", by: "code", log: `${label} answers over ${m.https.final ? "https" : "http"}` });
  if (capture.perf?.fcpMs != null) deps.emit({ kind: "log", by: "code", log: `first paint ${(capture.perf.fcpMs / 1000).toFixed(2)}s (${capture.perf.source})` });
  deps.emit({
    kind: "log",
    by: "code",
    narration: "Clicking every link you've put your name behind.",
    log: `${m.linkCheck.checked} links checked. ${m.linkCheck.broken.length ? `${m.linkCheck.broken.length} broken: ${m.linkCheck.broken.map((b) => `${b.status ?? "no answer"}`).join(", ")}` : "none broken"}`,
  });

  const shots = usableImages([capture.desktopTop, capture.phoneTop, ...(capture.desktopSections ?? []).slice(0, MAX_SECTION_SHOTS.desktop), ...(capture.phoneSections ?? []).slice(0, MAX_SECTION_SHOTS.phone)]);
  const peers = input.peers ?? [];
  const peerShots = usableImages(peers.map((p) => p.desktopTop));
  const extraShots = usableImages(extras.map((e) => e.shot));
  const extraFacts = [
    m.facts.template ? `- The page matches a known template: ${m.facts.template}.` : "- No known template was detected in the page's code.",
    m.facts.builder ? `- Built with a site builder: ${m.facts.builder}.` : "",
    typeof m.facts.footer_year === "number" ? `- The footer's year is ${m.facts.footer_year} (today is ${deps.now().toISOString().slice(0, 10)}).` : "",
    extras.length ? `- site.links covers the links of ${extras.length + 1} sites: ${label}, ${extras.map((e) => e.host).join(", ")}.` : "",
    own.unread.length ? `- These project pages exist but could not be read without a browser: ${own.unread.join(", ")}. Say nothing about what is on them.` : "",
    shots.images.length ? "" : "- There are no screenshots of this site: judge from the text alone, and answer \"unsure\" where only a screenshot could settle it.",
  ].filter(Boolean);
  const facts = redactContacts(`Measured facts (check id, result, detail):\n${measuredFactLines(codeChecks)}\n${extraFacts.join("\n")}`);
  // Contact details come out before a text is cut, so a cut cannot leave half an address (redact.mjs).
  // From here on these are the texts: what the model reads, what its quotes are looked up in, and what later stages reuse.
  // With a browser's visit the page text is what was on screen; without one it is everything in the HTML.
  const words = capture.words;
  const inCode = redactContacts(m.text);
  const said = {
    text: words ? redactContacts([words.text, ...(words.phoneOnly.length ? [`[shown at phone width only]\n${words.phoneOnly.join("\n")}`] : []), ...(words.aside.length ? [`[a click or a swipe away: other slides, folded panels]\n${words.aside.join("\n")}`] : [])].join("\n")) : inCode,
    title: redactContacts(m.head.title),
    description: redactContacts(m.head.description),
  };
  const unseen = redactContacts((words?.hidden ?? []).join("\n"));
  const ownPages = own.pages.map((p) => ({ ...p, text: redactContacts(p.text) }));
  const others = extras.map((e) => ({ ...e, text: redactContacts(e.m.text), title: redactContacts(e.m.head.title), description: redactContacts(e.m.head.description) }));
  const pageText = clip(said.text, PAGE_TEXT_MAX);
  const resolveIds = surfaceCheckIds("site");
  /** @type {import("./types").JudgeRequest["parts"]} */
  const parts = [
    { type: "text", text: subjectLines(input.subject) },
    { type: "text", text: `The site: ${m.finalUrl}\nCriteria to judge:\n${criteriaLines("site")}` },
    { type: "text", text: facts },
    ...shots.images.map((image) => /** @type {const} */ ({ type: "image", image })),
    { type: "text", text: `Text block "page text" (the page's visible text, top to bottom):\n${pageText}` },
    ...(unseen ? [/** @type {const} */ ({ type: "text", text: `Text block "not on screen" (in the page's code, but on no screen when we scrolled through it: not to be quoted):\n${clip(unseen, HIDDEN_TEXT_MAX)}` })] : []),
    ...ownPages.map((p) => /** @type {const} */ ({ type: "text", text: `Text block "page ${p.path}" (one of their own project pages, ${p.url}):\n${clip(p.text, OWN_PAGE_TEXT_MAX)}` })),
    ...others.map((e) => /** @type {const} */ ({ type: "text", text: `Text block "other site ${e.host}" (another site of the same person, title "${e.title}". It is not scored: use it where it shows this site up, or where the two disagree):\n${clip(e.text, EXTRA_TEXT_MAX)}` })),
    ...extraShots.images.map((image) => /** @type {const} */ ({ type: "image", image })),
    ...peerParts(peers, peerShots.images),
    { type: "text", text: `Check ids a finding may resolve: ${resolveIds.join(", ")}` },
  ];
  const first = shots.images[0];
  deps.emit({
    kind: "log",
    by: "ai",
    narration: "Reading your first screen like a recruiter with five seconds.",
    question: "Can a stranger say who you are, what you do and what to do next?",
    log: `looking at ${shots.images.length} screenshots of ${label}`,
    ...(first ? { shot: first.id } : {}),
  });
  const answer = /** @type {any} */ (await deps.ai.judge({ stage: "site", system: SITE_BRIEF, parts, schema: surfaceSchema("site", { resolveIds, extra: SITE_EXTRA }) }));

  const imageIds = new Set([...shots.images, ...peerShots.images, ...extraShots.images].map((i) => i.id));
  const extraTexts = [...ownPages.map((p) => clip(p.text, OWN_PAGE_TEXT_MAX)), ...others.map((e) => clip(e.text, EXTRA_TEXT_MAX))];
  const known = { corpus: normalizeForQuote(`${pageText}\n${facts}\n${said.title}\n${said.description}\n${extraTexts.join("\n")}`), imageIds, checkIds: new Set(resolveIds) };
  const five = answer.five_second;
  const aiChecks = checksFromVerdicts("site", answer.verdicts, known).map((c) => (c.id === "site.five_second" ? fiveSecondCheck(c, five, codeChecks) : c));
  const { drafts, unsupported } = draftsFromFindings("site", answer.findings, known);
  deps.emit({ kind: "log", by: "ai", log: `five-second test: who ${five?.who?.answer ?? "?"}; what ${five?.what?.answer ?? "?"}; next ${five?.next?.answer ?? "?"}` });
  const claims = [...numericClaims(said.text, `site ${label}`), ...ownPages.flatMap((p) => numericClaims(p.text, `site page ${p.path}`)), ...others.flatMap((e) => numericClaims(e.text, `site ${e.host}`))];
  return {
    id: "site",
    status: "read",
    source: label,
    summary: String(answer.summary ?? ""),
    checks: [...aiChecks, ...codeChecks],
    findings: drafts,
    facts: {
      url: m.finalUrl,
      title: said.title,
      description: said.description,
      profiles: m.profiles,
      ...(ownPages.length ? { projectPages: ownPages.map((p) => p.url) } : {}),
      ...(others.length ? { otherSites: others.map((e) => ({ url: e.url, title: e.title, description: e.description, opening: e.text.slice(0, 600), profiles: e.m.profiles })) } : {}),
      numericClaims: claims,
      unsupported,
    },
    corpus: [pageText, facts, said.title, said.description, ...extraTexts],
    reading: keepReading(
      [
        { where: "your site", text: `${said.title}\n${said.description}\n${said.text}` },
        // Everything in the code: a search has to find what is behind a click too.
        ...(words ? [{ where: "your site", text: inCode, hidden: true }] : []),
        ...ownPages.map((p) => ({ where: `your site's page ${p.path}`, text: p.text })),
        ...others.map((e) => ({ where: `your other site ${e.host}`, text: `${e.title}\n${e.description}\n${e.text}` })),
      ],
      m.linkCheck.items
    ),
    imageIds: [...imageIds],
    caveats: [...(answer.caveats ?? []).map(String), ...extraCaveats, ...shots.skipped, ...peerShots.skipped, ...extraShots.skipped],
  };
}
