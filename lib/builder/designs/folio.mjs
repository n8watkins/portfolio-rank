// Folio (design key "resume"): the text-first page, set like a well-made
// book. One reading column in Newsreader; on a wide screen the dates and the
// project pictures hang in the left margin like marginal notes, so the eye
// runs down the work and the time beside it. Bottle-green ink on white, and
// the same at night.
import { contactHtml, contactItem, dateRange, esc, fontFace, paragraphs, primaryContact, projectLinkList, screenshotOf, sid, starCount } from "./parts.mjs";
import { pageAccent } from "./color.mjs";
import { folioItalic, folioRoman } from "./fonts.mjs";

/** Folio's own bottle green, and the backgrounds a chosen accent must read against as link text. */
export const FOLIO_ACCENT = { start: { light: "#1b5b46", dark: "#8fd0b1" }, light: { against: ["#fdfdfb"] }, dark: { against: ["#111613"] } };

const css = (a) => `
${fontFace("Folio", folioRoman, { weight: "400 600" })}
${fontFace("Folio", folioItalic, { style: "italic" })}
:root{--bg:#fdfdfb;--ink:#18201c;--mute:#56605a;--rule:#dde2dd;--accent:${a.light};--focus:${a.light}}
@media (prefers-color-scheme:dark){:root{--bg:#111613;--ink:#e6ebe7;--mute:#a1aca5;--rule:#28302b;--accent:${a.dark};--focus:${a.dark}}}
body{background:var(--bg);color:var(--ink);font:400 1.125rem/1.62 Folio,"Iowan Old Style","Palatino Linotype",Palatino,Georgia,serif;font-variant-numeric:oldstyle-nums proportional-nums;font-kerning:normal}
a{color:var(--accent);text-decoration-thickness:1px;text-underline-offset:.2em}
a:hover{text-decoration-thickness:2px}
.page{max-width:47rem;margin:0 auto;padding:3.5rem 1.4rem 3rem}
.top{padding-bottom:2.2rem}
h1{font-size:clamp(2.6rem,9vw,4.4rem);font-weight:500;line-height:1;letter-spacing:-.025em}
.headline{margin-top:.9rem;font-style:italic;font-size:clamp(1.2rem,3.4vw,1.45rem);line-height:1.35;color:var(--mute);max-width:34rem}
.reach{margin-top:1.4rem;display:flex;flex-wrap:wrap;gap:.3rem 1.5rem;font-size:1rem}
.reach li{min-width:0}
.where{color:var(--mute)}
section{border-top:1px solid var(--rule);padding:2rem 0 .6rem}
h2{font-size:1.45rem;font-weight:600;letter-spacing:-.01em;margin-bottom:1.2rem}
.about p{max-width:36rem}
.about p+p{margin-top:.8rem}
.entry{display:grid;grid-template-columns:minmax(0,1fr);gap:.35rem;margin-bottom:1.8rem}
.margin{color:var(--mute);font-size:.95rem;font-style:italic}
.margin img{width:100%;max-width:22rem;border-radius:4px;border:1px solid var(--rule);margin-bottom:.4rem;font-style:normal}
h3{font-size:1.2rem;font-weight:600;line-height:1.3}
h3 .org{font-weight:400}
.stars{font-size:.95rem;font-weight:400;color:var(--mute);margin-left:.5rem;white-space:nowrap}
.entry p+p,.entry p+ul,.entry ul+p{margin-top:.4rem}
.bullets li{position:relative;padding-left:1.15rem}
.bullets li+li{margin-top:.2rem}
.bullets li::before{content:"–";position:absolute;left:0;color:var(--mute)}
.built{font-style:italic;color:var(--mute);font-size:1rem}
.links{display:flex;flex-wrap:wrap;gap:.2rem 1.2rem;font-size:1rem}
.skills{max-width:38rem}
.end{border-top:1px solid var(--ink);margin-top:1.6rem;padding-top:1.6rem;display:grid;gap:.4rem}
.end .say{font-size:clamp(1.4rem,5vw,2rem);line-height:1.2;letter-spacing:-.01em}
.end .say a{text-decoration-thickness:1px}
.credit{margin-top:1.6rem;color:var(--mute);font-size:.95rem}
.top+main+.credit{margin-top:2rem}
@media (min-width:60rem){
 .page{max-width:62rem;padding-top:6rem}
 .top,section{display:grid;grid-template-columns:13rem minmax(0,1fr)}
 .top>*,section>*{grid-column:2}
 .entry{grid-column:1/-1;grid-template-columns:13rem minmax(0,40rem);gap:0}
 .margin{padding-right:2rem;padding-top:.2rem}
 .entry>.text{grid-column:2}
 .end{margin-left:13rem}
}
@media print{:root{--bg:#fff;--ink:#000;--accent:#000}.skip{display:none}.page{padding:0}}
`;

function entry(margin, inner) {
  return `<article class="entry">${margin ? `<div class="margin">${margin}</div>` : `<div class="margin" aria-hidden="true"></div>`}<div class="text">${inner}</div></article>`;
}

function section(key, title, inner) {
  return `<section aria-labelledby="${sid(key)}"><h2 id="${sid(key)}">${esc(title)}</h2>${inner}</section>`;
}

export function draw(c, { credit = "" } = {}) {
  const contact = c.contact.map(contactItem);
  const reach = [c.profile.location ? `<li class="where">${esc(c.profile.location)}</li>` : "", ...contact.map((x) => `<li>${contactHtml(x, { text: x.kind === "email" || x.kind === "phone" || x.kind === "address" ? x.text : x.label === "Link" ? x.text : x.label })}</li>`)].filter(Boolean);
  const sections = {
    projects: () =>
      c.projects.length
        ? section(
            "projects",
            "Projects",
            c.projects
              .map((p) => {
                const img = screenshotOf(p);
                const margin = [img ? `<img src="${esc(img)}" alt="Screenshot of ${esc(p.title)}" width="640" height="400" loading="lazy" decoding="async">` : "", p.role ? `<span>${esc(p.role)}</span>` : ""].join("");
                const links = projectLinkList(p, { live: "Visit the site", code: "Read the code" });
                return entry(
                  margin,
                  `<h3>${esc(p.title)}${starCount(p)}</h3>${p.summary ? `<p>${esc(p.summary)}</p>` : ""}${p.highlights.length ? `<ul class="bullets">${p.highlights.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>` : ""}${p.tags.length ? `<p class="built">Built with ${esc(p.tags.join(", "))}</p>` : ""}${links.length ? `<p class="links">${links.join("")}</p>` : ""}`,
                );
              })
              .join(""),
          )
        : "",
    experience: () =>
      c.experience.length
        ? section(
            "experience",
            "Experience",
            c.experience
              .map((e) =>
                entry(
                  esc(dateRange(e.start, e.end)),
                  `<h3>${esc(e.title || e.org)}${e.title && e.org ? `<span class="org">, ${esc(e.org)}</span>` : ""}</h3>${e.location ? `<p class="where">${esc(e.location)}</p>` : ""}${e.highlights.length ? `<ul class="bullets">${e.highlights.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>` : ""}`,
                ),
              )
              .join(""),
          )
        : "",
    education: () =>
      c.education.length
        ? section(
            "education",
            "Education",
            c.education.map((e) => entry(esc(dateRange(e.start, e.end)), `<h3>${esc(e.school)}</h3>${e.credential ? `<p>${esc(e.credential)}</p>` : ""}`)).join(""),
          )
        : "",
    skills: () => (c.skills.length ? section("skills", "Skills", `<p class="skills">${esc(c.skills.join(", "))}</p>`) : ""),
  };
  const lead = primaryContact(contact);
  const end = lead
    ? `<footer class="end"><p class="say">${lead.kind === "email" ? `Write to ${contactHtml(lead)}` : `Find me at ${contactHtml(lead)}`}</p>${c.profile.location ? `<p class="where">${esc(c.profile.name)}, ${esc(c.profile.location)}</p>` : ""}${credit}</footer>`
    : credit
      ? `<footer>${credit}</footer>`
      : "";
  const body = `<div class="page">
<header class="top">
<h1>${esc(c.profile.name)}</h1>
${c.profile.headline ? `<p class="headline">${esc(c.profile.headline)}</p>` : ""}
${reach.length ? `<ul class="reach" aria-label="Contact">${reach.join("")}</ul>` : ""}
</header>
<main id="main">
${c.profile.summary ? section("about", "About", `<div class="about">${paragraphs(c.profile.summary)}</div>`) : ""}
${c.sectionOrder.map((s) => sections[s]()).join("\n")}
</main>
${end}
</div>`;
  return { css: css(pageAccent({ name: c.profile.name, accent: c.accent }, FOLIO_ACCENT)), body, themeColor: "#fdfdfb" };
}
