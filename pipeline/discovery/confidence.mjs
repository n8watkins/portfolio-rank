// Is a kept site clearly a portfolio? The code-only rule that decides how a
// site discovery found joins the list (owner, 2026-12-13: "discovery should
// just be automatic unless there's a question that it's a portfolio ...
// then it goes to me for review"). No AI decides.
//
// A site that is clearly a portfolio is listed by itself (at most
// AUTO_LIST_PER_DAY a day, in the order pipeline/discovery/list.mjs says),
// measured nightly like every listed site and starts from its code score.
// Anything with a question goes to the owner's review queue (/admin/review)
// with the reasons it was unsure.
import { techHits } from "./scope.mjs";
import { BLOG_TITLE, NOT_PORTFOLIO } from "./filter.mjs";

/** Sites listed by the rule a day. The nightly capture takes new sites before its 150 re-captures, and the speed check warms 400 a day; 150 more a day lists the pilot's clear sites in about two and a half weeks (owner, 2026-12-13). */
export const AUTO_LIST_PER_DAY = 150;
/** The source whose sites are checked (owner, 2026-12-24) and listed (owner, 2026-12-28) after every other's: is-a.dev's thousands of names arrive at once. */
export const LAST_SOURCE = "is-a-dev";
/**
 * Whether the rule may list sites on its own. Paused (owner, 2026-12-21): it took menu words for
 * people's names and listed products and templates. While false, the sites it cleared wait as
 * `approved`; the ones the owner confirms on /admin/review are still listed.
 */
export const AUTO_LISTING = false;
/** Discovery rows waiting for the owner on /admin/review at once: more wait in discovery until he has decided some. */
export const REVIEW_WAITING_MAX = 25;
/** Fewer characters of page text than this is a thin page. */
export const MIN_TEXT_CHARS = 600;
/** Role or technical words a page needs to say what the person does. */
export const MIN_ROLE_WORDS = 1;
/** Project, demo or work links a page needs to show work, when no heading names it. */
export const MIN_WORK_LINKS = 1;

const WORK_HEADING = /\b(projects?|portfolio|work|case stud(y|ies)|showreel|reel|selected|experience|publications|demos?)\b/i;
/** Work, projects or examples in the common languages other than English, in a heading or the menu. */
const WORK_FOREIGN = /(\b(proyectos|projetos|projets|projekte|progetti|projeler|projekty|dự án|proyek|beispiele|referenzen|arbeiten|trabajos|trabalhos|réalisations|portafolio|portfólio|portfolio)\b|项目|項目|作品|專案|プロジェクト|프로젝트|포트폴리오|проекты|работы|مشاريع|پروژه‌ها|نمونه‌کارها)/i;
/** Work in the menu at the top of the page: "Projects", "Works", or a "Work" item beside other menu items. */
const WORK_MENU = /\b(projects|works|portfolio|case studies|selected work)\b/i;
const WORK_MENU_ITEM = /(?:^|\s)Work\s+[A-Z]/;
/** A title that calls the page a person's portfolio or freelance work: freelancer words ("clients", "let's work together") don't make it a company. */
/** One project's page, a case study or an example inside a site, not the portfolio itself: /projects/orion, /case-studies/x. */
const PROJECT_PATH = /\/(projects?|projetos|proyectos|works?|case-stud(y|ies)|concepts?|examples?|demos?|tools?|blog|posts?|articles?)\/[^/]+/i;
/** A demo or a template shown as if it were someone's page: "demo" or "sample" in the address, or the page says so. */
const DEMO_ADDRESS = /(^|[^a-z])(demo|sample|template)([^a-z]|$)|sample[a-z]*portfolio/i;
const DEMO_TEXT = /\b(fictional (demo|person|portfolio)|(use|get|buy) this template|(portfolio|website) template|demo artwork|placeholder (content|text))\b/i;
/** A school, a shop or a company in the title or description: an organisation's site, whatever name the title reads as. */
const ORGANISATION = /\b(training (institute|company)|academy (for|of)|we connect|marketplace|open[- ]source cms|framework for|for (startups|small businesses|local businesses|professional service firms)|web design studio|(software|web|app) development (company|studio)|(brand|design|creative)[\w ,&]* studio)\b/i;
const PERSONAL_TITLE = /\b(portfolio|freelance|freelancer)\b/i;

const pathOf = (url) => {
  try {
    return new URL(String(url)).pathname;
  } catch {
    return "";
  }
};

/**
 * The signals the rule weighs, from a kept page's evidence (check.mjs
 * evidenceOf) and the filter's verdict (filter.mjs filterPage).
 * @param {any} e evidence
 * @param {{ field?: string }} [f]
 */
export function signalsOf(e, f = {}) {
  const t = `${e.title ?? ""} ${e.description ?? ""} ${e.text ?? ""}`;
  const head = `${e.title ?? ""} ${e.description ?? ""} ${String(e.text ?? "").slice(0, 300)}`;
  const links = Number(e.repoLinks ?? 0) + Number(e.liveLinks ?? 0) + (e.workLinks ?? []).length;
  return {
    unreadable: Boolean(e.unreadable),
    unreadLanguage: Boolean(e.unreadLanguage),
    person: Boolean(e.person),
    role: techHits(t) >= MIN_ROLE_WORDS,
    work:
      links >= MIN_WORK_LINKS ||
      (e.headings ?? []).some((h) => WORK_HEADING.test(h) || WORK_FOREIGN.test(h)) ||
      WORK_FOREIGN.test(String(e.text ?? "").slice(0, 400)) ||
      WORK_MENU.test(String(e.text ?? "").slice(0, 400)) ||
      WORK_MENU_ITEM.test(String(e.text ?? "").slice(0, 400)) ||
      Boolean(e.resume),
    contact: Boolean(e.contact),
    product: NOT_PORTFOLIO.some(([name, rx]) => name !== "docs" && rx.test(head)) && !(e.person && PERSONAL_TITLE.test(String(e.title ?? ""))),
    blog: BLOG_TITLE.test(String(e.title ?? "")),
    organisation: ORGANISATION.test(`${e.title ?? ""} ${e.description ?? ""}`) && !PERSONAL_TITLE.test(String(e.title ?? "")),
    project: PROJECT_PATH.test(pathOf(e.finalUrl ?? e.url)),
    demo: e.template === "address" || DEMO_ADDRESS.test(String(e.finalUrl ?? e.url ?? "")) || DEMO_TEXT.test(`${head} ${String(e.text ?? "").slice(0, 600)}`),
    unclearField: (f.field ?? "other") === "other",
    thin: Number(e.textChars ?? String(e.text ?? "").length) < MIN_TEXT_CHARS || Boolean(e.jsShell),
  };
}

/** Why the rule was unsure, one code each, in the order the owner reads them. */
export const UNSURE = {
  unreadable: "discovery could not read the page (a bot checkpoint): open it to judge",
  unreadLanguage: "in a language the rule cannot read",
  person: "no person's name",
  role: "no role or technical words",
  work: "no projects or work shown",
  contact: "no way to contact",
  product: "product or company words",
  blog: "a blog title",
  organisation: "a company's or a school's words",
  project: "one project's page, not the portfolio itself",
  demo: "a demo or a template's own page",
  unclearField: "unclear field of work",
  thin: "very thin page",
};

/**
 * The rule: clearly a portfolio when it has a person, a role, shown work and
 * a way to contact, and no product, blog, demo, unclear-field or thin-page
 * signal. Returns { auto, why } with `why` the UNSURE codes that failed.
 * @param {ReturnType<typeof signalsOf>} s
 */
export function confidence(s) {
  // A page code could not read says nothing about its person, role, work or contact: its only reason is that.
  if (s.unreadable) return { auto: false, why: ["unreadable"] };
  const why = [];
  for (const k of ["person", "role", "work", "contact"]) if (!s[k]) why.push(k);
  if (s.unreadLanguage) why.push("unreadLanguage");
  for (const k of ["product", "organisation", "blog", "project", "demo", "unclearField", "thin"]) if (s[k]) why.push(k);
  return { auto: why.length === 0, why };
}

/** The reasons as the owner reads them on /admin/review. */
export const unsureText = (why) => why.map((k) => UNSURE[k] ?? k).join("; ");
