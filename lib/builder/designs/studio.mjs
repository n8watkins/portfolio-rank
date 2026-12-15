// Studio (design key "gallery"): the work first. A very large name in Funnel
// Display, one accent colour of the person's own (drawn from their name, so
// two pages rarely match), and projects as big pictures: the screenshot in a
// browser frame when the draft has one, otherwise a poster set from the
// project's own name and stack, never a blank box. Light, with a night mode.
import { contactHtml, contactItem, dateRange, esc, fontFace, hueOf, paragraphs, primaryContact, projectLinkList, screenshotOf, sid, starCount } from "./parts.mjs";
import { pageAccent } from "./color.mjs";
import { studioDisplay, studioSans } from "./fonts.mjs";

/** Studio's accent: white button text on it in light mode, the night background in dark mode. */
export const STUDIO_ACCENT = { light: { L: 0.47, C: 0.15, against: ["#ffffff"] }, dark: { L: 0.8, C: 0.12, against: ["#121417"] } };

const css = (a) => `
${fontFace("Studio Display", studioDisplay, { weight: "600 800" })}
${fontFace("Studio Sans", studioSans, { weight: "400 700" })}
:root{--bg:#ecedef;--paper:#fff;--ink:#0f1216;--mute:#545b66;--line:#d3d6db;--accent:${a.light};--night-accent:${a.dark};--on-accent:#fff;--focus:${a.light}}
@media (prefers-color-scheme:dark){:root{--bg:#121417;--paper:#1b1e23;--ink:#eef0f3;--mute:#a4abb6;--line:#2c3138;--accent:${a.dark};--on-accent:#0f1216;--focus:${a.dark}}}
body{background:var(--bg);color:var(--ink);font:400 1rem/1.6 "Studio Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:inherit;text-decoration-color:var(--accent);text-decoration-thickness:2px;text-underline-offset:.22em}
.wrap{max-width:76rem;margin:0 auto;padding:0 1.15rem}
.bar{display:flex;justify-content:space-between;align-items:center;gap:1rem;padding:1.1rem 0;font-weight:600}
.bar nav ul{display:flex;gap:1.1rem;flex-wrap:wrap}
.bar a{text-decoration:none;padding:.35rem 0}
.bar a:hover{text-decoration:underline;text-decoration-color:var(--accent)}
.hero{padding:2.6rem 0 3rem}
.where{display:inline-flex;align-items:center;gap:.5rem;color:var(--mute);font-weight:500}
.where::before{content:"";width:.55rem;height:.55rem;border-radius:50%;background:var(--accent)}
h1{font:800 clamp(3rem,13.5vw,9rem)/.92 "Studio Display",ui-sans-serif,system-ui,sans-serif;letter-spacing:-.045em;margin-top:.9rem;animation:rise .7s cubic-bezier(.2,.7,.2,1) both}
.headline{font:600 clamp(1.4rem,4.6vw,2.6rem)/1.12 "Studio Display",ui-sans-serif,system-ui,sans-serif;letter-spacing:-.02em;color:var(--mute);margin-top:.7rem;max-width:22em;animation:rise .7s .08s cubic-bezier(.2,.7,.2,1) both}
@keyframes rise{from{opacity:0;transform:translateY(.35em)}to{opacity:1;transform:none}}
.lede{display:grid;gap:1.6rem;margin-top:2.2rem}
.summary{max-width:36rem;font-size:1.08rem}
.summary p+p{margin-top:.8rem}
.actions{display:flex;flex-wrap:wrap;gap:.6rem;align-content:start}
.actions li{min-width:0;max-width:100%}
.btn{display:inline-block;max-width:100%;padding:.75rem 1.15rem;border-radius:999px;border:1.5px solid var(--ink);font-weight:600;text-decoration:none;line-height:1.2}
.btn:hover{background:var(--paper)}
.btn.main{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
.btn.main:hover{filter:brightness(1.08);background:var(--accent)}
section{padding:2.4rem 0}
h2{font:700 clamp(1.6rem,4vw,2.3rem)/1.1 "Studio Display",ui-sans-serif,system-ui,sans-serif;letter-spacing:-.025em;margin-bottom:1.4rem}
.work{display:grid;grid-template-columns:minmax(0,1fr);gap:2.6rem 1.6rem}
.piece{min-width:0;display:grid;gap:.9rem;align-content:start}
.shot{border-radius:16px;overflow:hidden;background:var(--paper);border:1px solid var(--line);aspect-ratio:16/10}
.shot .chrome{height:1.6rem;display:flex;gap:.35rem;align-items:center;padding:0 .7rem;border-bottom:1px solid var(--line)}
.shot .chrome i{width:.5rem;height:.5rem;border-radius:50%;background:var(--line)}
.shot img{width:100%;height:calc(100% - 1.6rem);object-fit:cover;object-position:top}
.poster{position:relative;height:100%;padding:1.2rem 1.3rem;display:flex;flex-direction:column;justify-content:space-between;background:oklch(.93 .045 var(--ph));color:oklch(.32 .09 var(--ph))}
.poster b{font:800 clamp(1.7rem,6vw,3.2rem)/.95 "Studio Display",ui-sans-serif,system-ui,sans-serif;letter-spacing:-.04em;max-width:12em}
.poster span{font-size:.85rem;font-weight:600;opacity:.85}
@media (prefers-color-scheme:dark){.poster{background:oklch(.3 .06 var(--ph));color:oklch(.92 .05 var(--ph))}}
.piece h3{font:700 1.45rem/1.2 "Studio Display",ui-sans-serif,system-ui,sans-serif;letter-spacing:-.015em;display:flex;flex-wrap:wrap;align-items:baseline;gap:.2rem .7rem}
.stars{font:600 .9rem/1 "Studio Sans",ui-sans-serif,system-ui,sans-serif;color:var(--mute)}
.role{color:var(--mute);font-weight:500;font-size:.95rem}
.piece p{max-width:38rem}
.bullets li{position:relative;padding-left:1.1rem;font-size:.97rem}
.bullets li+li{margin-top:.2rem}
.bullets li::before{content:"";position:absolute;left:0;top:.68em;width:.4rem;height:2px;background:var(--accent)}
.stack{color:var(--mute);font-size:.92rem}
.plinks{display:flex;flex-wrap:wrap;gap:.5rem}
.plinks .btn{padding:.5rem .95rem;font-size:.95rem}
.rows>li{display:grid;grid-template-columns:minmax(0,1fr);gap:.2rem 2rem;padding:1.1rem 0;border-top:1px solid var(--line)}
.rows>li:last-child{border-bottom:1px solid var(--line)}
.rows h3{font-size:1.1rem;font-weight:700}
.rows .org{color:var(--mute);font-weight:500}
.when{color:var(--mute);font-variant-numeric:tabular-nums;font-size:.95rem}
.rows .bullets{margin-top:.4rem}
.skills{display:flex;flex-wrap:wrap;gap:.5rem}
.skills li{padding:.4rem .85rem;border-radius:999px;background:var(--paper);border:1px solid var(--line);font-weight:500;font-size:.95rem}
.foot{background:var(--ink);color:var(--bg);margin-top:2rem;padding:3.2rem 0 3.6rem}
.foot h2{color:var(--bg)}
.foot .big{font:700 clamp(1.5rem,6vw,3.4rem)/1.1 "Studio Display",ui-sans-serif,system-ui,sans-serif;letter-spacing:-.03em}
.foot a{text-decoration-color:var(--night-accent)}
.foot ul{display:flex;flex-wrap:wrap;gap:.4rem 1.4rem;margin-top:1.2rem;font-weight:600}
.foot li{min-width:0}
.foot{--focus:var(--night-accent)}
.foot h2+.credit{margin-top:0}
.credit{margin-top:2.4rem;font-size:.85rem;opacity:.8}
.credit a{text-decoration-thickness:1px}
@media (prefers-color-scheme:dark){.foot{background:var(--paper);color:var(--ink)}.foot h2{color:var(--ink)}}
@media (min-width:46rem){
 .wrap{padding:0 2rem}
 .hero{padding:4.5rem 0 4rem}
 .lede{grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);align-items:start}
 .actions{justify-content:flex-end}
 .lede.solo{grid-template-columns:minmax(0,1fr)}
 .solo .actions{justify-content:flex-start}
 .work{grid-template-columns:repeat(2,minmax(0,1fr))}
 .work .wide{grid-column:1/-1}
 .work .wide .shot{aspect-ratio:21/10}
 .work .wide .shot[aria-hidden]{aspect-ratio:3/1}
 .rows>li{grid-template-columns:12rem minmax(0,1fr)}
}
`;

function shot(p) {
  const img = screenshotOf(p);
  if (img) return `<div class="shot"><div class="chrome" aria-hidden="true"><i></i><i></i><i></i></div><img src="${esc(img)}" alt="Screenshot of ${esc(p.title)}" width="1280" height="800" loading="lazy" decoding="async"></div>`;
  return `<div class="shot" aria-hidden="true"><div class="poster" style="--ph:${hueOf(p.title)}"><b>${esc(p.title)}</b>${p.tags.length ? `<span>${esc(p.tags.slice(0, 4).join(" / "))}</span>` : ""}</div></div>`;
}

export function draw(c, { credit = "" } = {}) {
  const contact = c.contact.map(contactItem);
  const lead = primaryContact(contact);
  const others = contact.filter((x) => x !== lead);
  const navItems = [
    c.projects.length ? `<li><a href="#${sid("projects")}">Work</a></li>` : "",
    c.experience.length ? `<li><a href="#${sid("experience")}">Experience</a></li>` : "",
    contact.length ? `<li><a href="#contact">Contact</a></li>` : "",
  ].filter(Boolean);
  const wide = c.projects.length % 2 === 1; // an odd count: the first runs full width so the rest pair up
  const sections = {
    projects: () =>
      c.projects.length
        ? `<section aria-labelledby="${sid("projects")}"><h2 id="${sid("projects")}">Selected work</h2><div class="work">${c.projects
            .map((p, i) => {
              const links = projectLinkList(p, { live: "Visit site", code: "Source code", cls: "btn" });
              return `<article class="piece${wide && i === 0 ? " wide" : ""}">${shot(p)}<h3>${esc(p.title)}${starCount(p)}</h3>${p.role ? `<p class="role">${esc(p.role)}</p>` : ""}${p.summary ? `<p>${esc(p.summary)}</p>` : ""}${p.highlights.length ? `<ul class="bullets">${p.highlights.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>` : ""}${p.tags.length ? `<p class="stack">${esc(p.tags.join(", "))}</p>` : ""}${links.length ? `<p class="plinks">${links.join("")}</p>` : ""}</article>`;
            })
            .join("")}</div></section>`
        : "",
    experience: () =>
      c.experience.length
        ? `<section aria-labelledby="${sid("experience")}"><h2 id="${sid("experience")}">Experience</h2><ul class="rows">${c.experience
            .map((e) => `<li><p class="when">${esc(dateRange(e.start, e.end))}</p><div><h3>${esc(e.title || e.org)}${e.title && e.org ? ` <span class="org">at ${esc(e.org)}</span>` : ""}</h3>${e.location ? `<p class="when">${esc(e.location)}</p>` : ""}${e.highlights.length ? `<ul class="bullets">${e.highlights.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>` : ""}</div></li>`)
            .join("")}</ul></section>`
        : "",
    education: () =>
      c.education.length
        ? `<section aria-labelledby="${sid("education")}"><h2 id="${sid("education")}">Education</h2><ul class="rows">${c.education
            .map((e) => `<li><p class="when">${esc(dateRange(e.start, e.end))}</p><div><h3>${esc(e.school)}</h3>${e.credential ? `<p class="org">${esc(e.credential)}</p>` : ""}</div></li>`)
            .join("")}</ul></section>`
        : "",
    skills: () => (c.skills.length ? `<section aria-labelledby="${sid("skills")}"><h2 id="${sid("skills")}">Skills</h2><ul class="skills">${c.skills.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></section>` : ""),
  };
  const actions = [
    lead ? `<li>${contactHtml(lead, { text: lead.kind === "email" ? "Email me" : `${lead.label}`, cls: "btn main", label: lead.kind === "email" ? `Email ${lead.text}` : undefined })}</li>` : "",
    ...others.filter((x) => x.href && x.kind !== "phone").map((x) => `<li>${contactHtml(x, { text: x.label, cls: "btn" })}</li>`),
  ].filter(Boolean);
  const body = `<div class="wrap">
<header>
${navItems.length ? `<div class="bar"><span aria-hidden="true">${esc(c.profile.name)}</span><nav aria-label="Sections"><ul>${navItems.join("")}</ul></nav></div>` : ""}
<div class="hero">
${c.profile.location ? `<p class="where">${esc(c.profile.location)}</p>` : ""}
<h1>${esc(c.profile.name)}</h1>
${c.profile.headline ? `<p class="headline">${esc(c.profile.headline)}</p>` : ""}
${c.profile.summary || actions.length ? `<div class="lede${c.profile.summary ? "" : " solo"}">${c.profile.summary ? `<div class="summary" id="${sid("about")}">${paragraphs(c.profile.summary)}</div>` : ""}${actions.length ? `<ul class="actions" aria-label="Contact">${actions.join("")}</ul>` : ""}</div>` : ""}
</div>
</header>
<main id="main">
${c.sectionOrder.map((s) => sections[s]()).join("\n")}
</main>
</div>
${
  contact.length || credit
    ? `<footer class="foot"${contact.length ? ' id="contact"' : ""}><div class="wrap">${contact.length ? `<h2>Contact</h2>` : ""}${lead ? `<p class="big">${contactHtml(lead)}</p>` : ""}${others.length ? `<ul>${others.map((x) => `<li>${contactHtml(x, { text: x.href && x.kind !== "phone" ? x.label : x.text, label: x.href && x.kind !== "phone" ? `${x.label}: ${x.text}` : undefined })}</li>`).join("")}</ul>` : ""}${credit}</div></footer>`
    : ""
}`;
  return { css: css(pageAccent({ name: c.profile.name, accent: c.accent }, STUDIO_ACCENT)), body, themeColor: "#ecedef" };
}
