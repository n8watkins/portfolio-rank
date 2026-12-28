// The free code checks of the discovery pipeline (docs/DISCOVERY.md), ported
// from the pilot's check.mjs and enrich.mjs: each candidate's page is
// fetched once (plus its robots.txt, the README of a GitHub repo, and an
// address its script moved it to), and everything later steps need is kept
// from that one fetch: the html lang, title, description, headings, about
// 1,200 characters of text and link counts (the evidence kept with the row).
//
// checkPage answers { status: "dropped", reason, detail } or
// { status: "passed", evidence } (judgeRow in run.mjs settles a pass as
// `pending`, the hand-off's queue). Reasons are the seen-set's coarse codes
// (lib/discovery/sites.mjs): dead, blocked, parked and empty (an unfinished
// page too: lorem ipsum, a placeholder name) are looked at again later;
// not_portfolio and duplicate are final. `detail` (http_404,
// robots_disallow, ...) is for the run summary only.
//
// Being built from a known template is a note, not a drop (owner,
// 2026-12-13: "not that big of a deal ... not necessarily reliable"): the
// template found is kept in the evidence as `template`.
import { PLATFORM_HOST } from "./normalize.mjs";
import { WORK_PLATFORMS, WORK_WORDS, techHits } from "./scope.mjs";
import { pageLanguage } from "./filter.mjs";
import { siteKeyOf } from "../../lib/grader/url.mjs";
import { USER_AGENT } from "./http.mjs";
import { normalizeCandidate } from "./normalize.mjs";
import { filterPage } from "./filter.mjs";
import { siteScope } from "./known.mjs";
import { isBotWallPage } from "../capture-blocked.mjs";
import { linksOf } from "../health.mjs";
import { stripTags } from "../page-controls.mjs";
import { elements, tagMatch, tagMatches, withoutComments, withoutElements } from "../page-parts.mjs";

const TIMEOUT = 10000;
const MAX_BYTES = 1_500_000;

/** Reads at most `max` bytes of a response body as text. */
async function readCapped(res, max) {
  const reader = res.body?.getReader?.();
  if (!reader) return (await res.text()).slice(0, max);
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    n += value.length;
    if (n >= max) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

/** robots.txt says no to us (a group naming us, else "*", disallows "/"). */
export function robotsBlocksRoot(text) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const m = raw.replace(/#.*/, "").trim().match(/^([a-z-]+)\s*:\s*(\S.*)?$/i);
    if (!m) continue;
    const k = m[1].toLowerCase();
    const v = m[2]?.trim() ?? "";
    if (k === "user-agent") {
      if (!lastWasAgent || !cur) groups.push((cur = { agents: [], rules: [] }));
      cur.agents.push(v.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (cur && (k === "disallow" || k === "allow")) cur.rules.push([k, v]);
    }
  }
  const mine = groups.filter((g) => g.agents.some((a) => a.includes("portfoliorankbot")));
  const use = mine.length ? mine : groups.filter((g) => g.agents.includes("*"));
  return use.some((g) => g.rules.some(([k, v]) => k === "disallow" && v === "/") && !g.rules.some(([k, v]) => k === "allow" && v === "/"));
}

const NAMED = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", middot: "·", mdash: "-", ndash: "-" };
const ent = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== "#") return NAMED[e.toLowerCase()] ?? " ";
    try {
      return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    } catch {
      return "";
    }
  });
const clean = (s) => ent(stripTags(s)).replace(/\s+/g, " ").trim();

/** Elements a language switch is built from. */
const SWITCHES = ["a", "button", "option", "li", "span"];

/**
 * Whether a page offers an English version, and how: "hreflang" (a
 * <link rel="alternate" hreflang="en">), "link" (a link to an /en path, an
 * en. subdomain or a lang=en query), "switch" (a language switch whose
 * choice reads English or EN), or null. Only meaningful on a page that is
 * not in English itself.
 * @param {string} html
 * @param {string} base the page's address
 * @returns {"hreflang" | "link" | "switch" | null}
 */
export function englishVersion(html, base) {
  const h = String(html ?? "");
  if (tagMatch(h.slice(0, 200000), /<link\b[^>]*\bhreflang=["']?en(-[a-z]{2,4})?["'\s>/]/i)) return "hreflang";
  let host = "";
  try {
    host = new URL(base).hostname.replace(/^www\./, "");
  } catch {
    /* no base */
  }
  for (const m of tagMatches(h, /<a\b[^>]*\bhref=["']([^"'#]+)["']/gi)) {
    let u;
    try {
      u = new URL(m[1], base);
    } catch {
      continue;
    }
    const uh = u.hostname.replace(/^www\./, "");
    // en.maria.dev from maria.dev, or from es.maria.dev.
    if (host && uh !== host && (uh === `en.${host}` || (/^[a-z]{2}\./.test(host) && uh === host.replace(/^[a-z]{2}\./, "en.")))) return "link";
    if (uh !== host) continue;
    if (/^\/en(-[a-z]{2,4})?(\/|\.html?$|$)/i.test(u.pathname) || /[?&](lang|locale|hl|language)=en\b/i.test(u.search)) return "link";
  }
  const readsEnglish = (name) => tagMatch(h, new RegExp(String.raw`<${name}\b[^>]*>\s*(english|eng|en|🇬🇧|🇺🇸)\s*</${name}>`, "i"));
  if (SWITCHES.some(readsEnglish) || tagMatch(h, /<option\b[^>]*\bvalue=["']en(-[a-z]{2,4})?["']/i)) return "switch";
  return null;
}

/** "Résumé" in the common languages other than English (the English words are in parsePage). */
const RESUME_FOREIGN = /(\b(curr[ií]culo|curr[ií]culum|lebenslauf|özgeçmiş|резюме)\b|简历|簡歷|履歴書|이력서|السيرة الذاتية)/i;
/** "Contact" in the common languages other than English. */
const CONTACT_FOREIGN = /(\b(contato|contacto|cont[aá]ctame|kontakt|contatti|iletişim|liên hệ|kontak|hubungi|связаться|контакты)\b|联系|聯繫|聊聊|お問い合わせ|連絡|연락|문의|تواصل|ارتباط|تماس)/i;

/** Elements whose content is not shown as text on the page. */
const NOT_SHOWN = ["script", "style", "noscript", "svg", "template", "head"];
/** The page bodyOf read last: the checks on one page ask for it more than once. */
let lastRead = { html: "", body: "" };
/** The part of a page's HTML there is something to read in: no comments, scripts, styles or head. */
const bodyOf = (html) => {
  if (lastRead.html !== html) lastRead = { html, body: withoutElements(withoutComments(html), NOT_SHOWN) };
  return lastRead.body;
};

/** What the first element of a name holds, or "". */
const firstOf = (html, name) => elements(html, [name]).next().value?.inner ?? "";

/** What the checks and the screen read from one page's HTML. */
export function parsePage(html, base) {
  const head = html.slice(0, 200000);
  const lang = (tagMatch(head, /<html[^>]*\blang=["']?([a-z]{2,3})/i)?.[1] ?? "").toLowerCase() || null;
  const title = clean(firstOf(head, "title"));
  const meta = (name) => {
    const m = tagMatch(head, new RegExp(`<meta[^>]+(?:name|property)=["']${name}["']`, "i"));
    // The whole tag, up to its ">"; nothing of a tag that has none.
    const tag = m && head.slice(m.index, head.indexOf(">", m.index) + 1);
    return tag ? clean(tag.match(/content=["']([^"']*)["']/i)?.[1] ?? "") : "";
  };
  const description = meta("description") || meta("og:description");
  const ogTitle = meta("og:title");
  const body = bodyOf(html);
  const h1 = clean(firstOf(body, "h1"));
  const headings = [...new Set([...elements(body, ["h1", "h2", "h3"])].map((e) => clean(e.inner)).filter((h) => h && h.length < 120))].slice(0, 15);
  const text = clean(body);
  const hrefs = [...html.matchAll(/href=["']([^"'#]+)["']/gi)].map((m) => m[1]);
  let host = "";
  try {
    host = new URL(base).hostname;
  } catch {
    /* no base */
  }
  // The links to other sites.
  const ext = [];
  for (const h of hrefs) {
    try {
      const u = new URL(h, base);
      if (/^https?:$/.test(u.protocol) && u.hostname !== host) ext.push(u);
    } catch {
      /* not an address */
    }
  }
  const repoLinks = new Set(ext.filter((u) => u.hostname === "github.com" && u.pathname.split("/").filter(Boolean).length >= 2).map((u) => u.pathname.toLowerCase())).size;
  const liveLinks = new Set(ext.filter((u) => /(vercel\.app|netlify\.app|github\.io|herokuapp\.com|onrender\.com|pages\.dev|fly\.dev|railway\.app)$/.test(u.hostname) || /apps\.apple\.com|play\.google\.com/.test(u.hostname)).map((u) => u.href)).size;
  const socials = [...new Set(ext.map((u) => u.hostname.replace(/^www\./, "").match(/^(linkedin|github|twitter|x|dribbble|behance|medium|youtube|kaggle|leetcode|stackoverflow|vimeo|artstation|sketchfab|imdb|figma)\.com$/)?.[1]).filter(Boolean))];
  const workLinks = socials.filter((s) => WORK_PLATFORMS.includes(s));
  const resume = hrefs.some((h) => /resume|\bcv\b|curriculum|curr[ií]culo|lebenslauf/i.test(h)) || /\b(resume|résumé|cv|curriculum vitae)\b/i.test(text) || RESUME_FOREIGN.test(text);
  return {
    englishVersion: englishVersion(html, base),
    workLinks,
    lang,
    title,
    description,
    ogTitle,
    h1,
    headings,
    text,
    linksGithub: hrefs.some((h) => /github\.com\/[^/\s"']+/i.test(h)),
    linksLinkedin: hrefs.some((h) => /linkedin\.com\/in\//i.test(h)),
    // A way to reach the person: an email link, a contact page or form, a LinkedIn, or contact words.
    contact:
      hrefs.some((h) => /^mailto:|\/(contact|contato|contacto|kontakt|contatti|iletisim)\b|linkedin\.com\/in\/|calendly\.com|cal\.com\//i.test(h)) ||
      /<form\b/i.test(html) ||
      /\b(contact|get in touch|email me|hire me|let'?s talk|say hello)\b/i.test(text) ||
      CONTACT_FOREIGN.test(text),
    repoLinks,
    liveLinks,
    socials,
    resume,
  };
}

const DEFAULT_TITLE =
  /^(react app|vite \+ react( \+ ts)?|vite app|vite \+ vue( \+ ts)?|vite \+ svelte( \+ ts)?|vite \+ ts|vite|create next app|next\.js|nextjs|astro|astro basics|document|untitled( document)?|home|index|my portfolio|portfolio|my website|website|welcome|title|page title|loading\.*|app|angular|myapp|my app|vue app|svelte app|hello world|test|new project|lovable app|lovable generated project|v0 app|bolt|template|your name.*|site title)$/i;
const PARKED =
  /(domain (is |may be )?for sale|buy this domain|this domain (has been|is) (registered|parked)|parked (free|domain)|sedoparking|hugedomains|dan\.com|afternic|domain parking|godaddy\.com\/domains|this site can't be reached|account (has been )?suspended|site (is )?(not found|unavailable)|there isn't a github pages site here|deployment_not_found|404: not_found|the deployment could not be found|page not found|site not found|looks like you've followed a broken link|no such app|application error|welcome to nginx|it works!|apache2 (ubuntu|debian) default page|index of \/|coming soon|under construction|this page is under maintenance|web server's default page|cpanel|future home of something quite cool|project not found|this site has been paused|website expired|default web site page)/i;
const LOREM = /lorem ipsum|dolor sit amet|consectetur adipiscing/i;
const PLACEHOLDER = /\b(john doe|jane doe|firstname lastname|first name last name|insert name|your name here)\b|\b[\w-]+\.example\b|@example\.(com|org)\b/i;
const PLACEHOLDER_HEAD = /\b(your name|your full name|john doe|jane doe)\b/i;
// Template credits and the demo text of popular portfolio templates: noted on the page's evidence, not a drop.
const TEMPLATE_MARKERS = [
  ["html codex", /html ?codex/i],
  ["colorlib", /colorlib/i],
  ["bootstrapmade", /bootstrapmade/i],
  ["themewagon", /themewagon/i],
  ["templatemo", /templatemo/i],
  ["html5 up", /html5 ?up(\.net)?/i],
  ["start bootstrap", /start ?bootstrap/i],
  ["tooplate", /tooplate/i],
  ["w3layouts", /w3layouts/i],
  ["uideck", /uideck/i],
  ["graygrids", /graygrids/i],
  ["themeforest", /themeforest|envato/i],
  ["free template", /free (html5? |website |bootstrap )?template|template by|theme by|designed by .{0,40}(templates?|themes?)\b|distributed by/i],
  ["al-folio", /al-folio/i],
  ["academicpages", /academicpages|academic pages/i],
  ["minimal mistakes", /minimal mistakes/i],
  ["chirpy", /chirpy theme|jekyll-theme-chirpy/i],
  ["beautiful jekyll", /beautiful[- ]jekyll/i],
  ["wowchemy/hugo blox", /wowchemy|hugo ?blox/i],
  ["hugo theme", /hugo[- ](profile|theme)|papermod|hugo-coder/i],
  ["hydejack", /hydejack/i],
  ["jekyll theme", /jekyll[- ]theme|powered by jekyll .{0,40}theme/i],
  ["brittany chiang v4", /brittany chiang/i],
  ["developerFolio", /developerfolio|saad pasta/i],
  ["masterPortfolio", /masterportfolio|ashutosh hathidara/i],
  ["simplefolio", /simplefolio|jacobo mart[ií]nez|cobiwave/i],
  ["vcard", /vcard - personal portfolio|richard hanrick|codewithsadee/i],
  ["3d portfolio jsm", /adrian hajdin|jsmastery|js mastery/i],
  ["devportfolio", /ryan fitzgerald|devportfolio/i],
  ["dopefolio", /dopefolio|ram maheshwari|rammcodes/i],
  ["soumyajit", /soumyajit/i],
  ["gatsby starter", /gatsby[- ]starter/i],
  ["astro theme", /astro[- ]theme|astrofolio|astro-portfolio-template/i],
  ["next template", /nextjs[- ]portfolio[- ]template|portfolio[- ]template/i],
];
// Markers that only count in the footer (a credit), not anywhere on the page.
const FOOTER_ONLY = new Set(["html codex", "colorlib", "bootstrapmade", "themewagon", "templatemo", "html5 up", "start bootstrap", "tooplate", "w3layouts", "uideck", "graygrids", "themeforest", "free template", "al-folio", "academicpages", "minimal mistakes", "chirpy", "beautiful jekyll", "wowchemy/hugo blox", "hugo theme", "hydejack", "jekyll theme", "gatsby starter", "astro theme"]);
// Menu and business words in other languages ("Servicios Casos Proceso" is a menu, not a name).
const PERSON_STOP_FOREIGN = "servicios serviços services casos proceso processo inicio início nosotros sobre contacto contato proyectos projetos portafolio blog equipo equipe empresa clientes precios preços tienda loja productos produtos soluciones soluções agencia agência leistungen kontakt startseite über uns angebot preise accueil projets tarifs entreprise chi siamo servizi progetti contatti websites digitals digital marketing".split(" ");
// Words that make two capitalised words in a title a product, a page or a trade, not a person ("Image Compressor",
// "Case Studies", "Validation Library"), found in the re-check of the first trial week (2026-12-21).
const PERSON_STOP_THINGS = "image compressor validation library case study studies computational biology video producer editing graphics designing visuals creating stunning plugins buy email secure encryption active directory apps shipment visibility training corporate global business businesses development economics investments golden vista job search supplier risk copilot act readiness health tracker devtools workbench homepage room spin guide pipeline showcase deployment construction premium firms professional service technologies technology growth analytics commerce curriculum outline features pricing docs menu search toggle close main navigation leaderboards teams currently spring boot artificial intelligence".split(" ");
const PERSON_STOP = new Set(
  "software engineer developer web full stack front end frontend backend portfolio welcome home about my personal website projects project the and designer design data scientist student official page site blog digital creative studio react next app hello world contact resume senior junior product ui ux machine learning ai mobile ios android cloud devops game games to of for in a an dev tech solutions services agency company inc ltd llc free online best new modern simple minimal dark light theme template fullstack computer science security cyber analyst architect consultant freelance freelancer photography photographer artist writer musician music art work works labs lab hub space world's i'm hi im landing dashboard store shop news docs documentation api tool tools generator manager platform open source".split(" ").concat(PERSON_STOP_FOREIGN, PERSON_STOP_THINGS)
);
// Words a page sets in capitals that are not names ("OPEN TO WORK", "SKIP TO CONTENT").
const CAPS_STOP = new Set(
  "open now skip content menu view see more read let lets talk get touch download all rights reserved available worldwide graduate say scroll explore back top next previous click start here latest featured selected".split(" ")
);
// A name in Chinese characters or Hangul, alone as the first part of a title or heading ("宋若晗", "김민준").
const CJK_NAME = /^(?:(?:[\p{Script=Han}]{2,4}|[\p{Script=Hangul}]{2,4})(?:\s+[A-Za-z]{2,12})?|[\p{Script=Arabic}]{2,12}(?:\s+[\p{Script=Arabic}]{2,14}){1,2})$/u;

/**
 * A person's name in the first text that has one, or null: "Jane Doe", a
 * name set in capitals ("SONG RUOHAN"), or a Chinese or Korean name that is
 * the first part of a title or heading on its own.
 */
/**
 * The site's own handle as its owner's name: the title starts with the address's
 * first label or GitHub user ("Zierch" on zierch.github.io, "Yachi" on
 * yachi-qwq.github.io). Null when the title starts with anything else.
 */
export function handleName(title, url) {
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
  const label = host.split(".")[0].toLowerCase();
  const word = String(title ?? "").trim().split(/[\s|·•—–:-]+/)[0] ?? "";
  const w = word.toLowerCase();
  if (w.length < 3 || !/^[a-z0-9]+$/.test(w) || PERSON_STOP.has(w) || techHits(w) > 0) return null;
  return label === w || label.split(/[-_]/)[0] === w ? word[0].toUpperCase() + word.slice(1) : null;
}

/** "Hi, I'm Jane Doe", "my name is Jane", "soy Taratara": the page introduces its owner, by one name or more. */
const INTRO = /(?:\b(?:i['’]?\s?a?m|my name is|soy|me llamo|eu sou|je suis|ich bin|sono)|我是)\s*,?\s*([\p{Lu}][\p{L}'’-]{1,20}(?:\s+[\p{Lu}][\p{L}'’.-]{0,24}){0,3}|[\p{Script=Han}]{2,4}(?![\p{Script=Han}]))/giu;

/** The name a page's headings or first words introduce its owner by, or null. */
export function introducedName(...texts) {
  for (const t of texts) {
    for (const m of String(t ?? "").matchAll(INTRO)) {
      // The flag i lets "I'M" through; the name itself must still start with a capital (or be in Chinese characters).
      const words = [];
      for (const w of m[1].split(/\s+/)) {
        const bare = w.toLowerCase().replace(/[.'’-]+$/, "");
        if (!/^[\p{Lu}\p{Script=Han}]/u.test(w) || PERSON_STOP.has(bare) || CAPS_STOP.has(bare) || techHits(bare) > 0) break;
        words.push(w.replace(/[.'’-]+$/, ""));
      }
      if (words.length && words.join("").length >= 3) return words.slice(0, 3).join(" ");
    }
  }
  return null;
}

const letters = (s) => String(s ?? "").normalize("NFD").replace(/[^\p{L}]/gu, "").toLowerCase();
/** A role, or "portfolio", in the title: the page is about one person ("for developers" is a product's audience). */
const ROLE_TITLE = /\b(portfolio|portafolio|portfólio|developer|engineer|designer|editor|animator|artist|architect|analyst|scientist|researcher|student|freelancer?|desarrollador|desenvolvedor|développeur|entwickler|sviluppatore)\b/i;

/** The title's first part when it reads as one person's name, in one to four words: "Abhishek", "Gangadhara K V". */
function titleOwner(title) {
  const first = String(title ?? "").split(/\s*[|·•—–:,，｜]\s*|\s+-+\s+/)[0].replace(/['’]s\s+(portfolio|website|homepage|site)$/i, "").replace(/\s+(portfolio|portfólio|portafolio)$/i, "").trim();
  const words = first.split(/\s+/);
  if (words.length > 4 || letters(first).length < 3) return null;
  return words.every((w) => /^\p{Lu}[\p{L}'’.-]*$/u.test(w) && !PERSON_STOP.has(w.toLowerCase()) && techHits(w.toLowerCase()) === 0) ? first : null;
}

/**
 * The person a page belongs to, or null. A full name in the title or the main heading counts by itself.
 * One name or initials ("Abhishek", "Suprit U") count when the title also says a role or "portfolio", or
 * the page introduces its owner by them. Two capitalised words in the page's first text usually are its
 * menu ("Leaderboards Teams Plugins"), so a name found only there counts when the address has every word
 * of it (elyasalabbasi1-maker.github.io). Null sends the site to the owner's review.
 */
export function pageOwner(p, url) {
  const full = personName(p.title, p.ogTitle, p.h1);
  if (full) return full;
  const said = introducedName(p.h1, ...(p.headings ?? []).slice(0, 2), p.text.slice(0, 600));
  const titled = titleOwner(p.title);
  if (titled && (ROLE_TITLE.test(p.title) || (said && letters(titled).includes(letters(said.split(" ")[0]))))) return said && letters(said).startsWith(letters(titled)) ? said : titled;
  if (said) return said;
  if (ROLE_TITLE.test(p.title)) {
    const handle = handleName(p.title, url);
    if (handle) return handle;
  }
  const inText = personName(p.text.slice(0, 600));
  const address = letters(url);
  return inText && inText.split(/\s+/).every((w) => address.includes(letters(w))) ? inText : null;
}

export function personName(...texts) {
  const re = /(?<![\p{L}])([\p{Lu}][\p{Ll}'’-]{1,20})(?:\s+(?:[\p{Lu}]\.\s*)?([\p{Lu}][\p{Ll}'’-]{1,24})){1,2}(?![\p{L}])/gu;
  const caps = /(?<![\p{L}])[\p{Lu}]{2,20}(?:\s+[\p{Lu}]{2,24}){1,2}(?![\p{L}])/gu;
  for (const t of texts) {
    if (!t) continue;
    const first = t.split(/\s*[|·•—–:-]\s*/)[0].trim();
    if (CJK_NAME.test(first)) return first;
    for (const m of t.matchAll(re)) {
      const words = m[0].split(/\s+/).filter((w) => !/^[\p{Lu}]\.$/u.test(w));
      if (words.length >= 2 && words.every((w) => !PERSON_STOP.has(w.toLowerCase()))) return m[0];
    }
    const nameWord = (w) => !PERSON_STOP.has(w) && !CAPS_STOP.has(w) && techHits(w) === 0;
    for (const m of t.matchAll(caps)) {
      const words = m[0].split(/\s+/).map((w) => w.toLowerCase());
      // "SONG RUOHAN AI": three words in capitals where only the first two are a name.
      const name = words.every(nameWord) ? words : words.length === 3 && nameWord(words[0]) && nameWord(words[1]) ? words.slice(0, 2) : null;
      if (name) return name.map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
    }
  }
  return null;
}
const PORTFOLIO_WORDS =
  /(\b(portfolio|my (work|projects)|projects|about me|resume|résumé|curriculum vitae|cv|hire me|i'?m an?|hi,? i'?m|hello,? i'?m|software engineer|developer|engineer|designer|personal (web)?site|experience|skills|portafolio|portfólio|portifólio|desarrollador|desenvolvedor|développeur|entwickler|ingeniero|engenheiro|ingénieur|sviluppatore|programador|proyectos|projetos|projets|projekte|sobre m[ií]|à propos|über mich)\b|разработчик|портфолио|проекты|开发|工程师|作品|个人主页|エンジニア|ポートフォリオ|개발자|포트폴리오|مطور|مهندس|توسعه‌دهنده|برنامه‌نویس|geliştirici|yazılım|lập trình|pengembang|deweloper|programista|vývojář)/i;
// The README says the site was forked from, or built on, someone else's template or theme.
const README_TEMPLATE = new RegExp(
  [
    String.raw`forked from`,
    String.raw`\b(based on|built (on|with|using|from|upon)|using|uses|made (with|using|from)|created (with|from|using)|started (from|with)|derived from|adapted from|modified from|customi[sz]ed (from|version of)|powered by|credits?( goes)? to|thanks to|template by|theme by|design by)\s+(the |a |an |this |[\w@./-]+'s )?[^\n.]{0,60}?\b(portfolio |website |personal |jekyll |hugo |astro |next\.?js |gatsby |react |bootstrap |html5? |free )?(template|theme)\b`,
    String.raw`github\.com/(saadpasta/developerfolio|cobiwave/simplefolio|codewithsadee/vcard|adrianhajdin/project_3d_developer_portfolio|ashutosh1919/masterportfolio|ryanfitzgerald/devportfolio|rammcodes/dopefolio|bchiang7/v4|soumyajit4419/portfolio|academicpages|alshedivat/al-folio|mmistakes/minimal-mistakes|cotes2020/jekyll-theme-chirpy|wowchemy|hugoblox|daattali/beautiful-jekyll|gurusabarish/hugo-profile)`,
  ].join("|"),
  "gi"
);

/** The README's template or fork credit, or null (a dark/light theme or an issue template does not count). */
export function readmeTemplate(md) {
  if (!md) return null;
  const hit = [...String(md).matchAll(README_TEMPLATE)].map((m) => m[0]).find((s) => !/(dark|light|colou?r|site's|own|custom|my|toggle|switch|system|default|email|issue|pull request|pr) (template|theme)\b/i.test(s));
  return hit ? hit.toLowerCase().slice(0, 120) : null;
}

/** The template credits found on a page (the template author's own site is not a copy of it). */
export function templateMarkers(p, hosts) {
  const tmText = `${p.title} ${p.description} ${p.text.slice(-6000)} ${p.text.slice(0, 3000)}`;
  const footer = p.text.slice(-1500);
  const hostFlat = hosts.join(" ").replace(/[^a-z0-9 ]/g, "");
  return TEMPLATE_MARKERS.filter(([n, re]) => {
    const m = (FOOTER_ONLY.has(n) ? footer : tmText).match(re);
    if (!m) return false;
    const flat = m[0].toLowerCase().replace(/[^a-z0-9]/g, "");
    return !(flat.length > 5 && hostFlat.includes(flat));
  }).map(([n]) => n);
}

/**
 * Languages whose portfolio and role words the rule reads (PORTFOLIO_WORDS, scope.mjs TECH_FOREIGN):
 * a page in one of them is judged by its words like an English page. Any other language with a
 * person's name in the title goes to the owner instead (owner, 2026-12-13).
 */
export const READ_LANGUAGES = new Set(["en", "unknown", "es", "pt", "fr", "de", "it", "id", "tr", "vi", "pl", "cs", "ru", "zh", "ja", "ko", "ar", "non-latin"]);
const CHECKPOINT = /vercel security checkpoint|verifying your browser|just a moment|attention required|cf-chl|checking your browser|captcha/i;
const deadFor = (status) => (status === 401 || status === 403 || status === 429 ? "blocked" : "dead");

/**
 * The code checks on one page that answered: what is wrong with it, or
 * null when it may be a portfolio. Pure, for the tests.
 * @param {{ status: number, type: string, html: string, url: string, finalUrl: string, context?: any, readme?: string | null }} page
 */
export function judgePage({ status, type, html, url, finalUrl, context = null, readme = null }) {
  // A bot checkpoint (Vercel's, Cloudflare's) hides the page from any code: it goes to the owner, who can open it (owner, 2026-12-13).
  if ([403, 429, 503].includes(status) && CHECKPOINT.test(html.slice(0, 5000))) return { reason: null, checkpoint: true };
  if (status < 200 || status >= 300) return { reason: deadFor(status), detail: `http_${status >= 500 ? "5xx" : status}` };
  const finalHost = (() => {
    try {
      return new URL(finalUrl).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  })();
  if (PLATFORM_HOST.test(finalHost)) return { reason: "not_portfolio", detail: "redirects_to_platform" };
  if (!/html/i.test(type) && !/<html|<!doctype html/i.test(html.slice(0, 2000))) return { reason: "not_portfolio", detail: "not_html" };
  const p = parsePage(html, finalUrl);
  const all = `${p.title} ${p.description} ${p.text.slice(0, 20000)}`;
  if (PARKED.test(p.title) || (p.text.length < 400 && PARKED.test(p.text))) return { reason: "parked", detail: "parked_or_error_page" };
  const defaultTitle = !p.title || DEFAULT_TITLE.test(p.title.trim());
  const jsShell = p.text.length < 200 && /<script\b/i.test(html);
  if (p.text.length < 200 && !jsShell) return { reason: "empty", detail: "empty_page" };
  if (jsShell && defaultTitle) return { reason: "empty", detail: "default_title_js_shell" };
  if (defaultTitle && p.text.length < 800) return { reason: "empty", detail: "default_title_little_text" };
  // Demo text left in: an unfinished page, looked at again later like an empty one.
  if (LOREM.test(all)) return { reason: "empty", detail: "lorem_ipsum" };
  if (PLACEHOLDER.test(p.text.slice(0, 3000)) || PLACEHOLDER_HEAD.test(`${p.title} ${p.h1}`)) return { reason: "empty", detail: "placeholder_name" };
  const shown = `${p.title} ${p.description} ${p.text.slice(0, 5000)}`;
  // A designer's Behance or an editor's Vimeo counts like a developer's GitHub.
  const oldLink = p.linksGithub || p.linksLinkedin;
  const workLink = oldLink || p.workLinks.length > 0;
  const titlePerson = personName(p.title, p.ogTitle, p.h1);
  const oldWords = PORTFOLIO_WORDS.test(shown);
  // A page in a language whose words the rule cannot read, with a person's name in its title, goes to the owner instead (owner, 2026-12-13).
  const unreadLanguage = !oldWords && !WORK_WORDS.test(shown) && !(titlePerson && workLink) && Boolean(titlePerson) && !READ_LANGUAGES.has(pageLanguage({ lang: p.lang, title: p.title, description: p.description, text: p.text }));
  if (!oldWords && !WORK_WORDS.test(shown) && !(titlePerson && workLink) && !unreadLanguage) return { reason: "not_portfolio", detail: "no_portfolio_words" };
  const person = pageOwner(p, finalUrl);
  if (!person && !workLink) return { reason: "not_portfolio", detail: "no_person_signal" };
  // Which of the rules of 2026-12-13 let the page through, when the rules before them would not have
  // (the trial, docs/DISCOVERY.md): the wider work words, or a work link that is not GitHub or LinkedIn.
  const admittedBy = [];
  if (unreadLanguage) admittedBy.push("unread-language");
  else if (!oldWords && !(titlePerson && oldLink)) admittedBy.push(WORK_WORDS.test(shown) ? "wider-words" : "work-link");
  if (!person && !oldLink) admittedBy.push("work-link");
  return {
    reason: null,
    page: p,
    jsShell,
    person,
    unreadLanguage,
    admittedBy: [...new Set(admittedBy)],
    template: templateOf(p, { hosts: [new URL(url).hostname, finalHost], addresses: [url, finalUrl], readme, context }),
  };
}

/** Words that say a page is someone's portfolio, in any field of technical work (scope.mjs WORK_WORDS). */
export const looksLikePortfolio = (text) => PORTFOLIO_WORDS.test(String(text ?? "")) || WORK_WORDS.test(String(text ?? ""));

/**
 * The template a page was built from, as a short note, or null: a credit or
 * demo text on the page ("page:html5 up"), "template" in the address
 * ("address": a template's own demo, portfolio-template.someone.dev), the
 * repo README's fork or theme credit ("readme"), or "template" in the
 * repo's description or topics ("repo").
 */
export function templateOf(p, { hosts, addresses = [], readme = null, context = null }) {
  const markers = templateMarkers(p, hosts);
  if (markers.length) return `page:${markers[0]}`;
  if (addresses.some((a) => /template/i.test(String(a)))) return "address";
  if (readmeTemplate(readme)) return "readme";
  if (/\btemplate\b/i.test(`${context?.description ?? ""} ${(context?.topics ?? []).join(" ")}`)) return "repo";
  return null;
}

/** The evidence kept from a page that passed: small, and never more than grading needs. */
export function evidenceOf(p, { url, finalUrl, context = null, jsShell = false, template = null, person = null, admittedBy = [], unreadLanguage = false, rendered = false }) {
  return {
    ...(rendered ? { rendered: true } : {}),
    ...(unreadLanguage ? { unreadLanguage: true } : {}),
    url,
    finalUrl,
    person,
    contact: p.contact,
    textChars: p.text.length,
    admittedBy,
    lang: p.lang,
    englishVersion: p.englishVersion,
    template,
    workLinks: p.workLinks,
    title: p.title.slice(0, 200),
    description: p.description.slice(0, 300),
    headings: p.headings,
    text: p.text.slice(0, 1200),
    repoLinks: p.repoLinks,
    liveLinks: p.liveLinks,
    socials: p.socials,
    resume: p.resume,
    linksGithub: p.linksGithub,
    jsShell,
    ...(context?.description ? { repoDescription: context.description } : {}),
  };
}

/** Text shorter than this, from a plain fetch, may be a page still to be drawn by JavaScript (confidence.mjs MIN_TEXT_CHARS). */
export const BROWSER_BELOW_CHARS = 600;

/** What judgePage says of a page its word rules drop. */
const WORD_DROPS = ["no_portfolio_words", "no_person_signal"];

/**
 * Whether the word rules dropped a page on little more than its title: it has a script, and a plain fetch got
 * almost nothing to read of it (judgePage's own measure of an app shell).
 */
const droppedOnTitle = (j, html) => WORD_DROPS.includes(j.detail) && /<script\b/i.test(html) && clean(bodyOf(html)).length < 200;

/**
 * Whether a plain fetch's verdict should be checked in a real browser: an empty or thin page, or one built by
 * scripts, even when the word rules dropped it on its title (which only the page's `html` can tell).
 */
export function needsBrowser(j, html = "") {
  if (j.checkpoint) return false;
  if (droppedOnTitle(j, html)) return true;
  if (j.reason) return j.reason === "empty" && ["empty_page", "default_title_js_shell", "default_title_little_text"].includes(j.detail);
  return Boolean(j.jsShell) || j.page.text.length < BROWSER_BELOW_CHARS;
}

/** The evidence of a page a bot checkpoint hid: nothing but its address, for the owner to open. */
export function checkpointEvidence(url, finalUrl) {
  return { url, finalUrl, unreadable: "bot_checkpoint", person: null, contact: false, textChars: 0, admittedBy: [], lang: null, englishVersion: null, template: null, workLinks: [], title: "", description: "", headings: [], text: "", repoLinks: 0, liveLinks: 0, socials: [], resume: false, linksGithub: false, jsShell: false };
}

/** A page its scripts draw that no browser saw, or saw blank: dropped like an empty one, so it is looked at again later. */
const UNREAD = { status: "dropped", reason: "empty", detail: "script_page_unread" };

/**
 * What a real browser drew of a page, or null when it did not see it: none left for this run, an error, nothing it
 * could read, or a bot checkpoint in the page's place. The status is the first page's, so a checkpoint a script
 * led to is known by the words a visitor sees, with the capture's rule, which also asks for the page's links: a site
 * can have a captcha in its contact form. On a platform the address alone decides (judgePage).
 */
async function drawnPage(renderPage, url) {
  try {
    const r = await renderPage?.(url);
    if (!(r?.status >= 200 && r.status < 300 && r.html)) return null;
    const at = r.finalUrl || url;
    return isBotWallPage({ title: r.title, text: r.text, ...linksOf(r.html, at) }) && !PLATFORM_HOST.test(new URL(at).hostname) ? null : r;
  } catch {
    return null;
  }
}

/**
 * The address a page the browser drew is kept at. A script can put one in the browser's bar that the server does
 * not have (a router that shows /home at /): a visitor, the capture and the health check would get a 404 there. So
 * on the same host it counts only when the server answers at it, asked once and spelled as the row would store it;
 * else the plain fetch's address stays. A redirect to another host is taken as it is.
 * On github.io a path can be another site (known.mjs): when the server cannot say right now whether it has it, the
 * browser's address counts, or a page that leads to a site we know would come back as a new one.
 */
async function drawnAddress(plain, drawn, getPage) {
  const host = (url) => siteKeyOf(url).split("/")[0];
  if (host(drawn) !== host(plain)) return drawn;
  const to = normalizeCandidate(drawn);
  if (!to.ok || to.key === normalizeCandidate(plain).key) return plain;
  const unclear = siteScope(to.key) === siteScope(siteKeyOf(plain)) ? plain : drawn;
  try {
    const res = await getPage(to.url);
    await res.body?.cancel().catch(() => {});
    if (res.status === 429 || res.status >= 500) return unclear;
    return res.status >= 200 && res.status < 300 && normalizeCandidate(res.url || to.url).key === to.key ? drawn : plain;
  } catch {
    return unclear;
  }
}

/**
 * Fetches one candidate (robots.txt first) and runs the code checks.
 * @param {{ url: string, context?: any }} row
 * @param {{ fetchPage: typeof fetch, fetchText?: (url: string) => Promise<string | null> }} io fetchPage refuses private addresses (pipeline/net-guard-node.mjs guardedFetch)
 */
export async function checkPage(row, { fetchPage, fetchText = async () => null, renderPage = null }) {
  const headers = { "user-agent": USER_AGENT, "accept-language": "en;q=0.9,*;q=0.5" };
  const getPage = (url) => fetchPage(url, { headers: { ...headers, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" }, signal: AbortSignal.timeout(TIMEOUT) });
  const origin = new URL(row.url).origin;
  try {
    const r = await fetchPage(`${origin}/robots.txt`, { headers: { ...headers, accept: "text/plain,*/*" }, signal: AbortSignal.timeout(TIMEOUT) });
    const text = await readCapped(r, 200_000);
    if (r.status < 400 && !/<html/i.test(text.slice(0, 500)) && robotsBlocksRoot(text)) return { status: "dropped", reason: "blocked", detail: "robots_disallow" };
  } catch {
    /* no robots.txt: allowed */
  }
  let res;
  let html;
  try {
    res = await getPage(row.url);
    html = await readCapped(res, MAX_BYTES);
  } catch (e) {
    const msg = String(e?.cause?.code ?? e?.name ?? e?.message ?? e);
    // guardedFetch's own refusals say "blocked: <why>": a private address, a local name or an odd port is final;
    // a failed DNS lookup or a redirect loop is a dead site, looked at again later.
    const refused = String(e?.message ?? "").match(/^blocked: (.*)$/)?.[1];
    if (refused) {
      if (/redirect/.test(refused)) return { status: "dropped", reason: "dead", detail: "too_many_redirects" };
      if (/private|local|port|not a public|no host/i.test(refused)) return { status: "dropped", reason: "not_portfolio", detail: `refused:${refused.replace(/\s+/g, "_").slice(0, 30)}` };
      return { status: "dropped", reason: "dead", detail: "dns_not_found" };
    }
    const detail = /timeout/i.test(msg) ? "timeout" : /ENOTFOUND|EAI_AGAIN/.test(msg) ? "dns_not_found" : "fetch_error";
    return { status: "dropped", reason: "dead", detail };
  }
  let finalUrl = res.url || row.url;
  const readme = row.context?.repo ? await fetchText(`https://raw.githubusercontent.com/${row.context.repo}/HEAD/README.md`).catch(() => null) : null;
  let j = judgePage({ status: res.status, type: res.headers.get("content-type") ?? "", html, url: row.url, finalUrl, context: row.context, readme });
  // A page built by JavaScript shows a plain fetch little but its title: look once more in a real browser
  // (the nightly capture's renderer), the way a visitor sees it, and judge what it draws.
  let rendered = false;
  if (res.status >= 200 && res.status < 300 && needsBrowser(j, html)) {
    const r = await drawnPage(renderPage, finalUrl);
    if (r) {
      finalUrl = await drawnAddress(finalUrl, r.finalUrl || finalUrl, getPage);
      j = judgePage({ status: r.status, type: "text/html", html: r.html, url: row.url, finalUrl, context: row.context, readme });
      // Drawn blank (its script or its data failed today), it is as good as not seen.
      rendered = clean(bodyOf(r.html)) !== "";
    }
    // The word rules had only its title to go by, and that must not drop it for good.
    if (!rendered && WORD_DROPS.includes(j.detail)) return UNREAD;
    // Any other page the browser did not see: the plain fetch's verdict stands.
  }
  if (j.reason) return { status: "dropped", reason: j.reason, detail: j.detail };
  if (j.checkpoint) return { status: "passed", finalKey: siteKeyOf(finalUrl), finalUrl, evidence: checkpointEvidence(row.url, finalUrl) };
  const evidence = evidenceOf(j.page, { url: row.url, finalUrl, context: row.context, jsShell: j.jsShell, template: j.template, person: j.person, admittedBy: j.admittedBy, unreadLanguage: j.unreadLanguage, rendered });
  // The topic filter comes next (run.mjs judgeRow) and would drop it for good, on its title again.
  if (j.jsShell && !rendered && !filterPage(evidence).keep) return UNREAD;
  return { status: "passed", finalKey: siteKeyOf(finalUrl), finalUrl, evidence };
}
