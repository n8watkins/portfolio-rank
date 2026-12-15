// Night (design key "night"): a dark page with a fixed rail. On a wide screen
// the name, role, contact links and section links stay put on the left while
// the work scrolls on the right; on a phone it is one column. The name is set
// in wide Unbounded, text in Figtree, on deep violet with a soft accent of
// the person's own (drawn from their name). Dark only, by design.
import { contactHtml, contactItem, dateRange, esc, fontFace, hueOf, paragraphs, primaryContact, projectLinkList, screenshotOf, sid, starCount } from "./parts.mjs";
import { pageAccent } from "./color.mjs";
import { nightDisplay, nightSans } from "./fonts.mjs";

/** Night's accent: headings on the background and the background's colour as text on it. */
export const NIGHT_ACCENT = { light: { L: 0.82, C: 0.11, against: ["#16121d"] }, dark: null };

const css = (a) => `
${fontFace("Night Display", nightDisplay, { weight: "500 700" })}
${fontFace("Night Sans", nightSans, { weight: "400 700" })}
:root{--bg:#16121d;--panel:#1f1a28;--line:#322b3d;--ink:#f2eef8;--mute:#b0a8c0;--accent:${a.light};--focus:${a.light};color-scheme:dark}
body{background:var(--bg);color:var(--ink);font:400 1.0625rem/1.65 "Night Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:var(--ink);text-decoration-color:var(--accent);text-decoration-thickness:2px;text-underline-offset:.24em}
a:hover{color:var(--accent)}
.d{font-family:"Night Display",ui-sans-serif,system-ui,sans-serif}
.grid{max-width:78rem;margin:0 auto;padding:0 1.25rem}
.rail{padding:3.2rem 0 1rem}
h1{font:600 clamp(2.3rem,10vw,4.1rem)/1.02 "Night Display",ui-sans-serif,system-ui,sans-serif;letter-spacing:-.03em}
.headline{margin-top:1rem;font-size:clamp(1.15rem,3.4vw,1.35rem);line-height:1.45;color:var(--ink);max-width:26rem}
.where{margin-top:.8rem;color:var(--mute);display:flex;align-items:center;gap:.55rem}
.where::before{content:"";width:.6rem;height:.6rem;border-radius:50%;border:2px solid var(--accent)}
.toc{margin-top:1.4rem}
.toc ul{display:flex;flex-wrap:wrap;gap:.2rem 1.2rem}
.toc li a{display:inline-block;padding:.3rem 0;color:var(--mute);text-decoration:none;font-weight:600}
.toc li a:hover{color:var(--accent)}
.reach{display:flex;flex-wrap:wrap;gap:.55rem;margin-top:1.6rem}
.reach li{min-width:0;max-width:100%}
.pill{display:inline-block;max-width:100%;padding:.6rem 1.05rem;border-radius:999px;border:1px solid var(--line);background:var(--panel);text-decoration:none;font-weight:600;font-size:.95rem;line-height:1.25}
.pill:hover{border-color:var(--accent);color:var(--ink)}
.pill.main{background:var(--accent);border-color:var(--accent);color:#16121d}
.pill.main:hover{color:#16121d;filter:brightness(1.07)}
main{padding-bottom:3rem}
section{padding:2.4rem 0 .4rem}
h2{font:600 1.15rem/1.2 "Night Display",ui-sans-serif,system-ui,sans-serif;letter-spacing:-.01em;color:var(--accent);margin-bottom:1.4rem}
.about p{color:var(--mute);max-width:38rem}
.about p+p{margin-top:.8rem}
.proj{display:grid;gap:1rem;padding-bottom:2.6rem}
.proj figure{border-radius:14px;overflow:hidden;border:1px solid var(--line);background:var(--panel);aspect-ratio:16/10}
.proj figure img{width:100%;height:100%;object-fit:cover;object-position:top}
.mark{height:100%;display:grid;align-content:space-between;padding:1.2rem 1.3rem;background:radial-gradient(circle at 85% 15%,oklch(.42 .09 var(--ph)) 0 22%,transparent 22.5%),linear-gradient(oklch(.27 .05 var(--ph)),oklch(.27 .05 var(--ph)))}
.mark b{font:700 clamp(1.5rem,6vw,2.6rem)/1 "Night Display",ui-sans-serif,system-ui,sans-serif;letter-spacing:-.03em;color:oklch(.93 .05 var(--ph));max-width:11em}
.mark span{font-size:.85rem;font-weight:600;color:oklch(.85 .06 var(--ph))}
.proj h3{font:600 clamp(1.3rem,4vw,1.6rem)/1.2 "Night Display",ui-sans-serif,system-ui,sans-serif;letter-spacing:-.02em;display:flex;flex-wrap:wrap;gap:.2rem .7rem;align-items:baseline}
.stars{font:600 .9rem/1 "Night Sans",ui-sans-serif,system-ui,sans-serif;color:var(--mute)}
.role{color:var(--mute);font-size:.95rem}
.proj p{max-width:40rem}
.bullets{display:grid;gap:.25rem}
.bullets li{position:relative;padding-left:1.1rem;color:var(--mute)}
.bullets li::before{content:"";position:absolute;left:0;top:.65em;width:.4rem;height:.4rem;border-radius:50%;background:var(--accent)}
.tags{display:flex;flex-wrap:wrap;gap:.4rem}
.tags li{font-size:.85rem;font-weight:600;padding:.2rem .65rem;border-radius:999px;background:var(--panel);border:1px solid var(--line);color:var(--mute)}
.plinks{display:flex;flex-wrap:wrap;gap:.3rem 1.3rem;font-weight:600}
.rows>li{display:grid;gap:.15rem 1.6rem;padding:1.1rem 0;border-top:1px solid var(--line)}
.rows h3{font-size:1.08rem;font-weight:700}
.org,.when{color:var(--mute);font-size:.95rem;font-variant-numeric:tabular-nums}
.rows .bullets{margin-top:.45rem;font-size:.98rem}
.skills{display:flex;flex-wrap:wrap;gap:.5rem}
.skills li{padding:.35rem .8rem;border-radius:8px;border:1px solid var(--line);font-weight:500;font-size:.95rem}
.foot{border-top:1px solid var(--line);margin-top:1rem;padding:2rem 0 3rem;color:var(--mute);display:flex;flex-wrap:wrap;justify-content:space-between;gap:.5rem 2rem}
.credit{font-size:.9rem}
@media (min-width:62rem){
 .grid{display:grid;grid-template-columns:minmax(0,25rem) minmax(0,1fr);gap:5rem;padding:0 3rem}
 .rail{position:sticky;top:0;align-self:start;min-height:100vh;display:flex;flex-direction:column;padding:5.5rem 0 3rem}
 .toc{margin-top:2.6rem}
 .toc ul{display:grid;gap:0}
 .reach{margin-top:auto;padding-top:2rem}
 main{padding-top:4.6rem}
 .rows>li{grid-template-columns:10rem minmax(0,1fr)}
}
`;

function figure(p) {
  const img = screenshotOf(p);
  if (img) return `<figure><img src="${esc(img)}" alt="Screenshot of ${esc(p.title)}" width="1280" height="800" loading="lazy" decoding="async"></figure>`;
  return `<figure aria-hidden="true"><div class="mark" style="--ph:${hueOf(p.title)}"><span>${esc(p.tags.slice(0, 3).join(" / "))}</span><b>${esc(p.title)}</b></div></figure>`;
}

export function draw(c, { credit = "" } = {}) {
  const contact = c.contact.map(contactItem);
  const lead = primaryContact(contact);
  const pills = [
    lead ? `<li>${contactHtml(lead, { text: lead.kind === "email" ? "Email me" : lead.label, cls: "pill main", label: lead.kind === "email" ? `Email ${lead.text}` : undefined })}</li>` : "",
    ...contact.filter((x) => x !== lead).map((x) => `<li>${contactHtml(x, { text: x.href && x.kind !== "phone" ? x.label : x.text, cls: "pill", label: x.href && x.kind !== "phone" ? `${x.label}: ${x.text}` : undefined })}</li>`),
  ].filter(Boolean);
  const present = [
    c.profile.summary ? ["about", "About"] : null,
    ...c.sectionOrder.filter((s) => c[s].length).map((s) => [s, { projects: "Work", experience: "Experience", education: "Education", skills: "Skills" }[s]]),
  ].filter(Boolean);
  const sections = {
    projects: () =>
      c.projects.length
        ? `<section aria-labelledby="${sid("projects")}"><h2 id="${sid("projects")}">Work</h2>${c.projects
            .map((p) => {
              const links = projectLinkList(p, { live: "Live site", code: "Source" });
              return `<article class="proj">${figure(p)}<h3>${esc(p.title)}${starCount(p)}</h3>${p.role ? `<p class="role">${esc(p.role)}</p>` : ""}${p.summary ? `<p>${esc(p.summary)}</p>` : ""}${p.highlights.length ? `<ul class="bullets">${p.highlights.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>` : ""}${p.tags.length ? `<ul class="tags" aria-label="Built with">${p.tags.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}${links.length ? `<p class="plinks">${links.join("")}</p>` : ""}</article>`;
            })
            .join("")}</section>`
        : "",
    experience: () =>
      c.experience.length
        ? `<section aria-labelledby="${sid("experience")}"><h2 id="${sid("experience")}">Experience</h2><ul class="rows">${c.experience
            .map((e) => `<li><p class="when">${esc(dateRange(e.start, e.end))}</p><div><h3>${esc(e.title || e.org)}</h3>${e.title && e.org ? `<p class="org">${esc(e.org)}${e.location ? `, ${esc(e.location)}` : ""}</p>` : e.location ? `<p class="org">${esc(e.location)}</p>` : ""}${e.highlights.length ? `<ul class="bullets">${e.highlights.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>` : ""}</div></li>`)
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
  const body = `<div class="grid">
<header class="rail">
<h1>${esc(c.profile.name)}</h1>
${c.profile.headline ? `<p class="headline">${esc(c.profile.headline)}</p>` : ""}
${c.profile.location ? `<p class="where">${esc(c.profile.location)}</p>` : ""}
${present.length > 1 ? `<nav class="toc" aria-label="Sections"><ul>${present.map(([k, t]) => `<li><a href="#${sid(k)}">${t}</a></li>`).join("")}</ul></nav>` : ""}
${pills.length ? `<ul class="reach" aria-label="Contact">${pills.join("")}</ul>` : ""}
</header>
<main id="main">
${c.profile.summary ? `<section aria-labelledby="${sid("about")}"><h2 id="${sid("about")}">About</h2><div class="about">${paragraphs(c.profile.summary)}</div></section>` : ""}
${c.sectionOrder.map((s) => sections[s]()).join("\n")}
<footer class="foot"><p>${esc(c.profile.name)}${c.profile.location ? `, ${esc(c.profile.location)}` : ""}</p>${credit}</footer>
</main>
</div>`;
  return { css: css(pageAccent({ name: c.profile.name, accent: c.accent }, NIGHT_ACCENT)), body, colorScheme: "dark", themeColor: "#16121d" };
}
