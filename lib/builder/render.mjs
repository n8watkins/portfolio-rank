// Draws a portfolio page from the public projection (lib/builder/schema.mjs),
// in one of three designs. Code builds the page; nothing the owner typed is
// ever markup: every string goes through esc(), every link through
// cleanUrl() again, and the page carries no script at all. The output is one
// self-contained HTML document (styles inline, no fonts or images fetched),
// so the same string can be served on the hosted-pages domain later, shown
// in a preview frame, or saved as a file.
//
// Rules every design keeps: empty sections and empty fields are left out
// (nothing is padded to look full), one h1 (the name), an h2 per section, an
// h3 per entry, visible focus, AA contrast, and no horizontal scroll at
// 360px (long links and emails wrap).
import { DESIGNS, cleanUrl, publicProjection } from "./schema.mjs";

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

/** A link's text without the scheme and trailing slash: "github.com/rowan". */
export const shortUrl = (u) => String(u).replace(/^https?:\/\//, "").replace(/^mailto:/, "").replace(/\/$/, "");

function link(href, text, { label } = {}) {
  const safe = cleanUrl(href);
  if (!safe) return esc(text);
  const ext = /^https?:/.test(safe) ? ' rel="noopener noreferrer"' : "";
  return `<a href="${esc(safe)}"${ext}${label ? ` aria-label="${esc(label)}"` : ""}>${esc(text)}</a>`;
}

const CONTACT_LABEL = { email: "Email", website: "Website", github: "GitHub", linkedin: "LinkedIn", phone: "Phone", address: "Address", other: "Link" };

/** One contact method as page content: a link where it can be one, text otherwise. */
function contactItem(c) {
  const label = c.label || CONTACT_LABEL[c.kind];
  if (c.kind === "email") return { label, html: link(`mailto:${c.value}`, c.value) };
  if (c.kind === "phone") {
    const digits = c.value.replace(/[^\d+]/g, "");
    return { label, html: digits.length >= 7 ? `<a href="tel:${esc(digits)}">${esc(c.value)}</a>` : esc(c.value) };
  }
  if (c.kind === "address") return { label, html: esc(c.value) };
  return { label, html: link(c.value, shortUrl(c.value)) };
}

/** A stable hue (0-359) for a string, so a project's colour block never changes between renders. */
export function hueOf(s) {
  let h = 2166136261;
  for (const ch of String(s)) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return Math.abs(h) % 360;
}

const initials = (title) =>
  String(title)
    .split(/[\s_-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("") || "?";

function projectLinks(p, cls = "links") {
  const items = [];
  if (p.url) items.push(link(p.url, "Live site", { label: `${p.title}: live site` }));
  if (p.repoUrl) items.push(link(p.repoUrl, "Code", { label: `${p.title}: code` }));
  return items.length ? `<p class="${cls}">${items.join(`<span aria-hidden="true"> · </span>`)}</p>` : "";
}

const tagList = (tags, cls = "tags") => (tags?.length ? `<ul class="${cls}" aria-label="Built with">${tags.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : "");
const bullets = (items, cls = "bullets") => (items?.length ? `<ul class="${cls}">${items.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : "");
const paragraphs = (text) =>
  text
    ? text
        .split(/\n{2,}/)
        .map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`)
        .join("")
    : "";
const stars = (p) => (p.stars ? `<span class="stars" aria-label="${p.stars} stars on GitHub">★ ${esc(p.stars.toLocaleString("en-US"))}</span>` : "");

// ---------------------------------------------------------------- page shell

const BASE_CSS = `
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;min-width:0;overflow-wrap:break-word}
a{overflow-wrap:anywhere}
:focus-visible{outline:3px solid var(--focus);outline-offset:2px;border-radius:2px}
ul{padding:0;margin:0;list-style:none}
h1,h2,h3,p{margin:0}
.skip{position:absolute;left:-9999px;top:0;padding:.5rem 1rem;background:var(--ink);color:var(--bg)}
.skip:focus{left:.5rem;top:.5rem;z-index:1}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`;

function shell({ title, description, css, body, design }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>${esc(title)}</title>
${description ? `<meta name="description" content="${esc(description)}">` : ""}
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

// ---------------------------------------------------------------- design 1: text-first résumé

const RESUME_CSS = `
:root{--bg:#fbfaf6;--ink:#1c1b19;--mute:#5d5a53;--rule:#e2ded4;--accent:#8a3b12;--focus:#8a3b12}
body{background:var(--bg);color:var(--ink);font:17px/1.6 "Iowan Old Style","Palatino Linotype",Palatino,"Book Antiqua",Georgia,serif}
.page{max-width:50rem;margin:0 auto;padding:3rem 1.25rem 4rem}
header{border-bottom:2px solid var(--ink);padding-bottom:1.5rem;margin-bottom:2rem}
h1{font-size:clamp(2rem,6vw,2.75rem);line-height:1.1;letter-spacing:-.01em;font-weight:600}
.headline{margin-top:.5rem;font-size:1.15rem;color:var(--mute);font-style:italic}
.meta{margin-top:1rem;display:flex;flex-wrap:wrap;gap:.25rem 1.25rem;font:500 .9rem/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--mute)}
.meta a{color:var(--ink)}
.summary p+p{margin-top:.75rem}
section{display:grid;grid-template-columns:1fr;gap:.5rem 2rem;padding:1.5rem 0;border-top:1px solid var(--rule)}
section:first-of-type{border-top:0;padding-top:0}
h2{font:700 .78rem/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;letter-spacing:.12em;text-transform:uppercase;color:var(--accent);padding-top:.3rem}
.sec-body,.entry{min-width:0}
.entry+.entry{margin-top:1.4rem}
.entry-head{display:flex;flex-wrap:wrap;justify-content:space-between;gap:0 1rem;align-items:baseline}
h3{font-size:1.08rem;font-weight:600}
.org{color:var(--mute)}
.when{font:500 .85rem/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--mute);white-space:nowrap}
.entry>p{margin-top:.25rem}
.bullets{margin-top:.4rem}
.bullets li{padding-left:1.1rem;position:relative}
.bullets li::before{content:"–";position:absolute;left:0;color:var(--mute)}
.tags{display:inline;font:500 .85rem/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--mute)}
.tags li{display:inline}
.tags li+li::before{content:", "}
.links{margin-top:.3rem;font:500 .9rem/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:var(--accent);text-underline-offset:.18em}
.stars{font:500 .85rem/1.5 system-ui,sans-serif;color:var(--mute);margin-left:.5rem}
.skills{font-size:1rem}
@media (min-width:44rem){.page{padding-top:4.5rem}section{grid-template-columns:9rem minmax(0,1fr)}}
@media print{body{background:#fff;font-size:11pt}.page{padding:0}.skip{display:none}a{color:var(--ink);text-decoration:none}}
`;

function resumeBody(c) {
  const contact = c.contact.map(contactItem);
  const meta = [c.profile.location ? `<span>${esc(c.profile.location)}</span>` : "", ...contact.map((x) => `<span>${x.html}</span>`)].filter(Boolean);
  const sections = {
    projects: () =>
      c.projects.length
        ? section("Projects", c.projects.map((p) => `<article class="entry"><div class="entry-head"><h3>${esc(p.title)}${stars(p)}</h3>${p.role ? `<span class="when">${esc(p.role)}</span>` : ""}</div>${p.summary ? `<p>${esc(p.summary)}</p>` : ""}${bullets(p.highlights)}${p.tags.length ? `<p>${tagList(p.tags)}</p>` : ""}${projectLinks(p)}</article>`).join(""))
        : "",
    experience: () =>
      c.experience.length
        ? section("Experience", c.experience.map((e) => `<article class="entry"><div class="entry-head"><h3>${esc(e.title || e.org)}${e.title && e.org ? ` <span class="org">· ${esc(e.org)}</span>` : ""}</h3>${dateRange(e.start, e.end) ? `<span class="when">${esc(dateRange(e.start, e.end))}</span>` : ""}</div>${e.location ? `<p class="org">${esc(e.location)}</p>` : ""}${bullets(e.highlights)}</article>`).join(""))
        : "",
    education: () =>
      c.education.length
        ? section("Education", c.education.map((e) => `<article class="entry"><div class="entry-head"><h3>${esc(e.school)}</h3>${dateRange(e.start, e.end) ? `<span class="when">${esc(dateRange(e.start, e.end))}</span>` : ""}</div>${e.credential ? `<p class="org">${esc(e.credential)}</p>` : ""}</article>`).join(""))
        : "",
    skills: () => (c.skills.length ? section("Skills", `<p class="skills">${c.skills.map(esc).join(", ")}</p>`) : ""),
  };
  return `<div class="page">
<header>
<h1>${esc(c.profile.name)}</h1>
${c.profile.headline ? `<p class="headline">${esc(c.profile.headline)}</p>` : ""}
${meta.length ? `<p class="meta">${meta.join("")}</p>` : ""}
</header>
<main id="main">
${c.profile.summary ? section("About", `<div class="summary">${paragraphs(c.profile.summary)}</div>`) : ""}
${c.sectionOrder.map((s) => sections[s]()).join("\n")}
</main>
</div>`;
}

function section(title, inner, cls = "") {
  const id = `s-${title.toLowerCase().replace(/[^a-z]+/g, "-")}`;
  return `<section aria-labelledby="${id}"${cls ? ` class="${cls}"` : ""}><h2 id="${id}">${esc(title)}</h2><div class="sec-body">${inner}</div></section>`;
}

// ---------------------------------------------------------------- design 2: project gallery

const GALLERY_CSS = `
:root{--bg:#0e1014;--card:#171a21;--raised:#1f232c;--ink:#eef0f4;--mute:#a3a9b6;--edge:#2a2f3a;--accent:#7dd3a8;--focus:#7dd3a8}
body{background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.page{max-width:72rem;margin:0 auto;padding:2.5rem 1rem 4rem}
header{padding:1rem 0 2.5rem}
h1{font-size:clamp(2.2rem,8vw,4rem);line-height:1;letter-spacing:-.03em;font-weight:800}
.headline{margin-top:.9rem;font-size:clamp(1.05rem,3vw,1.35rem);color:var(--mute);max-width:40rem}
.summary{margin-top:1rem;max-width:42rem;color:var(--ink)}
.summary p+p{margin-top:.75rem}
.contact{margin-top:1.4rem;display:flex;flex-wrap:wrap;gap:.5rem}
.contact li{min-width:0;max-width:100%}
.contact a,.contact span{display:inline-block;max-width:100%;padding:.4rem .8rem;border:1px solid var(--edge);border-radius:999px;color:var(--ink);text-decoration:none;font-size:.9rem;background:var(--card)}
.contact a:hover{border-color:var(--accent)}
.where{color:var(--mute);font-size:.95rem;margin-top:.6rem}
h2{font-size:.8rem;letter-spacing:.14em;text-transform:uppercase;color:var(--mute);font-weight:700;margin:2.5rem 0 1rem}
.grid{display:grid;grid-template-columns:1fr;gap:1rem}
.card{background:var(--card);border:1px solid var(--edge);border-radius:14px;overflow:hidden;display:flex;flex-direction:column;min-width:0}
.swatch{aspect-ratio:16/7;display:grid;place-items:center;font-weight:800;font-size:2.4rem;letter-spacing:-.02em;color:rgba(255,255,255,.92)}
.card-body{padding:1rem 1.1rem 1.2rem;display:flex;flex-direction:column;gap:.55rem;flex:1}
.card h3{font-size:1.15rem;font-weight:700;display:flex;flex-wrap:wrap;gap:.25rem .6rem;align-items:baseline}
.stars{font-size:.85rem;font-weight:500;color:var(--mute)}
.role{font-size:.85rem;color:var(--mute)}
.card p{color:#d3d7df}
.bullets li{padding-left:1rem;position:relative;font-size:.92rem;color:#d3d7df}
.bullets li::before{content:"";position:absolute;left:0;top:.62em;width:.35rem;height:.35rem;border-radius:50%;background:var(--accent)}
.tags{display:flex;flex-wrap:wrap;gap:.35rem}
.tags li{font-size:.78rem;padding:.15rem .55rem;border-radius:999px;background:var(--raised);color:var(--mute)}
.links{margin-top:auto;padding-top:.3rem;font-weight:600;font-size:.92rem}
a{color:var(--accent);text-underline-offset:.18em}
.rows{display:grid;gap:.75rem}
.row{background:var(--card);border:1px solid var(--edge);border-radius:12px;padding:1rem 1.1rem;min-width:0}
.row-head{display:flex;flex-wrap:wrap;justify-content:space-between;gap:.2rem 1rem;align-items:baseline}
.row h3{font-size:1.02rem;font-weight:650}
.when,.org{color:var(--mute);font-size:.9rem}
.row .bullets{margin-top:.5rem}
.skills{display:flex;flex-wrap:wrap;gap:.4rem}
.skills li{padding:.35rem .75rem;border:1px solid var(--edge);border-radius:8px;font-size:.9rem}
@media (min-width:40rem){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}.page{padding:3.5rem 1.5rem 5rem}}
@media (min-width:64rem){.grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
`;

function galleryBody(c) {
  const contact = c.contact.map(contactItem);
  const card = (p) => {
    const h = hueOf(p.title);
    return `<article class="card"><div class="swatch" aria-hidden="true" style="background:linear-gradient(135deg,hsl(${h} 55% 38%),hsl(${(h + 40) % 360} 60% 24%))">${esc(initials(p.title))}</div><div class="card-body"><h3>${esc(p.title)}${stars(p)}</h3>${p.role ? `<p class="role">${esc(p.role)}</p>` : ""}${p.summary ? `<p>${esc(p.summary)}</p>` : ""}${bullets(p.highlights)}${tagList(p.tags)}${projectLinks(p)}</div></article>`;
  };
  const sections = {
    projects: () => (c.projects.length ? `<section aria-labelledby="s-projects"><h2 id="s-projects">Projects</h2><div class="grid">${c.projects.map(card).join("")}</div></section>` : ""),
    experience: () =>
      c.experience.length
        ? `<section aria-labelledby="s-experience"><h2 id="s-experience">Experience</h2><div class="rows">${c.experience.map((e) => `<article class="row"><div class="row-head"><h3>${esc(e.title || e.org)}${e.title && e.org ? ` <span class="org">at ${esc(e.org)}</span>` : ""}</h3>${dateRange(e.start, e.end) ? `<span class="when">${esc(dateRange(e.start, e.end))}</span>` : ""}</div>${e.location ? `<p class="org">${esc(e.location)}</p>` : ""}${bullets(e.highlights)}</article>`).join("")}</div></section>`
        : "",
    education: () =>
      c.education.length
        ? `<section aria-labelledby="s-education"><h2 id="s-education">Education</h2><div class="rows">${c.education.map((e) => `<article class="row"><div class="row-head"><h3>${esc(e.school)}</h3>${dateRange(e.start, e.end) ? `<span class="when">${esc(dateRange(e.start, e.end))}</span>` : ""}</div>${e.credential ? `<p class="org">${esc(e.credential)}</p>` : ""}</article>`).join("")}</div></section>`
        : "",
    skills: () => (c.skills.length ? `<section aria-labelledby="s-skills"><h2 id="s-skills">Skills</h2><ul class="skills">${c.skills.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></section>` : ""),
  };
  return `<div class="page">
<header>
<h1>${esc(c.profile.name)}</h1>
${c.profile.headline ? `<p class="headline">${esc(c.profile.headline)}</p>` : ""}
${c.profile.location ? `<p class="where">${esc(c.profile.location)}</p>` : ""}
${c.profile.summary ? `<div class="summary">${paragraphs(c.profile.summary)}</div>` : ""}
${contact.length ? `<ul class="contact" aria-label="Contact">${contact.map((x) => `<li>${x.html.startsWith("<a") ? x.html : `<span>${x.html}</span>`}</li>`).join("")}</ul>` : ""}
</header>
<main id="main">
${c.sectionOrder.map((s) => sections[s]()).join("\n")}
</main>
</div>`;
}

// ---------------------------------------------------------------- design 3: case study

const CASE_CSS = `
:root{--bg:#ffffff;--ink:#14161a;--mute:#5b6270;--rule:#e6e8ec;--soft:#f3f4f6;--accent:#3346d3;--focus:#3346d3}
body{background:var(--bg);color:var(--ink);font:17px/1.65 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.hero{background:var(--soft);border-bottom:1px solid var(--rule)}
.hero-in,.page{max-width:68rem;margin:0 auto;padding:0 1.25rem}
.hero-in{padding-top:3rem;padding-bottom:2.5rem}
.eyebrow{font-size:.8rem;letter-spacing:.14em;text-transform:uppercase;color:var(--accent);font-weight:700}
h1{font-size:clamp(2.1rem,7vw,3.6rem);line-height:1.05;letter-spacing:-.025em;font-weight:750;margin-top:.4rem}
.headline{margin-top:.8rem;font-size:clamp(1.1rem,3vw,1.4rem);color:var(--mute);max-width:44rem;line-height:1.45}
.summary{margin-top:1.1rem;max-width:44rem}
.summary p+p{margin-top:.75rem}
.contact{margin-top:1.4rem;display:flex;flex-wrap:wrap;gap:.4rem 1.4rem;font-size:.95rem}
.contact li{min-width:0}
.contact .k{color:var(--mute);margin-right:.35rem}
a{color:var(--accent);text-underline-offset:.2em}
h2{font-size:.8rem;letter-spacing:.14em;text-transform:uppercase;color:var(--mute);font-weight:700;padding-top:3rem;margin-bottom:1.25rem}
.study{display:grid;grid-template-columns:1fr;gap:1rem 2.5rem;padding:2rem 0;border-top:1px solid var(--rule)}
.study:first-of-type{border-top:0;padding-top:0}
.num{font-size:2.6rem;font-weight:800;line-height:1;color:var(--accent);letter-spacing:-.03em}
.study h3{font-size:clamp(1.4rem,4vw,1.9rem);line-height:1.2;letter-spacing:-.015em;margin-top:.4rem}
.side{min-width:0}
.side dl{margin:1rem 0 0;display:grid;gap:.6rem;font-size:.92rem}
.side dt{color:var(--mute);font-size:.75rem;letter-spacing:.1em;text-transform:uppercase;font-weight:700}
.side dd{margin:0}
.tags{display:flex;flex-wrap:wrap;gap:.35rem}
.tags li{font-size:.82rem;padding:.1rem .55rem;border:1px solid var(--rule);border-radius:6px;background:var(--soft)}
.story{min-width:0;display:grid;gap:1.1rem}
.story h4{font-size:.95rem;font-weight:700;margin:0 0 .2rem}
.story p{margin:0}
.lede{font-size:1.1rem}
.bullets li{padding-left:1.2rem;position:relative}
.bullets li+li{margin-top:.3rem}
.bullets li::before{content:"→";position:absolute;left:0;color:var(--accent)}
.timeline li{display:grid;grid-template-columns:1fr;gap:.1rem 1.5rem;padding:1rem 0;border-top:1px solid var(--rule)}
.timeline li:first-child{border-top:0}
.timeline h3{font-size:1.05rem}
.when,.org{color:var(--mute);font-size:.92rem}
.timeline .bullets{margin-top:.4rem;font-size:.95rem}
.skills{font-size:1rem;color:var(--ink)}
footer{height:3rem}
@media (min-width:48rem){.study{grid-template-columns:16rem minmax(0,1fr)}.timeline li{grid-template-columns:11rem minmax(0,1fr)}.hero-in{padding-top:5rem;padding-bottom:3.5rem}}
`;

function caseBody(c) {
  const contact = c.contact.map(contactItem);
  const study = (p, i) => {
    const s = p.story;
    const meta = [
      p.role ? `<div><dt>Role</dt><dd>${esc(p.role)}</dd></div>` : "",
      p.tags.length ? `<div><dt>Built with</dt><dd>${tagList(p.tags)}</dd></div>` : "",
      p.stars ? `<div><dt>GitHub</dt><dd>${stars(p)}</dd></div>` : "",
      p.url || p.repoUrl ? `<div><dt>Links</dt><dd>${projectLinks(p, "plain")}</dd></div>` : "",
    ].filter(Boolean);
    const story = s
      ? [["The problem", s.problem], ["The approach", s.approach], ["The outcome", s.outcome]]
          .filter(([, t]) => t)
          .map(([h, t]) => `<div><h4>${h}</h4>${paragraphs(t)}</div>`)
          .join("")
      : "";
    return `<article class="study"><div class="side"><p class="num" aria-hidden="true">${String(i + 1).padStart(2, "0")}</p><h3>${esc(p.title)}</h3>${meta.length ? `<dl>${meta.join("")}</dl>` : ""}</div><div class="story">${p.summary ? `<p class="lede">${esc(p.summary)}</p>` : ""}${story}${bullets(p.highlights)}</div></article>`;
  };
  const sections = {
    projects: () => (c.projects.length ? `<section aria-labelledby="s-projects"><h2 id="s-projects">Selected work</h2>${c.projects.map(study).join("")}</section>` : ""),
    experience: () =>
      c.experience.length
        ? `<section aria-labelledby="s-experience"><h2 id="s-experience">Experience</h2><ul class="timeline">${c.experience.map((e) => `<li><p class="when">${esc(dateRange(e.start, e.end))}</p><div><h3>${esc(e.title || e.org)}</h3>${e.title && e.org ? `<p class="org">${esc(e.org)}${e.location ? ` · ${esc(e.location)}` : ""}</p>` : e.location ? `<p class="org">${esc(e.location)}</p>` : ""}${bullets(e.highlights)}</div></li>`).join("")}</ul></section>`
        : "",
    education: () =>
      c.education.length
        ? `<section aria-labelledby="s-education"><h2 id="s-education">Education</h2><ul class="timeline">${c.education.map((e) => `<li><p class="when">${esc(dateRange(e.start, e.end))}</p><div><h3>${esc(e.school)}</h3>${e.credential ? `<p class="org">${esc(e.credential)}</p>` : ""}</div></li>`).join("")}</ul></section>`
        : "",
    skills: () => (c.skills.length ? `<section aria-labelledby="s-skills"><h2 id="s-skills">Skills</h2><p class="skills">${c.skills.map(esc).join(" · ")}</p></section>` : ""),
  };
  return `<header class="hero"><div class="hero-in">
${c.profile.location ? `<p class="eyebrow">${esc(c.profile.location)}</p>` : ""}
<h1>${esc(c.profile.name)}</h1>
${c.profile.headline ? `<p class="headline">${esc(c.profile.headline)}</p>` : ""}
${c.profile.summary ? `<div class="summary">${paragraphs(c.profile.summary)}</div>` : ""}
${contact.length ? `<ul class="contact" aria-label="Contact">${contact.map((x) => `<li><span class="k">${esc(x.label)}</span>${x.html}</li>`).join("")}</ul>` : ""}
</div></header>
<main id="main" class="page">
${c.sectionOrder.map((s) => sections[s]()).join("\n")}
</main>
<footer></footer>`;
}

const DESIGN_IMPL = {
  resume: { css: RESUME_CSS, body: resumeBody },
  gallery: { css: GALLERY_CSS, body: galleryBody },
  casestudy: { css: CASE_CSS, body: caseBody },
};

/** Display names for the design switch. */
export const DESIGN_NAMES = { resume: "Résumé", gallery: "Project gallery", casestudy: "Case study" };

/**
 * The whole page as an HTML document. `content` may be a draft or a public
 * projection: it is always projected again here, so a hidden field can never
 * reach the page by being passed the draft. `design` defaults to the
 * content's own theme.
 */
export function renderPortfolio(content, design) {
  const c = publicProjection(content);
  const d = DESIGNS.includes(design) ? design : c.theme;
  const impl = DESIGN_IMPL[d];
  const title = c.profile.headline ? `${c.profile.name} - ${c.profile.headline}` : c.profile.name || "Portfolio";
  const description = c.profile.headline || (c.profile.summary ? c.profile.summary.slice(0, 160) : "");
  return shell({ title, description, css: impl.css, body: impl.body(c), design: d });
}
