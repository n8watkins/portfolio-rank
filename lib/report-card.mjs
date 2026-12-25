// The report download (app/report/print): a portfolio's profile as a report
// card to keep, the same data the profile shows (lib/profile-next/load.ts
// loadNextProfile), drawn as one self-contained page. On screen it looks like
// the site (its dark colours, its report card: panels, pills, status marks,
// score rings); printed, it turns into a clean paper layout (white, no
// buttons, pictures sized for A4 and Letter, sections kept whole where they
// fit). "Save as PDF" is the browser's own print, so the PDF is made on the
// visitor's device: nothing here renders a PDF on the Worker.
//
// What it shows, in order: the name, role and address; the phone and desktop
// pictures; the tier and place (with tiers shown, RANKING_V2), the code score
// and its band, and people's votes; "Ways to improve", each fix with why it
// matters and the instruction to paste into an AI coding tool; then every
// section of the profile's report (lib/profile-next/report.mjs
// SECTION_BUILDERS) with what was measured; and the day it was measured.
// Never an AI letter or AI notes: the report is the code checks and people's
// votes only (owner, 2026-11-23 and 2026-12-13).
//
// A section the profile adds later shows here with its name, its verdict and
// its ways even before it has a body of its own below (SECTION_BODY).
//
// Pure: no request, no database. The route reads; this draws.

import { noWaysWords } from "./profile-next/report.mjs";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
/** An address a link or picture may use: https, http, or one on this site ("/..."); anything else is dropped. */
const safeUrl = (v) => (typeof v === "string" && (/^https?:\/\//i.test(v) || /^\/(?!\/)/.test(v)) ? v : null);
/** A colour the page may paint with: only "#rrggbb". */
const safeHex = (v) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : null);
const n = (v) => Number(v).toLocaleString("en-US");

// Icons (lucide, ISC licence), drawn inline so the page needs nothing else.
const ICON = {
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  warn: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  out: '<path d="M21 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6"/><path d="m21 3-9 9"/><path d="M15 3h6v6"/>',
  print: '<path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6"/><rect x="6" y="14" width="12" height="8" rx="1"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>',
  phone: '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
  calendar: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  wand: '<path d="m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72"/><path d="m14 7 3 3"/><path d="M5 6v4"/><path d="M19 14v4"/><path d="M10 2v2"/><path d="M7 8H3"/><path d="M21 16h-4"/><path d="M11 3H9"/>',
};
const icon = (name, cls = "ic") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;

const ST_WORD = { yes: "Passes", no: "Fails", warn: "Needs a look", info: "For information" };
const ST_ICON = { yes: "check", no: "x", warn: "warn", info: "info" };
/** A pass, fail, look or note mark, as the profile draws it. */
const status = (st) => {
  const k = ST_ICON[st] ? st : "info";
  return `<span class="st st-${k}" role="img" aria-label="${ST_WORD[k]}">${icon(ST_ICON[k])}</span>`;
};
/** A section's verdict: "2 to fix" or "All good". */
const pill = (fixes) => (fixes ? `<span class="pill pill-bad">${esc(fixes)} to fix</span>` : '<span class="pill pill-ok">All good</span>');

/** A tier's badge, in the board's colours (components/ui/badges.tsx EloTierBadge). */
function badge(tier, size = "lg") {
  const family = tier === "SSS" ? "SSS" : tier[0];
  const mod = tier !== "SSS" && tier.length === 2 ? tier[1] : "";
  const look = tier === "SSS" ? "sss" : family === "S" ? "s" : family === "A" ? "a" : family === "B" ? "b" : "c";
  return `<span class="badge badge-${size} badge-${look}${tier === "S+" ? " badge-ring" : ""}" role="img" aria-label="Tier ${esc(tier.replace(/-$/, " minus").replace(/\+$/, " plus"))}">${esc(family)}${mod ? `<small>${mod === "+" ? "+" : "−"}</small>` : ""}</span>`;
}

// ---------------------------------------------------------------- the sections' bodies

function firstFiveBody(data) {
  const views = Array.isArray(data.views) ? data.views : [];
  const card = (v) => `
      <div class="dev" data-device="${esc(v.id)}">
        <h3 class="dev-h">${icon(v.id === "desktop" ? "monitor" : "phone")}${esc(v.name)}</h3>
        <ul class="chips">${(v.chips ?? []).map((c) => `<li>${esc(c.text)}</li>`).join("")}</ul>
        ${
          (v.pictures ?? []).some((p) => safeUrl(p.src))
            ? `<div class="frames">${v.pictures
                .map((p) => `<figure><figcaption>${esc(p.label)}</figcaption>${safeUrl(p.src) ? `<img src="${esc(p.src)}" alt="${esc(p.alt)}">` : `<div class="blank" role="img" aria-label="${esc(p.alt)}"></div>`}</figure>`)
                .join("")}</div>`
            : ""
        }
        <p class="quote${v.says ? "" : " quote-none"}">${v.says ? `“${esc(v.says)}”` : "Nothing readable yet"}</p>
        <ul class="checks">${(v.checks ?? []).map((c) => `<li data-check="${esc(c.id)}">${status(c.st)}<span>${esc(c.label)}</span><b>${esc(c.value)}</b></li>`).join("")}</ul>
        ${v.note ? `<p class="note">${esc(v.note)}</p>` : ""}
      </div>`;
  return `<div class="two">${views.map(card).join("")}</div>${(data.notes ?? []).map((t) => `<p class="note">${esc(t)}</p>`).join("")}`;
}

function basicsBody(data) {
  const tiles = (data.tiles ?? []).length
    ? `<ul class="tiles">${data.tiles.map((t) => `<li class="tile${t.st === "no" ? " bad" : ""}" data-tile="${esc(t.id)}">${status(t.st)}<span>${esc(t.label)}</span></li>`).join("")}</ul>`
    : "";
  const sh = data.share;
  const image = sh && safeUrl(sh.image);
  const share = sh
    ? `<div class="sharecard${sh.st === "no" ? " bad" : ""}${image ? "" : " sharecard-bare"}" data-tile="share">${image ? `<img src="${esc(image)}" alt="The site's own share image." referrerpolicy="no-referrer">` : ""}<div><b>${status(sh.st)}Share image</b><p>${esc(sh.text)}</p></div></div>`
    : "";
  const details = (data.details ?? [])
    .map(
      (d) => `
      <div class="detail${d.st === "no" ? " bad" : ""}" data-detail="${esc(d.id)}">
        <b>${esc(d.title)}</b>
        ${(d.rows ?? []).length ? `<dl>${d.rows.map((r) => `<div><dt>${esc(r.k)}</dt><dd>${esc(r.v)}</dd></div>`).join("")}</dl>` : ""}
        ${d.text ? `<p>${esc(d.text)}</p>` : ""}
      </div>`
    )
    .join("");
  // Failures first: a share image that is missing leads.
  return (sh?.st === "no" ? share + tiles : tiles + share) + details;
}

function projectsBody(data) {
  const { links, none, builtWith } = data;
  let out = "";
  if (none) {
    out += `<div class="noproj bad">${status("no")}<div><b>${esc(none.title)}</b><p>${esc(none.text)}</p></div></div>${(none.notes ?? []).map((t) => `<p class="note">${esc(t)}</p>`).join("")}`;
  }
  if (links) {
    const bar = links.tested + links.blocked > 0
      ? `<span class="bar" aria-hidden="true">${"<i class=\"b-bad\"></i>".repeat(links.bad)}${"<i></i>".repeat(links.blocked)}${"<i class=\"b-ok\"></i>".repeat(links.ok)}</span>`
      : "";
    out += `<div class="meter"><p><b>${esc(links.headline)}</b>${links.bar ? ` <span>${esc(links.bar)}</span>` : ""}</p>${bar}</div>`;
    if (links.items) {
      out += `<ul class="projs">${links.items
        .map((l) => {
          const href = safeUrl(l.url);
          const inner = `<b>${esc(l.name)}</b>${l.name !== l.address ? `<small>${esc(l.address)}</small>` : ""}<span class="proj-st">${status(l.st)}${esc(l.word)}</span>`;
          return `<li class="proj${l.st === "no" ? " bad" : ""}">${href ? `<a href="${esc(href)}" rel="noopener noreferrer nofollow ugc">${inner}</a>` : inner}</li>`;
        })
        .join("")}</ul>`;
    }
    out += (links.notes ?? []).map((t) => `<p class="note">${esc(t)}</p>`).join("");
  }
  if (builtWith) out += `<p class="built"><span>Built with</span> <b>${esc(builtWith)}</b></p>`;
  return out;
}

const RING = { yes: "var(--up)", warn: "var(--warn)", no: "var(--down)" };
function ring(sc) {
  const size = 76;
  const r = size / 2 - 5;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(100, Number(sc.value) || 0));
  return `<div class="ring"><span class="gauge"><svg viewBox="0 0 ${size} ${size}" role="img" aria-label="${esc(sc.label)} ${v} of 100"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--edge)" stroke-width="6"/><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${RING[sc.st] ?? RING.warn}" stroke-width="6" stroke-linecap="round" stroke-dasharray="${((c * v) / 100).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg><span class="gauge-n" aria-hidden="true">${v}</span></span><span class="ring-l">${esc(sc.label)}</span></div>`;
}
function findings(title, items) {
  if (!items?.length) return "";
  return `<div class="finds"><h4>${esc(title)}</h4><ul>${items
    .map((f) => `<li data-finding="${esc(f.id)}">${status("warn")}<div><b>${esc(f.title)}${f.savings ? ` <span>${esc(f.savings)}</span>` : ""}</b>${f.tip ? `<p>${esc(f.tip)}</p>` : ""}</div></li>`)
    .join("")}</ul></div>`;
}
function speedBody(data) {
  const devices = Array.isArray(data.devices) ? data.devices : [];
  return devices
    .map(
      (d) => `
      <div class="device" data-device="${esc(d.id)}">
        <h3 class="dev-h">${icon(d.id === "desktop" ? "monitor" : "phone")}${esc(d.name)}</h3>
        <div class="rings">${(d.scores ?? []).map(ring).join("")}</div>
        ${(d.metrics ?? []).length ? `<dl class="metrics">${d.metrics.map((m) => `<div class="m-${esc(m.st)}"><dt>${esc(m.label)}</dt><dd>${esc(m.value)}</dd></div>`).join("")}</dl>` : ""}
        <p class="note">${esc(d.how)}${d.method ? ` ${esc(d.method)}` : ""}${safeUrl(d.testUrl) ? ` <a class="run" href="${esc(d.testUrl)}" rel="noopener noreferrer">Run it yourself${icon("out", "ic-s")}</a>` : ""}</p>
        ${findings("What slows it down", d.slow)}
        ${findings("Accessibility and search", d.access)}
      </div>`
    )
    .join("");
}

const lightBg = (hex) => {
  const v = parseInt(hex.slice(1), 16);
  return (0.299 * (v >> 16) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255)) / 255 > 0.55;
};
const pct = (share) => (share >= 1 ? `${Math.round(share)}%` : "under 1%");
function designBody(data) {
  const shown = (data.colours ?? []).filter((c) => safeHex(c.hex));
  const { contrast, theme, motion } = data;
  const fg = safeHex(contrast?.worst?.fg);
  const bg = safeHex(contrast?.worst?.bg);
  const swatches = shown.length
    ? `<div class="swatches" role="img" aria-label="Main colours: ${esc(shown.map((c) => `${c.hex} ${pct(c.share)}`).join(", "))}">${shown
        .map((c) => `<i style="background:${c.hex};flex-grow:${Math.max(c.share, 5)};color:${lightBg(c.hex) ? "#111" : "#fff"}">${c.share >= 8 ? `${Math.round(c.share)}%` : ""}</i>`)
        .join("")}</div><p class="hexes">${shown.map((c) => `<span><i style="background:${c.hex}"></i>${esc(c.hex)} · ${esc(pct(c.share))}</span>`).join("")}</p>`
    : "";
  const facts = [
    contrast &&
      `<div class="fact${contrast.st === "no" ? " bad" : ""}" data-fact="contrast"><small>Text contrast</small><div class="aa-row">${fg && bg ? `<span class="aa" style="color:${fg};background:${bg}" role="img" aria-label="text colour ${fg} on ${bg}">Aa</span>` : status(contrast.st)}<div><b>${esc(contrast.headline)}</b>${contrast.worst ? `<p>${esc(contrast.worst.ratio)}</p>` : ""}</div></div>${contrast.worst ? `<p>${esc(contrast.worst.text)}</p>` : ""}${contrast.unchecked ? `<p>${esc(contrast.unchecked)}</p>` : ""}</div>`,
    theme &&
      `<div class="fact" data-fact="theme"><small>Light or dark</small><div class="mode"><span class="${theme.dark ? "mode-dark" : "mode-light"}">${theme.dark ? "Dark" : "Light"}</span>${theme.other ? `<span class="${theme.dark ? "mode-light" : "mode-dark"}">${theme.dark ? "Light" : "Dark"}</span>` : ""}</div>${theme.text ? `<p>${esc(theme.text)}</p>` : ""}</div>`,
    motion && `<div class="fact" data-fact="motion"><small>Motion</small><b>${esc(motion.word)}</b><p>${esc(motion.text)}</p></div>`,
  ].filter(Boolean);
  return swatches + (facts.length ? `<div class="facts">${facts.join("")}</div>` : "");
}

/** The body of each kind of section (lib/profile-next/report.mjs SECTION_BUILDERS). A kind without one shows its header and ways. */
export const SECTION_BODY = { first5: firstFiveBody, basics: basicsBody, projects: projectsBody, speed: speedBody, design: designBody };
const SECTION_SUB = { first5: "What a visitor sees before they decide to stay", speed: "Google Lighthouse, phone and desktop" };

// ---------------------------------------------------------------- the page

/**
 * The tier block's words for a ranked site: what its place means, that place in the ranked list, and whether it is
 * still provisional; null for a site with no place. `place` is { top, of } when the ranking states the site's place
 * as a top percentage; a site whose letter is not shown in public has its band beside the code score instead.
 */
export function tierLines({ tier, place, provisionalBelow }) {
  if (!tier?.tier && !tier?.ranked) return null;
  const lines = [];
  if (tier.tier && place?.top != null && place?.of) lines.push(`Top ${place.top}% of ${n(place.of)} ranked portfolios`);
  const provisional = tier.votes < provisionalBelow;
  return {
    place: lines[0] ?? null,
    provisional,
    text:
      (tier.seeded ? "Started here from the code measurements; people's votes move it from here." : "Placed by people's votes in face-offs; they move it from here.") +
      (provisional ? ` Provisional until ${provisionalBelow} people's votes have counted.` : ""),
  };
}

/** Under "Not ranked yet": where an added site stands, as its profile says it (components/profile-next/ProfileNext.tsx). */
const unranked = (review) =>
  review === "declined"
    ? "It was not added to the face-offs."
    : review === "approved"
      ? "A person has looked at it. It joins the face-offs with the next daily list update."
      : "It gets a rank only after a person has looked at it.";

/**
 * The report card page. `d` is what the profile shows (lib/profile-next/load.ts NextProfile). `place` is the
 * site's place as { top, of } when the ranking states it (null otherwise); `provisionalBelow` the counted votes
 * under which a place is provisional; `votesNote` the sentence on what counts as a vote (lib/tiers-copy.ts);
 * `baseElo` where every site starts. `siteUrl` is PortfolioRank's own address and `now` the download's time.
 * @param {{ d: any, place?: { top: number | null, of: number | null } | null, provisionalBelow: number, votesNote: string, baseElo: number, siteUrl: string, now?: Date }} input
 */
export function renderReportCard({ d, place = null, provisionalBelow, votesNote, baseElo, siteUrl, now = new Date() }) {
  const { p, tier, code, shots, socials, report } = d;
  const site = String(siteUrl).replace(/\/+$/, "");
  const profileUrl = `${site}${p.path}`;
  const shown = report && report.sections.length > 0 ? report : null;
  const downloaded = now.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

  // ---- the pictures: the desktop's first screen in a browser frame, the phone's beside it.
  const desk = safeUrl(shots.desktop?.src);
  const phone = safeUrl(shots.phone?.src);
  const pictures = desk
    ? `<div class="shots${phone ? "" : " shots-desk"}">
        <figure class="browser"><div class="browser-bar"><i></i><i></i><i></i><span>${esc(p.domain)}</span></div><img src="${esc(desk)}" alt="${esc(p.domain)} on a desktop screen" loading="eager"></figure>
        ${phone ? `<figure class="handset"><img src="${esc(phone)}" alt="${esc(p.domain)} on a phone" loading="eager"></figure>` : ""}
      </div>`
    : "";

  // ---- the standing: tier and place, code score and band, people's votes.
  const lines = tierLines({ tier, place, provisionalBelow });
  const chip = lines?.provisional ? `<p><span class="chip chip-warn" data-provisional>Provisional</span></p>` : "";
  // Without a letter to show, as on the profile: a ranked site has its ELO here and its tier beside the code score.
  const [k, v, says] = lines
    ? ["ELO", tier.elo, lines.text]
    : tier.tiersShown
      ? ["Tier", "No tier yet", "Not ranked yet. Its place will come from the code checks of its page; people's votes move it from there."]
      : ["ELO", tier.elo, `Every site starts at an ELO of ${baseElo}; it moves as people vote in face-offs.`];
  const tierBox = !tier.inFaceoffs
    ? `<div class="stat" data-stat="tier"><span class="badge badge-lg badge-none" aria-hidden="true">?</span><div><p class="k">Rank</p><p class="v">Not ranked yet</p><p class="t">${esc(unranked(d.added?.review))}</p></div></div>`
    : tier.tier
      ? `<div class="stat" data-stat="tier">${badge(tier.tier)}<div><p class="k">Tier</p><p class="v">${esc(tier.word ?? tier.letter)}</p>${lines.place ? `<p class="place">${esc(lines.place)}</p>` : ""}${chip}<p class="t">${esc(lines.text)}</p></div></div>`
      : `<div class="stat" data-stat="tier"><span class="badge badge-lg badge-none" aria-hidden="true">–</span><div><p class="k">${k}</p><p class="v">${esc(v)}</p>${chip}<p class="t">${esc(says)}</p></div></div>`;
  // The stored tier's band beside the code score, unless the tier block already shows the letter (as the profile does).
  const band = code?.tier && !tier.tier ? code.tier : null;
  const codeBox = code
    ? `<div class="stat" data-stat="code"><div class="score"><b>${esc(code.points)}</b><small>/ ${esc(code.max)}</small></div><div><p class="k">Code score</p>${
        band
          ? `<p class="v">${badge(band.tier, "sm")} ${band.band ? `<span class="band band-${esc(band.band.id)}">${esc(band.band.label)}</span>${band.of != null ? ` <span class="of">of ${esc(n(band.of))}</span>` : ""}` : esc(band.letter)}</p>`
          : code.tier?.band && tier.tier
            ? `<p class="v"><span class="band band-${esc(code.tier.band.id)}">${esc(code.tier.band.label)}</span>${code.tier.of != null ? ` <span class="of">of ${esc(n(code.tier.of))}</span>` : ""}</p>`
            : ""
      }<p class="t">Points from the automated checks, the same for every site.</p></div></div>`
    : "";
  const votesBox = tier.inFaceoffs
    ? `<div class="stat" data-stat="votes"><span class="stat-ic">${icon("users")}</span><div><p class="k">People's votes</p><p class="v">${esc(n(tier.votes))} <span>${tier.votes === 1 ? "vote so far" : "votes so far"}</span></p><p class="t">ELO ${esc(n(tier.elo))}. ${esc(votesNote)}</p></div></div>`
    : "";

  // ---- the links: the site, GitHub, LinkedIn, X.
  const links = [
    { label: "Website", href: safeUrl(p.visitUrl), text: p.domain },
    { label: "GitHub", href: safeUrl(socials.github) },
    { label: "LinkedIn", href: safeUrl(socials.linkedin) },
    { label: "X", href: safeUrl(socials.x) },
  ].filter((l) => l.href);
  const linkRow = `<ul class="links">${links.map((l) => `<li><a href="${esc(l.href)}" rel="noopener">${esc(l.label)}<span>${esc(l.text ?? l.href.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""))}</span></a></li>`).join("")}</ul>`;

  // ---- ways to improve: each fix, why it matters, and the instruction to copy.
  const nameOf = new Map((shown?.sections ?? []).map((s) => [s.id, s.name]));
  const ways = shown?.ways ?? [];
  const none = noWaysWords(shown?.sections);
  const waysPanel = shown
    ? `<section class="panel ways" aria-labelledby="ways-h">
      <div class="ways-head">
        <div>
          <h2 id="ways-h" class="${ways.length ? "" : "none"}">${ways.length === 0 ? esc(none.title) : ways.length === 1 ? "1 way to improve" : `${ways.length} ways to improve`}</h2>
          <p class="method">${shown.checkedOn ? `Checked ${esc(shown.checkedOn)} by code` : "Checked by code"}, the same checks for every site.</p>
        </div>
        ${ways.length ? `<button class="btn btn-gold copy" type="button" data-copy="all-prompt">${icon("wand")}<span>Copy all ${ways.length} as a prompt</span></button>` : ""}
      </div>
      ${ways.length ? `<p class="sel">Each fix with why it matters, and an instruction to paste into an AI coding tool.</p>` : none.note ? `<p class="sel">${esc(none.note)}</p>` : ""}
      <ol class="recs">${ways
        .map(
          (w, i) => `
        <li class="rec" data-way="${esc(w.id)}">
          <div class="rec-top"><span class="rec-n">${i + 1}</span><b>${esc(w.title)}</b><span class="area ink-${esc(w.section)}">${esc(nameOf.get(w.section) ?? "")}</span></div>
          ${w.scores?.length ? `<p class="rec-scores">${w.scores.map((sc) => `<span class="sc sc-${esc(sc.st)}">${esc(sc.label)} <b>${esc(sc.value)}</b></span>`).join("")}</p>` : ""}
          <p class="why"><span>Why it matters</span>${esc(w.detail)}</p>
          <div class="prompt"><div class="prompt-h"><span>Instruction</span><button class="btn btn-quiet copy" type="button" data-copy="prompt-${i + 1}">${icon("copy", "ic-s")}<span>Copy</span></button></div><p id="prompt-${i + 1}">${esc(w.prompt)}</p></div>
        </li>`
        )
        .join("")}</ol>
      ${ways.length ? `<textarea id="all-prompt" class="vh" readonly tabindex="-1" aria-hidden="true">${esc(shown.prompt)}</textarea>` : ""}
    </section>`
    : `<section class="panel empty"><p>${p.hideGrade ? "The owner of this portfolio chose to hide its report." : "No measurements of this site are saved yet. They are taken when the site is captured."}</p></section>`;

  // ---- one panel per section, as the profile has them.
  const sections = (shown?.sections ?? [])
    .map((sec) => {
      const body = SECTION_BODY[sec.kind];
      const own = body ? body(sec.data ?? {}) : "";
      const fallback = body ? "" : ways.filter((w) => w.section === sec.id).map((w) => `<p class="note">${esc(w.title)}: ${esc(w.detail)}</p>`).join("");
      return `
    <section class="panel sec" data-section="${esc(sec.id)}" aria-labelledby="sec-${esc(sec.id)}">
      <div class="sh"><h2 id="sec-${esc(sec.id)}"><span class="dot ink-${esc(sec.id)}"></span>${esc(sec.name)}${SECTION_SUB[sec.id] ? `<small>${esc(SECTION_SUB[sec.id])}</small>` : ""}</h2>${pill(sec.fixes)}</div>
      <div class="sb">${own || fallback}</div>
    </section>`;
    })
    .join("");

  const title = `${p.name} - report card - PortfolioRank`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#070709">
<title>${esc(title)}</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<style>${STYLE}</style>
</head>
<body>
<header class="top">
  <a class="brand" href="${esc(site)}/"><img src="/pr-logo.svg" alt="" width="26" height="26"><span>Portfolio<b>Rank</b></span><em>Report card</em></a>
  <nav class="acts" aria-label="Report">
    <a class="btn btn-quiet" href="${esc(p.path)}">${icon("back", "ic-s")}<span>Profile</span></a>
    <button class="btn btn-gold print" type="button">${icon("print", "ic-s")}<span>Save as PDF</span></button>
  </nav>
</header>
<main class="card">
  <section class="panel hero" aria-labelledby="name">
    <div class="id">
      <p class="eyebrow">Portfolio report card</p>
      <h1 id="name">${esc(p.name)}</h1>
      ${p.tagline ? `<p class="role">${esc(p.tagline)}</p>` : ""}
      <a class="addr" href="${esc(safeUrl(p.visitUrl) ?? "#")}" rel="noopener">${esc(p.domain)}${icon("out", "ic-s")}</a>
      <p class="when">${icon("calendar", "ic-s")}${shown?.checkedOn ? `Measured ${esc(shown.checkedOn)}` : "Not measured yet"}</p>
      ${d.hiddenByOwner ? `<p class="private" data-hidden-grade>Only you can see this report: you hid this grade from everyone else.</p>` : ""}
      ${links.length > 1 ? linkRow : ""}
    </div>
    ${pictures}
  </section>
  <section class="panel standing" aria-label="Where it stands">
    ${tierBox}${codeBox}${votesBox}
  </section>
  ${waysPanel}
  ${sections}
  <footer class="foot">
    <p>${shown?.checkedOn ? `Measured ${esc(shown.checkedOn)} by code` : "Measured by code"}, the same checks for every site; the place moves only with people's votes. No AI wrote any of this.</p>
    <p>Downloaded ${esc(downloaded)} from <a href="${esc(profileUrl)}">${esc(profileUrl.replace(/^https?:\/\//, ""))}</a>.</p>
  </footer>
</main>
<script src="/report-print.js" defer></script>
</body>
</html>`;
}

// ---------------------------------------------------------------- the look

// The site's tokens (app/globals.css) and the profile's report card (components/profile-next/*.module.css), for a
// page that has neither stylesheet; @media print turns it into paper.
const STYLE = `
:root{color-scheme:dark;--bg:#070709;--card:#101013;--raised:#18181c;--edge:#232328;--edge-strong:#34343b;--ink:#ececef;--mute:#8d8d96;--accent:#fbbf24;--fill:#fbbf24;--on-fill:#1a1405;--accent-soft:rgba(251,191,36,.1);--up:#4ade80;--down:#f87171;--warn:#fbbf24;--up-soft:rgba(74,222,128,.15);--warn-soft:rgba(251,191,36,.15);--down-soft:rgba(248,113,113,.16);--card-hi:inset 0 1px 0 rgba(255,255,255,.05);--card-drop:0 1px 2px rgba(0,0,0,.45),0 14px 32px -18px rgba(0,0,0,.7);--ink-first5:#a3bcff;--ink-basics:#fcd34d;--ink-projects:#6ee7a0;--ink-speed:#c4b5fd;--ink-design:#f9a8d4}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:radial-gradient(1200px 500px at 50% -200px,rgba(251,191,36,.07),transparent),var(--bg);color:var(--ink);font:14px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;padding:0}
.ic{width:16px;height:16px;flex:none}
.ic-s{width:14px;height:14px;flex:none}
.top{position:sticky;top:0;z-index:5;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 16px;background:rgba(7,7,9,.82);backdrop-filter:blur(10px);border-bottom:1px solid var(--edge)}
.brand{display:flex;align-items:center;gap:8px;text-decoration:none;font-weight:700;font-size:15px;min-width:0}
.brand b{color:var(--accent)}
.brand em{font-style:normal;font-weight:500;color:var(--mute);font-size:13px;padding-left:10px;border-left:1px solid var(--edge-strong);white-space:nowrap}
.acts{display:flex;gap:8px;flex:none}
.btn{display:inline-flex;align-items:center;gap:6px;min-height:36px;padding:0 14px;border-radius:10px;border:1px solid var(--edge-strong);background:var(--raised);color:var(--ink);font:inherit;font-size:13.5px;font-weight:650;text-decoration:none;cursor:pointer;white-space:nowrap}
.btn:hover{border-color:var(--mute)}
.btn-gold{background:linear-gradient(135deg,#fde68a 0%,#fbbf24 38%,#f59e0b 70%,#ea7a0c 100%);color:var(--on-fill);border-color:transparent;box-shadow:0 6px 18px -10px rgba(251,191,36,.8)}
.btn-gold:hover{filter:brightness(1.05);border-color:transparent}
.btn-quiet{background:transparent}
.btn[data-done]{border-color:var(--up);color:var(--up)}
.card{max-width:920px;margin:0 auto;padding:20px 14px 40px;display:grid;gap:16px}
.panel{border-radius:16px;border:1px solid var(--edge);background:var(--card);box-shadow:var(--card-hi),var(--card-drop);min-width:0;padding:18px}
.note{margin:0;font-size:12.5px;color:var(--mute)}
.bad{border-color:color-mix(in srgb,var(--down) 45%,transparent)!important;background:linear-gradient(0deg,var(--down-soft),var(--down-soft)),var(--raised)!important}
.ink-first5{color:var(--ink-first5)}.ink-basics{color:var(--ink-basics)}.ink-projects{color:var(--ink-projects)}.ink-speed{color:var(--ink-speed)}.ink-design{color:var(--ink-design)}
/* hero */
.hero{display:grid;gap:18px;padding:20px}
.eyebrow{margin:0;font-size:11px;font-weight:650;letter-spacing:.14em;text-transform:uppercase;color:var(--accent)}
h1{margin:4px 0 0;font-size:28px;line-height:1.15;letter-spacing:-.02em;overflow-wrap:anywhere}
.role{margin:4px 0 0;color:var(--mute);font-size:15px}
.addr{display:inline-flex;align-items:center;gap:6px;margin-top:8px;font-weight:600;text-decoration:underline;text-decoration-color:var(--edge-strong);text-underline-offset:3px;overflow-wrap:anywhere}
.when{display:flex;align-items:center;gap:6px;margin:10px 0 0;font-size:12.5px;color:var(--mute)}
.private{display:inline-block;margin:10px 0 0;padding:5px 10px;border-radius:8px;background:var(--accent-soft);color:var(--accent);font-size:12.5px;font-weight:600}
.links{list-style:none;margin:14px 0 0;padding:0;display:flex;flex-wrap:wrap;gap:8px}
.links a{display:inline-flex;align-items:baseline;gap:6px;padding:6px 10px;border-radius:10px;border:1px solid var(--edge);background:var(--raised);text-decoration:none;font-size:12.5px;font-weight:650;max-width:100%}
.links a span{font-weight:400;color:var(--mute);overflow-wrap:anywhere}
.shots{position:relative;padding-right:22%;min-width:0}
.shots-desk{padding-right:0}
.browser{margin:0;border-radius:10px;overflow:hidden;border:1px solid var(--edge-strong);background:#000}
.browser-bar{display:flex;align-items:center;gap:5px;padding:6px 8px;background:var(--raised);border-bottom:1px solid var(--edge)}
.browser-bar i{width:7px;height:7px;border-radius:9px;background:var(--edge-strong)}
.browser-bar span{margin-left:8px;font-size:11px;color:var(--mute);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.browser img{display:block;width:100%;aspect-ratio:16/10;object-fit:cover;object-position:top}
.handset{position:absolute;right:0;bottom:-6px;width:27%;margin:0;border-radius:16px;padding:4px;background:#000;border:1px solid var(--edge-strong);box-shadow:0 14px 30px -12px rgba(0,0,0,.9)}
.handset img{display:block;width:100%;aspect-ratio:390/760;object-fit:cover;object-position:top;border-radius:12px}
@media (min-width:760px){.hero{grid-template-columns:minmax(0,5fr) minmax(0,6fr);align-items:center}h1{font-size:32px}}
/* standing */
.standing{display:grid;gap:14px}
@media (min-width:760px){.standing{grid-template-columns:repeat(auto-fit,minmax(0,1fr))}}
.stat{display:flex;gap:12px;align-items:flex-start;min-width:0}
.stat+.stat{border-top:1px solid var(--edge);padding-top:14px}
@media (min-width:760px){.stat+.stat{border-top:0;padding-top:0;border-left:1px solid var(--edge);padding-left:14px}}
.k{margin:0;font-size:10.5px;font-weight:650;letter-spacing:.14em;text-transform:uppercase;color:var(--mute)}
.v{margin:2px 0 0;font-size:18px;font-weight:700;display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.v span{font-size:13px;font-weight:500;color:var(--mute)}
.t{margin:4px 0 0;font-size:12.5px;color:var(--mute)}
.place{margin:2px 0 0;font-size:13.5px;font-weight:650;color:var(--accent)}
.chip{display:inline-block;margin-top:4px;padding:1px 8px;border-radius:999px;font-size:11.5px;font-weight:650}
.chip-warn{background:var(--warn-soft);color:var(--warn)}
.stat-ic{display:grid;place-items:center;width:52px;height:52px;flex:none;border-radius:14px;background:var(--raised);border:1px solid var(--edge);color:var(--accent)}
.stat-ic .ic{width:22px;height:22px}
.score{display:grid;place-items:center;align-content:center;width:52px;height:52px;flex:none;border-radius:14px;background:var(--raised);border:1px solid var(--edge);line-height:1}
.score b{font-size:17px}
.score small{font-size:10px;color:var(--mute)}
.band{font-weight:700;font-size:15px!important;color:var(--ink)!important}
.band-top10,.band-top25{color:var(--up)!important}.band-topHalf{color:#a3e635!important}.band-bottomHalf{color:var(--warn)!important}.band-bottom25{color:var(--down)!important}
.of{font-size:13px}
.badge{display:inline-grid;place-items:center;flex:none;font-weight:800;line-height:1;border-radius:14px;background:var(--raised);color:var(--ink);box-shadow:inset 0 0 0 1px var(--edge-strong)}
.badge small{font-size:.62em;transform:translateY(-.3em)}
.badge-lg{width:52px;height:52px;font-size:26px}
.badge-sm{width:24px;height:24px;font-size:12px;border-radius:7px}
.badge-a{background:var(--accent-soft);color:var(--accent);box-shadow:inset 0 0 0 2px rgba(251,191,36,.8),0 4px 14px -6px var(--accent)}
.badge-s{background:var(--fill);color:var(--on-fill);box-shadow:none}
.badge-sss{background:linear-gradient(145deg,#fde68a,#e9b949 55%,#b7861c);color:#2a1d06;font-size:15px;box-shadow:0 0 0 2px var(--card),0 0 0 3.5px #e9b949}
.badge-ring{box-shadow:0 0 0 2px var(--card),0 0 0 3.5px var(--fill)}
.badge-c{box-shadow:inset 0 0 0 1px var(--edge)}
.badge-none{color:var(--mute);background:transparent;box-shadow:inset 0 0 0 1px var(--edge)}
/* ways */
.ways-head{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:12px}
.ways h2{margin:0;font-size:20px;letter-spacing:-.01em;background:linear-gradient(135deg,#fde68a 0%,#fbbf24 38%,#f59e0b 70%,#ea7a0c 100%);-webkit-background-clip:text;background-clip:text;color:transparent}
.ways h2.none{background:none;color:var(--up)}
.method{margin:4px 0 0;font-size:12.5px;color:var(--mute)}
.sel{margin:12px 0 10px;font-size:12.5px;color:var(--mute)}
.recs{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.rec{border:1px solid var(--edge);background:var(--raised);border-radius:12px;padding:12px 14px;display:grid;gap:8px}
.rec-top{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.rec-top b{font-size:14.5px;flex:1 1 220px}
.rec-n{display:inline-grid;place-items:center;width:22px;height:22px;flex:none;border-radius:7px;background:var(--fill);color:var(--on-fill);font-size:12px;font-weight:800;transform:translateY(-1px)}
.area{font-size:11.5px;font-weight:700;white-space:nowrap}
.rec-scores{margin:0;display:flex;gap:6px;flex-wrap:wrap}
.sc{font-size:11.5px;padding:1px 8px;border-radius:999px;background:var(--card);color:var(--mute)}
.sc b{color:var(--ink)}.sc-yes b{color:var(--up)}.sc-warn b{color:var(--warn)}.sc-no b{color:var(--down)}
.why{margin:0;font-size:13px;color:#c9c9cf}
.why span,.prompt-h span{display:block;font-size:10.5px;font-weight:650;letter-spacing:.12em;text-transform:uppercase;color:var(--mute);margin-bottom:2px}
.prompt{border-radius:10px;border:1px dashed var(--edge-strong);background:var(--card);padding:8px 10px}
.prompt-h{display:flex;align-items:center;justify-content:space-between;gap:8px}
.prompt-h .btn{min-height:28px;padding:0 10px;font-size:12px}
.prompt p{margin:4px 0 0;font:12.5px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#d6d6db;white-space:pre-wrap;overflow-wrap:anywhere}
.empty p{margin:0;color:var(--mute)}
/* sections */
.sec{padding:0;overflow:hidden}
.sh{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 18px;border-bottom:1px solid var(--edge)}
.sh h2{margin:0;font-size:16px;display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 10px}
.sh h2 small{font-size:12px;font-weight:400;color:var(--mute)}
.dot{width:9px;height:9px;border-radius:9px;background:currentColor;align-self:center}
.sb{padding:16px 18px;display:grid;gap:12px}
.pill{flex:none;display:inline-flex;align-items:center;font-size:11.5px;font-weight:650;line-height:1.5;padding:2px 9px;border-radius:999px;white-space:nowrap}
.pill-ok{background:var(--up-soft);color:var(--up)}
.pill-bad{background:var(--warn-soft);color:var(--warn)}
.st{flex:none;width:22px;height:22px;border-radius:999px;display:inline-grid;place-items:center}
.st .ic{width:13px;height:13px;stroke-width:2.6}
.st-yes{background:var(--up-soft);color:var(--up)}.st-no{background:var(--down-soft);color:var(--down)}.st-warn{background:var(--warn-soft);color:var(--warn)}.st-info{background:var(--raised);color:var(--mute)}
.two{display:grid;gap:12px}
@media (min-width:760px){.two{grid-template-columns:repeat(auto-fit,minmax(0,1fr))}}
.dev,.device{border:1px solid var(--edge);background:var(--raised);border-radius:12px;padding:12px 14px;display:grid;gap:8px;min-width:0}
.dev-h{margin:0;display:flex;align-items:center;gap:6px;font-size:11px;font-weight:650;letter-spacing:.12em;text-transform:uppercase;color:var(--mute)}
.chips{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px}
.chips li{font-size:11.5px;padding:2px 8px;border-radius:999px;border:1px solid var(--edge-strong);color:var(--mute)}
.frames{display:grid;grid-template-columns:repeat(auto-fit,minmax(0,1fr));gap:8px}
.frames figure{margin:0}.frames figcaption{font-size:11px;color:var(--mute);margin-bottom:3px}
.frames img,.frames .blank{display:block;width:100%;max-height:220px;object-fit:cover;object-position:top;border-radius:8px;border:1px solid var(--edge);background:#fff}
.frames .blank{height:120px}
.quote{margin:0;font-weight:650}.quote-none{color:var(--mute);font-weight:500}
.checks{list-style:none;margin:0;padding:0;display:grid;gap:6px}
.checks li{display:flex;align-items:center;gap:8px;font-size:13px}
.checks li>span:not(.st){flex:1}
.tiles{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
.tile{display:flex;align-items:center;gap:8px;padding:9px 10px;border-radius:10px;border:1px solid var(--edge);background:var(--raised);font-size:13px;font-weight:600}
.sharecard{display:grid;gap:12px;padding:10px;border-radius:12px;border:1px solid var(--edge);background:var(--raised)}
.sharecard img{width:100%;max-width:340px;aspect-ratio:1200/630;object-fit:cover;border-radius:8px;border:1px solid var(--edge)}
.sharecard b{display:flex;align-items:center;gap:8px}
.sharecard p{margin:4px 0 0;font-size:12.5px;color:var(--mute)}
@media (min-width:640px){.sharecard{grid-template-columns:minmax(0,340px) minmax(0,1fr);align-items:center}.sharecard-bare{grid-template-columns:1fr}}
.detail{border:1px solid var(--edge);background:var(--raised);border-radius:12px;padding:10px 12px;font-size:13px}
.detail p{margin:6px 0 0;color:#c9c9cf}
.detail dl{margin:6px 0 0;display:grid;gap:3px}
.detail dl div{display:grid;grid-template-columns:minmax(96px,9.5em) minmax(0,1fr);gap:10px}
.detail dt{color:var(--mute)}.detail dd{margin:0;overflow-wrap:anywhere}
.noproj{display:flex;gap:10px;padding:10px 12px;border-radius:12px;border:1px solid var(--edge)}
.noproj p{margin:2px 0 0;color:var(--mute);font-size:13px}
.meter p{margin:0}.meter b{font-size:17px}.meter p span{font-size:12.5px;color:var(--mute)}
.bar{display:flex;gap:4px;margin-top:8px}
.bar i{flex:1;height:6px;border-radius:6px;background:var(--edge-strong)}
.bar .b-ok{background:var(--up)}.bar .b-bad{background:var(--down)}
.projs{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
.proj{border:1px solid var(--edge);background:var(--raised);border-radius:10px;min-width:0}
.proj>a,.proj{text-decoration:none}
.proj>a,.proj>b{display:grid;gap:2px;padding:9px 11px}
.proj b{font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.proj small{font-size:11.5px;color:var(--mute);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.proj-st{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:650;margin-top:4px}
.proj-st .st{width:18px;height:18px}
.built{margin:0;font-size:13px}.built span{color:var(--mute)}
.rings{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.ring{display:grid;justify-items:center;gap:4px;padding:10px 4px;border-radius:12px;background:var(--card);border:1px solid var(--edge);text-align:center}
.gauge{position:relative;width:64px;height:64px}
.gauge svg{width:100%;height:100%}
.gauge-n{position:absolute;inset:0;display:grid;place-items:center;font-size:18px;font-weight:800}
.ring-l{font-size:11.5px;color:var(--mute);line-height:1.25}
.metrics{margin:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:6px}
.metrics div{padding:6px 9px;border-radius:8px;background:var(--card);border-left:3px solid var(--edge-strong)}
.metrics .m-yes{border-left-color:var(--up)}.metrics .m-warn{border-left-color:var(--warn)}.metrics .m-no{border-left-color:var(--down)}
.metrics dt{font-size:11px;color:var(--mute)}.metrics dd{margin:0;font-weight:700}
.run{color:var(--accent);font-weight:600;text-decoration:none;display:inline-flex;align-items:center;gap:4px}
.finds h4{margin:4px 0 6px;font-size:13px}
.finds ul{list-style:none;margin:0;padding:0;display:grid;gap:6px}
.finds li{display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border-radius:10px;background:var(--card);border:1px solid var(--edge);font-size:13px}
.finds li b span{display:block;font-size:11.5px;font-weight:600;color:var(--warn)}
.finds li p{margin:3px 0 0;color:var(--mute);font-size:12.5px}
.swatches{display:flex;height:34px;border-radius:10px;overflow:hidden;border:1px solid var(--edge)}
.swatches i{display:grid;place-items:center;font-style:normal;font-size:11px;font-weight:700;min-width:6px}
.hexes{margin:0;display:flex;flex-wrap:wrap;gap:4px 12px;font-size:11.5px;color:var(--mute)}
.hexes span{display:inline-flex;align-items:center;gap:5px}
.hexes i{width:10px;height:10px;border-radius:3px;border:1px solid var(--edge-strong)}
.facts{display:grid;gap:8px}
@media (min-width:640px){.facts{grid-template-columns:repeat(auto-fit,minmax(0,1fr))}}
.fact{border:1px solid var(--edge);background:var(--raised);border-radius:12px;padding:10px 12px;display:grid;gap:4px;align-content:start;font-size:13px}
.fact small{font-size:10.5px;font-weight:650;letter-spacing:.12em;text-transform:uppercase;color:var(--mute)}
.fact p{margin:0;color:var(--mute);font-size:12.5px}
.aa-row{display:flex;gap:10px;align-items:center}
.aa{display:grid;place-items:center;width:40px;height:34px;border-radius:8px;font-weight:800;border:1px solid var(--edge-strong)}
.mode{display:flex;gap:6px}
.mode span{padding:2px 10px;border-radius:8px;font-size:12px;font-weight:650;border:1px solid var(--edge-strong)}
.mode-dark{background:#0b0b0c;color:#ececef}.mode-light{background:#fff;color:#111}
.foot{padding:4px 4px 0;font-size:12px;color:var(--mute)}
.foot p{margin:0 0 4px}
@media (max-width:520px){.brand em{display:none}.acts .btn span{display:none}.acts .btn{padding:0 10px}.acts .btn.print span{display:inline}.rings{grid-template-columns:repeat(2,minmax(0,1fr))}.panel{padding:16px}.sh,.sb{padding-left:14px;padding-right:14px}}
/* ---------------------------------------------------------------- paper */
@media print{
  @page{margin:12mm 11mm}
  :root{color-scheme:light;--bg:#fff;--card:#fff;--raised:#f6f6f7;--edge:#dcdce0;--edge-strong:#c4c4ca;--ink:#111114;--mute:#4b4b55;--accent:#8a5300;--up:#15803d;--down:#b91c1c;--warn:#a16207;--up-soft:#dcfce7;--warn-soft:#fef3c7;--down-soft:#fee2e2;--card-hi:none;--card-drop:none;--ink-first5:#3655c9;--ink-basics:#a16207;--ink-projects:#15803d;--ink-speed:#6d28d9;--ink-design:#be185d}
  html,body{background:#fff!important}
  body{font-size:11.5px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .top,.copy,.prompt-h .btn,.btn{display:none!important}
  a{text-decoration:none}
  .card{max-width:none;padding:0;gap:10px}
  .panel{box-shadow:none;border-radius:10px;padding:12px}
  .hero{grid-template-columns:minmax(0,1fr) 92mm;gap:14px;align-items:start;break-inside:avoid}
  h1{font-size:24px}
  .shots{max-width:92mm}
  .browser img{aspect-ratio:16/10}
  .handset{border-radius:10px;padding:2px}
  .handset img{border-radius:8px}
  .links a{background:#fff}
  .standing{grid-template-columns:repeat(auto-fit,minmax(0,1fr));break-inside:avoid}
  .stat+.stat{border-top:0;padding-top:0;border-left:1px solid var(--edge);padding-left:12px}
  .ways h2{background:none;color:#111114}
  .rec,.dev,.device,.detail,.fact,.sharecard,.finds li,.ring,.proj,.tile,.meter,.noproj{break-inside:avoid}
  .rec{background:#fff}
  .prompt{background:#fafafa}
  .prompt p{color:#222;font-size:10px}
  .why{color:#222}
  /* The long parts run across pages: no box around them, a rule over each heading instead. */
  .ways,.sec{border:0;border-radius:0;padding:0;background:none;overflow:visible;border-top:1.5px solid var(--ink)!important;padding-top:8px;margin-top:8px}
  .sh{break-after:avoid;padding:0 0 6px;border-bottom:0}
  .sb{padding:0}
  .metrics{grid-template-columns:repeat(5,minmax(0,1fr))}
  .two,.facts{grid-template-columns:repeat(auto-fit,minmax(0,1fr))}
  .sharecard{grid-template-columns:70mm minmax(0,1fr)}
  .frames img{max-height:60mm}
  .ring{background:#fff}
  .gauge{width:52px;height:52px}
  .metrics div{background:#fff}
  .detail p,.why{color:#222}
  .foot{break-inside:avoid}
}`;
