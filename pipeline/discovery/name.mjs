// Whose page is it? The name discovery reads from a page's title, main heading and first words
// (docs/DISCOVERY.md). It becomes the name on the list entry when a site is approved.
import { techHits } from "./scope.mjs";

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
