// Pieces every builder design shares (lib/builder/render.mjs draws the page):
// escaping, dates, links, contact methods, project pictures, embedded fonts
// and the page shell. Nothing the owner typed is ever markup: every string
// goes through esc(), every link through cleanUrl() again, and a picture is
// only ever a data: image the page carries itself.
import { cleanScreenshot, cleanUrl } from "../schema.mjs";

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Text made safe for HTML content and attribute values. */
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2022-04" reads as "Apr 2022"; anything else is shown as written. */
export function formatDate(d) {
  const m = /^(\d{4})-(\d{2})$/.exec(d ?? "");
  if (m && +m[2] >= 1 && +m[2] <= 12) return `${MONTHS[+m[2] - 1]} ${m[1]}`;
  return d ?? "";
}
/** "Apr 2022 – Present", one end alone, or "". */
export function dateRange(start, end) {
  const a = formatDate(start);
  const b = formatDate(end);
  return a && b ? `${a} – ${b}` : a || b;
}
/** True when an end date means the job is still going. */
export const isCurrent = (end) => /^(present|current|now)$/i.test(String(end ?? "").trim());

/** A link's text without the scheme, "www." and trailing slash: "github.com/rowan". */
export const shortUrl = (u) =>
  String(u)
    .replace(/^https?:\/\//, "")
    .replace(/^mailto:/, "")
    .replace(/^www\./, "")
    .replace(/\/$/, "");

/** A link, or the text alone when the address is not one a page may carry. */
export function link(href, text, { label, cls } = {}) {
  const safe = cleanUrl(href);
  if (!safe) return esc(text);
  const ext = /^https?:/.test(safe) ? ' rel="noopener noreferrer"' : "";
  return `<a href="${esc(safe)}"${cls ? ` class="${cls}"` : ""}${ext}${label ? ` aria-label="${esc(label)}"` : ""}>${esc(text)}</a>`;
}

const CONTACT_LABEL = { email: "Email", website: "Website", github: "GitHub", linkedin: "LinkedIn", phone: "Phone", address: "Address", other: "Link" };

/**
 * One contact method: { kind, label, text, href }. `href` is "" when it
 * cannot be a link (an address, a short phone number, a bad URL). `text` is
 * what the page shows: the address itself for email, a short form for links.
 */
export function contactItem(c) {
  const label = c.label || CONTACT_LABEL[c.kind] || "Link";
  if (c.kind === "email") {
    const href = cleanUrl(`mailto:${c.value}`);
    return { kind: c.kind, label, text: c.value, href };
  }
  if (c.kind === "phone") {
    const digits = c.value.replace(/[^\d+]/g, "");
    return { kind: c.kind, label, text: c.value, href: digits.length >= 7 ? `tel:${digits}` : "" };
  }
  if (c.kind === "address") return { kind: c.kind, label, text: c.value, href: "" };
  const href = cleanUrl(c.value);
  return { kind: c.kind, label, text: shortUrl(c.value), href };
}

/** A contact method as markup: a link where it can be one, text otherwise. */
export function contactHtml(x, { text = x.text, cls, label } = {}) {
  if (!x.href) return `<span${cls ? ` class="${cls}"` : ""}>${esc(text)}</span>`;
  const ext = /^https?:/.test(x.href) ? ' rel="noopener noreferrer"' : "";
  return `<a href="${esc(x.href)}"${cls ? ` class="${cls}"` : ""}${ext}${label ? ` aria-label="${esc(label)}"` : ""}>${esc(text)}</a>`;
}

/** The way to reach someone a page leads with: email, then a website, LinkedIn, GitHub, anything linkable. */
export function primaryContact(list) {
  for (const kind of ["email", "website", "linkedin", "github", "other"]) {
    const hit = list.find((x) => x.kind === kind && x.href);
    if (hit) return hit;
  }
  return null;
}

/** A stable hue (0-359) for a string, so a colour never changes between renders. */
export function hueOf(s) {
  let h = 2166136261;
  for (const ch of String(s)) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return Math.abs(h) % 360;
}

export const bullets = (items, cls = "bullets") => (items?.length ? `<ul class="${cls}">${items.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : "");
export const paragraphs = (text) =>
  text
    ? text
        .split(/\n{2,}/)
        .map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`)
        .join("")
    : "";
export const starCount = (p) => (p.stars ? `<span class="stars" aria-label="${p.stars} stars on GitHub">★ ${esc(p.stars.toLocaleString("en-US"))}</span>` : "");

/** The live-site and code links of a project, each with a label that names the project. */
export function projectLinkList(p, { live = "Live site", code = "Code", cls } = {}) {
  const out = [];
  if (p.url) out.push(link(p.url, live, { label: `${p.title}: ${live.toLowerCase()}`, cls }));
  if (p.repoUrl) out.push(link(p.repoUrl, code, { label: `${p.title}: ${code.toLowerCase()}`, cls }));
  return out.filter((h) => h.startsWith("<a"));
}

/**
 * A project's screenshot as the page may show it, or "": checked again here
 * (a stored PNG, JPEG or WebP, schema.mjs cleanScreenshot), as links are.
 * The page's policy (img-src data:) would block any other address anyway.
 */
export const screenshotOf = (p) => cleanScreenshot(p.screenshot).value || "";

/** The address the "Made with PortfolioRank" line links to. */
export const CREDIT_URL = "https://portfoliorank.dev/";
/** The small "Made with PortfolioRank" line free hosted pages carry, or "" without it. */
export const creditHtml = (on) => (on ? `<p class="credit">Made with <a href="${CREDIT_URL}" rel="noopener">PortfolioRank</a></p>` : "");

/** One embedded font: an @font-face rule whose file is a data: URI. */
export const fontFace = (family, b64, { weight = "400", style = "normal" } = {}) =>
  `@font-face{font-family:"${family}";src:url(data:font/woff2;base64,${b64}) format("woff2");font-weight:${weight};font-style:${style};font-display:swap}`;

/** Sections are found by these ids (tests rely on them): s-about, s-projects, s-experience, s-education, s-skills. */
export const sid = (key) => `s-${key}`;

const BASE_CSS = `
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;min-width:0;overflow-wrap:anywhere;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
:focus-visible{outline:3px solid var(--focus);outline-offset:3px;border-radius:3px}
ul,ol{padding:0;margin:0;list-style:none}
h1,h2,h3,h4,p,figure,dl,dd{margin:0}
img{display:block;max-width:100%;height:auto}
.skip{position:absolute;left:-9999px;top:0;padding:.6rem 1rem;background:var(--ink);color:var(--bg);z-index:9}
.skip:focus{left:.5rem;top:.5rem}
.vh{position:absolute!important;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
`;

/**
 * The policy every page carries (and a host should also send as a header,
 * adding frame-ancestors). No script-src, so default-src 'none' forbids every
 * script: inline, outside or injected. That is what makes it safe to host
 * pages on a portfoliorank.dev subdomain (docs/BUILDER.md, "Hosting").
 */
export const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";

/** The whole document around a design's body. */
export function shell({ title, description, css, body, design, colorScheme = "light dark", themeColor }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>${esc(title)}</title>
${description ? `<meta name="description" content="${esc(description)}">` : ""}
<meta property="og:type" content="profile">
<meta property="og:title" content="${esc(title)}">
${description ? `<meta property="og:description" content="${esc(description)}">` : ""}
<meta name="color-scheme" content="${colorScheme}">
${themeColor ? `<meta name="theme-color" content="${themeColor}">` : ""}
<meta name="generator" content="PortfolioRank builder, design ${esc(design)}">
<style>${BASE_CSS}${css}</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
${body}
</body>
</html>
`;
}
