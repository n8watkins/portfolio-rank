// Casebook (design key "casestudy"): each project told as a short case. The
// name and project titles are set large in Instrument Serif over Instrument
// Sans text; each study opens with its facts (role, stack, links), shows the
// screenshot wide, then walks through problem, approach and outcome, the one
// real sequence on the page, so it alone is numbered. A "Now" note shows the
// current job when the résumé has one. Cobalt on white, and the same at night.
import { contactHtml, contactItem, dateRange, esc, fontFace, formatDate, isCurrent, paragraphs, primaryContact, projectLinkList, screenshotOf, sid } from "./parts.mjs";
import { pageAccent } from "./color.mjs";
import { caseSans, caseSerif } from "./fonts.mjs";

/** Casebook's own cobalt; a chosen accent is link text on the page and on the contact band. */
export const CASEBOOK_ACCENT = { start: { light: "#2347d6", dark: "#93adff" }, light: { against: ["#ffffff", "#f2f4f8"] }, dark: { against: ["#0d131d", "#141c28"] } };

const css = (a) => `
${fontFace("Case Serif", caseSerif)}
${fontFace("Case Sans", caseSans, { weight: "400 700" })}
:root{--bg:#fff;--ink:#101a2b;--mute:#4e5a6b;--rule:#d9dee6;--soft:#f2f4f8;--accent:${a.light};--focus:${a.light}}
@media (prefers-color-scheme:dark){:root{--bg:#0d131d;--ink:#e7ecf4;--mute:#a2adbd;--rule:#263142;--soft:#141c28;--accent:${a.dark};--focus:${a.dark}}}
body{background:var(--bg);color:var(--ink);font:400 1.0625rem/1.65 "Case Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:var(--accent);text-decoration-thickness:1px;text-underline-offset:.22em}
a:hover{text-decoration-thickness:2px}
.serif{font-family:"Case Serif","Iowan Old Style",Georgia,serif;font-weight:400}
.wrap{max-width:72rem;margin:0 auto;padding:0 1.25rem}
.hero{padding:3.2rem 0 2.6rem;border-bottom:1px solid var(--rule)}
h1{font:400 clamp(3.2rem,14vw,8.5rem)/.92 "Case Serif","Iowan Old Style",Georgia,serif;letter-spacing:-.02em}
.headline{margin-top:1rem;font-size:clamp(1.15rem,3.2vw,1.5rem);line-height:1.4;font-weight:500;max-width:30em}
.cols{display:grid;gap:1.6rem;margin-top:2rem}
.summary{max-width:38rem;color:var(--mute)}
.summary p+p{margin-top:.8rem}
.now{border-left:2px solid var(--accent);padding:.1rem 0 .1rem 1rem;max-width:24rem}
.now p:first-child{font-weight:600}
.now .when{color:var(--mute);font-size:.95rem}
.reach{display:flex;flex-wrap:wrap;gap:.4rem 1.6rem;margin-top:1.8rem;font-weight:500}
.reach li{min-width:0}
.reach .k{color:var(--mute);font-weight:400;margin-right:.4rem}
section{padding:3rem 0 1rem}
h2{font:400 clamp(2rem,6vw,3.2rem)/1 "Case Serif","Iowan Old Style",Georgia,serif;letter-spacing:-.01em;margin-bottom:1.8rem}
.study{padding:2.2rem 0 2.6rem;border-top:1px solid var(--rule)}
.study h3{font:400 clamp(2rem,7vw,3.6rem)/1 "Case Serif","Iowan Old Style",Georgia,serif;letter-spacing:-.015em}
.study .lede{margin-top:.8rem;font-size:clamp(1.1rem,2.6vw,1.3rem);line-height:1.5;max-width:36rem}
.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,11rem),1fr));gap:1rem 2rem;margin-top:1.5rem;padding:1rem 0;border-top:1px solid var(--rule);border-bottom:1px solid var(--rule);font-size:.97rem}
.facts dt{color:var(--mute);font-size:.88rem}
.facts dd{font-weight:500}
.facts dd a+a{margin-left:1rem}
.study figure{margin-top:1.8rem;border-radius:10px;overflow:hidden;border:1px solid var(--rule);background:var(--soft)}
.study figure img{width:100%}
.steps{display:grid;gap:1.4rem;margin-top:1.8rem;counter-reset:step}
.steps li{counter-increment:step}
.steps h4{display:flex;align-items:baseline;gap:.6rem;font-size:1rem;font-weight:700;line-height:1.3;margin-bottom:.3rem}
.steps h4::before{content:counter(step);flex:none;min-width:1.2rem;font:400 1.9rem/1 "Case Serif",Georgia,serif;color:var(--accent)}
.steps p{color:var(--mute)}
.steps p+p{margin-top:.5rem}
.bullets{margin-top:1.4rem;display:grid;gap:.4rem;max-width:40rem}
.bullets li{position:relative;padding-left:1.2rem}
.bullets li::before{content:"";position:absolute;left:0;top:.7em;width:.45rem;height:.45rem;border:1.5px solid var(--accent);border-radius:50%}
.brief{display:grid;gap:.5rem;padding:1.6rem 0;border-top:1px solid var(--rule)}
.brief h3{font:400 clamp(1.6rem,5vw,2.3rem)/1.05 "Case Serif",Georgia,serif}
.brief .bullets{margin-top:.4rem}
.brief .facts{margin-top:.6rem}
.time>li{display:grid;gap:.1rem 2rem;padding:1.2rem 0;border-top:1px solid var(--rule)}
.time h3{font-size:1.15rem;font-weight:600}
.when,.org{color:var(--mute);font-size:.97rem;font-variant-numeric:tabular-nums}
.where{margin-top:1rem}
.time .bullets{margin-top:.5rem;font-size:.98rem}
.skills{font-size:1.15rem;max-width:44rem;line-height:1.7}
.end{margin-top:3rem;padding:3rem 0 3.5rem;background:var(--soft);border-top:1px solid var(--rule)}
.end p.serif{font-size:clamp(1.8rem,6vw,3rem);line-height:1.1}
.end ul{display:flex;flex-wrap:wrap;gap:.4rem 1.6rem;margin-top:1.2rem;font-weight:500}
.end li{min-width:0}
.credit{margin-top:2rem;color:var(--mute);font-size:.92rem}
.end .serif+.credit{margin-top:2.4rem}
@media (min-width:52rem){
 .wrap{padding:0 2.5rem}
 .hero{padding:5.5rem 0 3.5rem}
 .cols{grid-template-columns:minmax(0,1fr) 20rem;gap:3rem;align-items:start}
 .steps{grid-template-columns:repeat(3,minmax(0,1fr));gap:2rem}
 .time>li{grid-template-columns:12rem minmax(0,1fr)}
}
`;

function facts(p) {
  const links = projectLinkList(p, { live: "Live site", code: "Code" });
  const rows = [
    p.role ? ["Role", esc(p.role)] : null,
    p.tags.length ? ["Built with", esc(p.tags.join(", "))] : null,
    p.stars ? ["On GitHub", `${esc(p.stars.toLocaleString("en-US"))} stars`] : null,
    links.length ? ["Links", links.join("")] : null,
  ].filter(Boolean);
  return rows.length ? `<dl class="facts">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>` : "";
}

export function draw(c, { credit = "" } = {}) {
  const contact = c.contact.map(contactItem);
  const lead = primaryContact(contact);
  const now = c.experience.find((e) => isCurrent(e.end));
  const studies = c.projects.map((p) => {
    const img = screenshotOf(p);
    const s = p.story;
    const steps = s ? [["Problem", s.problem], ["Approach", s.approach], ["Outcome", s.outcome]].filter(([, t]) => t) : [];
    const bl = p.highlights.length ? `<ul class="bullets">${p.highlights.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>` : "";
    if (!steps.length && !img)
      return `<article class="brief"><h3>${esc(p.title)}</h3>${p.summary ? `<p>${esc(p.summary)}</p>` : ""}${bl}${facts(p)}</article>`;
    return `<article class="study"><h3>${esc(p.title)}</h3>${p.summary ? `<p class="lede">${esc(p.summary)}</p>` : ""}${facts(p)}${img ? `<figure><img src="${esc(img)}" alt="Screenshot of ${esc(p.title)}" width="1280" height="800" loading="lazy" decoding="async"></figure>` : ""}${steps.length ? `<ol class="steps">${steps.map(([h, t]) => `<li><div><h4>${h}</h4>${paragraphs(t)}</div></li>`).join("")}</ol>` : ""}${bl}</article>`;
  });
  const sections = {
    projects: () => (c.projects.length ? `<section aria-labelledby="${sid("projects")}"><h2 id="${sid("projects")}">Selected work</h2>${studies.join("")}</section>` : ""),
    experience: () =>
      c.experience.length
        ? `<section aria-labelledby="${sid("experience")}"><h2 id="${sid("experience")}">Experience</h2><ul class="time">${c.experience
            .map((e) => `<li><p class="when">${esc(dateRange(e.start, e.end))}</p><div><h3>${esc(e.title || e.org)}</h3>${e.title && e.org ? `<p class="org">${esc(e.org)}${e.location ? `, ${esc(e.location)}` : ""}</p>` : e.location ? `<p class="org">${esc(e.location)}</p>` : ""}${e.highlights.length ? `<ul class="bullets">${e.highlights.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>` : ""}</div></li>`)
            .join("")}</ul></section>`
        : "",
    education: () =>
      c.education.length
        ? `<section aria-labelledby="${sid("education")}"><h2 id="${sid("education")}">Education</h2><ul class="time">${c.education
            .map((e) => `<li><p class="when">${esc(dateRange(e.start, e.end))}</p><div><h3>${esc(e.school)}</h3>${e.credential ? `<p class="org">${esc(e.credential)}</p>` : ""}</div></li>`)
            .join("")}</ul></section>`
        : "",
    skills: () => (c.skills.length ? `<section aria-labelledby="${sid("skills")}"><h2 id="${sid("skills")}">Skills</h2><p class="skills">${esc(c.skills.join(", "))}</p></section>` : ""),
  };
  const reach = contact.map((x) => `<li><span class="k">${esc(x.label)}</span>${contactHtml(x)}</li>`);
  const body = `<header class="hero"><div class="wrap">
<h1>${esc(c.profile.name)}</h1>
${c.profile.headline ? `<p class="headline">${esc(c.profile.headline)}</p>` : ""}
${
  c.profile.summary || now
    ? `<div class="cols">${c.profile.summary ? `<div class="summary" id="${sid("about")}">${paragraphs(c.profile.summary)}</div>` : "<div></div>"}${
        now ? `<div class="now"><p>Now: ${esc(now.title || now.org)}${now.title && now.org ? ` at ${esc(now.org)}` : ""}</p>${now.start || c.profile.location ? `<p class="when">${[now.start ? `Since ${esc(formatDate(now.start))}` : "", c.profile.location ? esc(c.profile.location) : ""].filter(Boolean).join(", ")}</p>` : ""}</div>` : ""
      }</div>`
    : ""
}
${!now && c.profile.location ? `<p class="when where">${esc(c.profile.location)}</p>` : ""}
${reach.length ? `<ul class="reach" aria-label="Contact">${reach.join("")}</ul>` : ""}
</div></header>
<main id="main" class="wrap">
${c.sectionOrder.map((s) => sections[s]()).join("\n")}
</main>
${lead || credit ? `<footer class="end"><div class="wrap">${lead ? `<p class="serif">${lead.kind === "email" ? "Write to me at " : "Find me at "}${contactHtml(lead)}</p>` : ""}${credit}</div></footer>` : ""}`;
  return { css: css(pageAccent({ name: c.profile.name, accent: c.accent }, CASEBOOK_ACCENT)), body, themeColor: "#ffffff" };
}
