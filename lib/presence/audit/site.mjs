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
import { JUDGE_BRIEF, checksFromVerdicts, clip, criteriaLines, draftsFromFindings, measuredFactLines, normalizeForQuote, peerParts, subjectLines, surfaceCheckIds } from "./common.mjs";
import { usableImages } from "./image.mjs";
import { SITE_EXTRA, surfaceSchema } from "./schema.mjs";
import { makeCheck, shareCheck } from "./score.mjs";

/** @typedef {import("./types").Check} Check */
/** @typedef {import("./types").SiteFetcher} SiteFetcher */
/** @typedef {import("./types").SiteCapture} SiteCapture */

export const HTML_MAX_BYTES = 1_500_000;
export const PAGE_TIMEOUT_MS = 15_000;
export const LINK_TIMEOUT_MS = 8_000;
/** At most this many links are checked: a Worker request has a budget of subrequests. */
export const MAX_LINKS = 150;
export const LINK_CONCURRENCY = 6;
const PAGE_TEXT_MAX = 9000;
const MAX_SECTION_SHOTS = { desktop: 6, phone: 4 };

/** Core Web Vitals' own "good" and "needs improvement" lines, in milliseconds. */
export const SPEED = { fcp: { good: 1800, poor: 3000 }, lcp: { good: 2500, poor: 4000 } };

/** A response body as text, never more than `max` bytes. */
export async function readCapped(/** @type {Response} */ res, /** @type {number} */ max) {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let out = "";
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      out += decoder.decode(value, { stream: true });
      if (total >= max) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return out;
}

const attr = (/** @type {string} */ tag, /** @type {string} */ name) => {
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

/** 2xx and 3xx load; a bot wall is "blocked" (unsure, not broken); the rest is broken. */
export function linkVerdict(/** @type {number | null} */ status) {
  if (status == null) return "broken";
  if (status < 400) return "ok";
  if (status === 401 || status === 403 || status === 405 || status === 429 || status === 999) return "blocked";
  return "broken";
}

/**
 * Asks for every address once: HEAD, then GET when HEAD is refused or fails.
 * @param {string[]} urls
 * @param {SiteFetcher} fetcher
 * @param {{ concurrency?: number, timeoutMs?: number }} [options]
 */
export async function checkAllLinks(urls, fetcher, { concurrency = LINK_CONCURRENCY, timeoutMs = LINK_TIMEOUT_MS } = {}) {
  /** @type {{ url: string, status: number | null, verdict: string }[]} */
  const items = [];
  let next = 0;
  const one = async (/** @type {string} */ url) => {
    /** @type {number | null} */
    let status = null;
    for (const method of ["HEAD", "GET"]) {
      const got = await fetcher(url, { method, timeoutMs }).catch(() => null);
      if (got) {
        await got.res.body?.cancel().catch(() => {});
        status = got.res.status;
        if (linkVerdict(status) === "ok") break;
      }
    }
    return { url, status, verdict: linkVerdict(status) };
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, urls.length) }, async () => {
      while (next < urls.length) {
        const i = next++;
        items[i] = await one(urls[i]);
      }
    })
  );
  return {
    checked: items.length,
    ok: items.filter((i) => i.verdict === "ok").length,
    blocked: items.filter((i) => i.verdict === "blocked"),
    broken: items.filter((i) => i.verdict === "broken"),
  };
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
  const unnamedLinks = links.filter((l) => /^https?:\/\//i.test(l.href) && !l.text.trim()).map((l) => l.href);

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
    unnamedLinks,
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
 * @returns {Check[]}
 */
export function siteCodeChecks(m, capture) {
  /** @type {Check[]} */
  const checks = [];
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
  const unnamed = m.unnamedLinks.length;
  const altNote = `${a.images} images: ${a.missing} without an alt attribute, ${a.empty} with an empty one. ${unnamed} links have no text or label a screen reader could read${unnamed ? ` (${m.unnamedLinks.slice(0, 4).join(", ")})` : ""}.`;
  checks.push(
    !a.images
      ? makeCheck("site", "alt_text", "not_checked", { note: "No <img> elements in the page's HTML." })
      : a.missing / a.images > 0.2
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
Judge the first screen as a stranger with five seconds would: the five_second answer says, for "who", "what" and "next", what that stranger could tell (for example "partly: first name only").
Screenshots can catch an animation halfway (text still typing, a carousel between slides). Judge from what is settled, and say so in caveats when it mattered.`;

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
  const codeChecks = siteCodeChecks(m, capture);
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
  const depth = capture.firstProjectScreens;
  const extraFacts = [
    m.facts.template ? `- The page matches a known template: ${m.facts.template}.` : "- No known template was detected in the page's code.",
    m.facts.builder ? `- Built with a site builder: ${m.facts.builder}.` : "",
    typeof m.facts.footer_year === "number" ? `- The footer's year is ${m.facts.footer_year} (today is ${deps.now().toISOString().slice(0, 10)}).` : "",
    depth?.desktop != null ? `- The first project starts ${depth.desktop.toFixed(1)} screens down on desktop.` : "",
    depth?.phone != null ? `- The first project starts ${depth.phone.toFixed(1)} screens down on a phone.` : "",
    shots.images.length ? "" : "- There are no screenshots of this site: judge from the text alone, and answer \"unsure\" where only a screenshot could settle it.",
  ].filter(Boolean);
  const facts = `Measured facts (check id, result, detail):\n${measuredFactLines(codeChecks)}\n${extraFacts.join("\n")}`;
  const pageText = clip(m.text, PAGE_TEXT_MAX);
  const resolveIds = surfaceCheckIds("site");
  /** @type {import("./types").JudgeRequest["parts"]} */
  const parts = [
    { type: "text", text: subjectLines(input.subject) },
    { type: "text", text: `The site: ${m.finalUrl}\nCriteria to judge:\n${criteriaLines("site")}` },
    { type: "text", text: facts },
    ...shots.images.map((image) => /** @type {const} */ ({ type: "image", image })),
    { type: "text", text: `Text block "page text" (the page's visible text, top to bottom):\n${pageText}` },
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

  const imageIds = new Set([...shots.images, ...peerShots.images].map((i) => i.id));
  const known = { corpus: normalizeForQuote(`${pageText}\n${facts}\n${m.head.title}\n${m.head.description}`), imageIds, checkIds: new Set(resolveIds) };
  const aiChecks = checksFromVerdicts("site", answer.verdicts, known);
  const five = answer.five_second;
  const fiveCheck = aiChecks.find((c) => c.id === "site.five_second");
  if (fiveCheck && five) fiveCheck.note = `${fiveCheck.note} Who: ${five.who}. What: ${five.what}. What next: ${five.next}.`.trim();
  const { drafts, unsupported } = draftsFromFindings("site", answer.findings, known);
  deps.emit({ kind: "log", by: "ai", log: `five-second test: who ${five?.who ?? "?"}; what ${five?.what ?? "?"}; next ${five?.next ?? "?"}` });
  return {
    id: "site",
    status: "read",
    source: label,
    summary: String(answer.summary ?? ""),
    checks: [...aiChecks, ...codeChecks],
    findings: drafts,
    facts: { url: m.finalUrl, title: m.head.title, description: m.head.description, profiles: m.profiles, opening: m.text.slice(0, 1500), unsupported },
    corpus: [pageText, facts, m.head.title, m.head.description],
    imageIds: [...imageIds],
    caveats: [...(answer.caveats ?? []).map(String), ...shots.skipped, ...peerShots.skipped],
  };
}
