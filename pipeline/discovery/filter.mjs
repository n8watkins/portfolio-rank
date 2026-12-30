// The language and topic filter of the discovery pipeline (docs/DISCOVERY.md),
// first ported from the pilot's filter.py, then widened by the owner's rules
// of 2026-12-13: keep personal portfolios of anyone whose work is technical
// and has a digital footprint they are responsible for (software, design,
// product and project management, video editing, motion and 3D, data, QA:
// scope.mjs), in any language. Blog-only sites are left out. Free and
// instant, so only what passes waits for grading.
//
// Not English is a note, not a drop: the page's language is kept, with
// whether it links to an English version (check.mjs parsePage
// englishVersion). A template is a note too (check.mjs).
//
// Language: the page's own words decide when they are clear; the
// <html lang> attribute (the pilot's suggested first signal) decides when
// they are not, and confirms a foreign page whose words lean foreign.
// Templates often leave lang="en" on a translated page, so a clear foreign
// text wins over lang="en".
import { fieldOf, techHits } from "./scope.mjs";

const W = (s) => new Set(s.split(/\s+/));
const EN = W("the and to of my i a in is with for on that this you are am have i'm i've about projects work contact experience skills built building love passionate based currently");
const FOREIGN = {
  es: W("el los las una para con por que del sobre mis proyectos soy desarrollador experiencia contacto ayuda empresas necesidades portafolio mí desarrolladora"),
  pt: W("os uma para com por que do da sobre meus projetos sou desenvolvedor experiência contato em é um focado laboratório portfólio desenvolvedora"),
  fr: W("les des une pour avec par que sur mes projets suis développeur expérience et je"),
  de: W("und der die das ein eine mit für von über meine projekte ich bin entwickler erfahrung kontakt"),
  id: W("dan yang saya untuk dengan dari proyek pengalaman"),
};
const NONLATIN = /[Ͱ-ϿЀ-ӿ֐-ۿऀ-෿฀-໿ᄀ-ᇿ぀-ヿ㄰-㆏一-鿿가-힯]/g;

const TITLE_PRODUCT = /\b(free|tool|checker|analy[sz]er|templates?|design assets|marketplace|agency|coaching|studio os|lab|fleet management|create the best|builder|platform|sale)\b/i;
const PLACEHOLDER = /(street address|your name|lorem ipsum|city, state, zip|your custom text)/i;
/** Words only a product's own page says about itself. */
export const PRODUCT_PAGE = /\b(icon (?:library|toolkit)|used by (?:over |more than )?(?:millions|thousands|[\d.,]+\s?[km]?\+?) (?:of )?(?:developers|designers|teams|companies|users|people|creators)|(?:premium |free |portfolio )?templates for (?:creatives|developers|designers|photographers|everyone)|(?:premium|customi[sz]able) (?:portfolio )?templates|start your free trial)\b/i;

export const NOT_PORTFOLIO = [
  [
    "product",
    /\b(pricing|free trial|sign up free|get started free|book a demo|our (team|clients|services|platform|product)|we (help|build|are a)|agency|saas|customers|request a demo|nuestros (servicios|clientes)|nossos (serviços|clientes)|nuestro equipo|nossa equipe|pedir (propuesta|presupuesto|or[çc]amento)|solicitar (presupuesto|or[çc]amento)|or[çc]amento gr[aá]tis|presupuesto gratis|agencia|agência|unsere leistungen|nos services|nos clients|i nostri servizi)\b/i,
  ],
  ["docs", /\b(documentation|docs|api reference|reference manual|getting started guide|changelog)\b/i],
  ["investing", /\b(stocks?|trading|investor|investment|crypto ?portfolio|asset allocation|dividends?)\b/i],
];
// A title with a person's role is a portfolio even when it says "studio" or "lab".
const TITLE_PERSON_ROLE = /\b(portfolio|developer|engineer|designer|editor|animator|artist|manager|analyst|marketer|administrator|strategist)\b/i;
// Work that is not technical: kept out unless the page also names technical work.
const NOT_TECHNICAL = /\b(photographer|photography|wedding|tattoo|makeup|painter|fashion|model portfolio|architecture firm|interior design|real estate|lawyer|attorney|dentist)\b/i;
// A blog on its own is not a portfolio (owner, 2026-12-13): a blog title on a page that shows no work.
export const BLOG_TITLE = /\b(blog|newsletter|digital garden|my notes|til|writings?|articles?|musings|thoughts)\b/i;
export const SHOWS_WORK = /\b(portfolio|projects?|my work|case stud(y|ies)|hire me|resume|résumé|cv|experience|showreel|reel)\b/i;
const HARDWARE = /\b(embedded|firmware|hardware|fpga|pcb|robotics|electronics)\b/i;
const SOFTWARE = /\b(software|web|full[- ]?stack|front[- ]?end|back[- ]?end)\b/i;

/** The language of a text by its words: "en", a FOREIGN key, "non-latin" or "unknown"; with the English and best foreign word counts. */
export function textLanguage(t) {
  if (!String(t).trim()) return { lang: "unknown", en: 0, foreign: 0 };
  const letters = String(t).match(/\p{L}/gu) ?? [];
  if (letters.length && (String(t).match(NONLATIN) ?? []).length / letters.length > 0.2) return { lang: "non-latin", en: 0, foreign: letters.length };
  const words = String(t).toLowerCase().match(/[a-zà-ÿ']+/g) ?? [];
  const en = words.filter((w) => EN.has(w)).length;
  let best = "en";
  let score = 0;
  for (const [k, set] of Object.entries(FOREIGN)) {
    const n = words.filter((w) => set.has(w)).length;
    if (n > score) [best, score] = [k, n];
  }
  if ((score >= 3 && score > en) || (score >= 2 && en <= 1)) return { lang: best, en, foreign: score };
  return { lang: en > 0 ? "en" : "unknown", en, foreign: score };
}

/** The page's language: its words when they are clear, else its <html lang>. */
export function pageLanguage({ lang = null, title = "", description = "", text = "" }) {
  const t = textLanguage(`${title} ${description} ${String(text).slice(0, 1200)}`);
  if (t.lang !== "en" && t.lang !== "unknown") return t.lang;
  const attr = lang ? String(lang).toLowerCase().slice(0, 2) : null;
  // A non-English lang attribute wins unless the words are clearly English.
  if (attr && attr !== "en" && !(t.lang === "en" && t.en >= 5 && t.foreign === 0)) return attr;
  return t.lang === "unknown" && attr ? attr : t.lang === "unknown" ? "unknown" : "en";
}

/**
 * The notes kept with a page that passes, for whoever looks at it next:
 * its language when it is not English, with whether it links to an English
 * version, and the template it was built from (check.mjs).
 * @param {{ lang?: string | null, title?: string, description?: string, text?: string, englishVersion?: string | null, template?: string | null }} e
 * @returns {{ language?: string, englishVersion?: string | null, template?: string }}
 */
export function notesOf(e) {
  const out = {};
  const lang = pageLanguage(e);
  if (lang !== "en" && lang !== "unknown") Object.assign(out, { language: lang, englishVersion: e.englishVersion ?? null });
  if (e.template) out.template = e.template;
  return out;
}

/** Coarse labels of a row's notes, for the run summary: template, not_english, and no_english_version among those. */
export function noteLabels(notes) {
  const out = [];
  if (notes?.template) out.push("template");
  if (notes?.language) out.push("not_english", ...(notes.englishVersion ? [] : ["no_english_version"]));
  return out;
}

/**
 * The filter's verdict on a page's evidence (pipeline/discovery/check.mjs
 * evidenceOf): { keep: true, priority, field, notes, trialRules } or
 * { keep: false, reason, detail }. Reasons are the seen-set's codes:
 * not_portfolio (final), or empty for a page whose text is still the
 * placeholder (looked at again later: it may get finished).
 * @param {{ lang?: string | null, title?: string, description?: string, text?: string, person?: string | null, nameUnsure?: boolean, linksGithub?: boolean, workLinks?: string[], repoDescription?: string, englishVersion?: string | null, template?: string | null }} e
 */
export function filterPage(e) {
  const t = `${e.title ?? ""} ${e.description ?? ""} ${String(e.text ?? "").slice(0, 300)}`;
  const full = `${t} ${e.repoDescription ?? ""}`;
  const hits = techHits(full);
  const title = String(e.title ?? "");
  // A link to where the work lives counts as a sign of it: GitHub for code, Behance, Vimeo and the like for the rest.
  const workLink = Boolean(e.linksGithub) || (e.workLinks ?? []).length > 0;
  // A page a bot checkpoint hid: nothing to read, so it goes to the owner as it is (confidence.mjs).
  if (e.unreadable) return { keep: true, priority: "normal", field: "other", notes: { unreadable: e.unreadable }, trialRules: [] };
  // Someone is named, even if it is not sure who the owner is (check.mjs evidenceOf): the owner of the list decides that.
  const someone = Boolean(e.person || e.nameUnsure);
  // A person's page that shows work is not a docs or product site because its menu says "Documentation".
  const personal = someone && SHOWS_WORK.test(t);
  if (PLACEHOLDER.test(t)) return { keep: false, reason: "empty", detail: "placeholder_text" };
  if (TITLE_PRODUCT.test(title) && !TITLE_PERSON_ROLE.test(title)) return { keep: false, reason: "not_portfolio", detail: "product" };
  // A product's own page (an icon library, a template shop, a tool "used by millions") is dropped,
  // whatever name its title reads as, unless that title names a person's role.
  if (PRODUCT_PAGE.test(t.slice(0, 1500)) && !(someone && techHits(String(e.title ?? "")) > 0)) return { keep: false, reason: "not_portfolio", detail: "product_page" };
  // A company, lab or agency page with no person's name is not anyone's portfolio, however technical.
  if (!someone && NOT_PORTFOLIO[0][1].test(t)) return { keep: false, reason: "not_portfolio", detail: "company_no_person" };
  for (const [name, rx] of NOT_PORTFOLIO) if (rx.test(t) && hits < 3 && !(name === "docs" && personal)) return { keep: false, reason: "not_portfolio", detail: name };
  if (BLOG_TITLE.test(title) && !SHOWS_WORK.test(t)) return { keep: false, reason: "not_portfolio", detail: "blog_only" };
  // A page in a language the rule cannot read is not dropped for words it cannot see: it goes to the owner.
  if (NOT_TECHNICAL.test(t) && hits === 0 && !e.unreadLanguage) return { keep: false, reason: "not_portfolio", detail: "not_technical" };
  if (hits === 0 && !workLink && !e.unreadLanguage) return { keep: false, reason: "not_portfolio", detail: "no_tech_signal" };
  const field = fieldOf(full) ?? (e.linksGithub ? "software" : "other");
  const admitted = [...(e.admittedBy ?? []), ...(hits === 0 && !e.linksGithub ? ["work-link"] : [])];
  return {
    keep: true,
    priority: HARDWARE.test(t) && !SOFTWARE.test(t) ? "low" : "normal",
    field,
    notes: notesOf(e),
    trialRules: trialRules(field, admitted),
  };
}

/** The trial of the rules of 2026-12-13 (owner: "a trial for the data that we can clean up later"). */
export { TRIAL } from "../../lib/discovery/sites.mjs";

/**
 * Which of the new rules a kept site needed, or [] when the rules before
 * 2026-12-13 would have kept it too (owner, 2026-12-13: the wider field and
 * the "no GitHub" change are a trial to compare and clean up later):
 *   field:<name>   its field is not software (design, management, video,
 *                  motion_3d, data, qa, marketing, other);
 *   work-link      it got through on a work link (Behance, Vimeo, ...) with
 *                  no GitHub or LinkedIn;
 *   wider-words    the page showed it is a portfolio only in the new work
 *                  words (showreel, case studies, a role like video editor);
 *   unread-language  in a language the rule cannot read, kept on a person's
 *                  name in its title, for the owner to decide.
 * Not English and a template are notes, never trial reasons: the owner made
 * them notes outright, not a trial.
 * @param {string} field
 * @param {string[]} admitted the check's and filter's admittedBy
 */
export function trialRules(field, admitted = []) {
  const rules = [];
  if (field && field !== "software") rules.push(`field:${field}`);
  for (const a of ["work-link", "wider-words", "unread-language"]) if (admitted.includes(a)) rules.push(a);
  return rules;
}
