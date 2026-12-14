// What counts as "technical work" for discovery (owner, 2026-12-13): anything
// technical with a digital footprint the person is responsible for. Software
// first, and also design, product and project management, video editing,
// motion and 3D, data, QA and the like. Blogs on their own do not count.
//
// One vocabulary, shared by the code checks (check.mjs: is this a
// portfolio?), the filter (filter.mjs: is the work technical, and which
// field?) and the pilot import (scripts/discovery-import.mjs), so a rule is
// changed in one place.

// Software, and the design and data words the pipeline always took.
const SOFTWARE =
  String.raw`software|developer|develop(?:ing|ment)|engineer(?:ing)?|programmer|coder|coding|full[- ]?stack|front[- ]?end|back[- ]?end|web ?dev|devops|sre|machine learning|ml engineer|data engineer|ai engineer|head of ai|ai lead|creative technologist|agentic|ai agents?|llms?|large language models?|generative ai|genai|prompt engineer\w*|langchain|ai automation|mobile dev|ios|android|react|next\.?js|vue|angular|svelte|node\.?js|typescript|javascript|python|java|golang|rust|c\+\+|c#|\.net|kotlin|swift|django|flask|rails|laravel|php|kubernetes|docker|aws|api|open[- ]source|computer science|cs student|github|cyber ?security|security engineer|game dev\w*|it support|it generalist|technical support|support engineer|sysadmin|system administrator|systems administrator|it administrator|network administrator|it specialist|help ?desk|endpoint management|intune|cloud|embedded|firmware|hardware|fpga|robotics`;

/** Each field of technical work and its words, most specific first (the first that matches names the field). */
export const FIELDS = [
  ["video", String.raw`video edit\w*|film edit\w*|video production|premiere( pro)?|davinci( resolve)?|final cut|colou?r grad\w*|colorist|cinematograph\w*|filmmak\w*|videograph\w*|showreel|demo reel|youtube editor`],
  ["motion_3d", String.raw`motion design\w*|motion graphics|animator|animation|after effects|3d (?:artist|model\w*|design\w*|anim\w*|generalist)|blender|cinema ?4d|maya|houdini|vfx|unreal|unity|technical artist`],
  ["management", String.raw`project manag\w*|product manag\w*|program manag\w*|product owner|scrum( master)?|agile|pmp|delivery lead|technical program`],
  ["design", String.raw`designer|ux|ui|product design|figma|interaction design|web design|graphic design|visual design|brand design|design system\w*|webflow|framer`],
  ["data", String.raw`data scien\w*|data analy\w*|analyst|business intelligence|power bi|tableau|sql|statistic\w*`],
  ["qa", String.raw`qa|quality assurance|test(?:ing)? engineer|test automation|sdet|automation tester`],
  // Marketing as technical work with a digital footprint (owner, 2026-12-13: a digital marketer's portfolio counts; a trial field).
  ["marketing", String.raw`digital market\w*|growth market\w*|performance market\w*|marketer|seo|ppc|paid (?:media|ads|social)|google ads|meta ads|conversion rate optimi[sz]ation|marketing automation|email marketing|content strateg\w*|social media market\w*|growth strateg\w*|growth hack\w*`],
  // Engineering beyond software: mechanical, electrical, civil, mechatronics and the like (owner, 2026-12-13: "honestly include it"; a trial field).
  ["engineering", String.raw`mechanical engineer\w*|electrical engineer\w*|civil engineer\w*|structural engineer\w*|industrial (?:systems )?engineer\w*|manufacturing engineer\w*|aerospace engineer\w*|chemical engineer\w*|mechatronic\w*|electronics engineer\w*|pcb design|cad|solidworks|autocad|fusion 360|catia|ansys|matlab|semiconductor\w*`],
  ["other", String.raw`technical writ\w*|network engineer\w*|it professional|sound design\w*|audio engineer\w*|music produc\w*|game design\w*|level design\w*|no[- ]code|automation`],
  ["software", SOFTWARE],
];

/** Every technical word, Latin script, as one global regex (count with .match). */
export const TECH = new RegExp(String.raw`\b(${FIELDS.map(([, w]) => w).join("|")})\b`, "gi");

/** Role words in other languages: a non-English page is kept (owner, 2026-12-13), so its own words count. */
export const TECH_FOREIGN =
  /(\b(desarrollador(a)?|desenvolvedor(a)?|développeu(r|se)|entwickler(in)?|ingeniero|engenheiro|ingénieur|sviluppatore|programador(a)?|programista|deweloper|geliştirici|yazılım|lập trình|pengembang|vývojář|diseñador(a)?|designer gráfico|editor de v[ií]deo|monteur|chef de projet|gerente de proyectos|projektmanager)\b|разработчик|программист|дизайнер|开发|開發|開発|工程师|工程師|设计师|設計師|エンジニア|プログラマー|デザイナー|개발자|디자이너|مطور|مهندس)/gi;

/** How many technical words a text has, in any language. */
export function techHits(text) {
  const t = String(text ?? "");
  return (t.match(TECH) ?? []).length + (t.match(TECH_FOREIGN) ?? []).length;
}

const FIELD_RES = FIELDS.map(([name, words]) => [name, new RegExp(String.raw`\b(${words})\b`, "gi")]);
const TECH_FOREIGN_ONE = new RegExp(TECH_FOREIGN.source, "i");

/**
 * The field of the work a text describes: the FIELDS entry with the most
 * words in it (a tie goes to the one listed first); for a page whose only
 * role words are in another language, "design" for a designer and
 * "software" otherwise; or null.
 */
export function fieldOf(text) {
  const t = String(text ?? "");
  let best = null;
  let most = 0;
  for (const [name, re] of FIELD_RES) {
    const n = (t.match(re) ?? []).length;
    if (n > most) [best, most] = [name, n];
  }
  if (best) return best;
  if (DESIGN_FOREIGN.test(t)) return "design";
  return TECH_FOREIGN_ONE.test(t) ? "software" : null;
}

/** The designer words among TECH_FOREIGN, so a designer's page in another language gets its field. */
const DESIGN_FOREIGN = /(diseñador|designer gráfico|дизайнер|设计师|設計師|デザイナー|디자이너)/i;

/**
 * Sites where people show technical work that is not code: a video editor's
 * Vimeo, a designer's Behance, a 3D artist's ArtStation. A link to one counts
 * like a GitHub link does for a developer, so nobody is marked down for not
 * having GitHub.
 */
export const WORK_PLATFORMS = ["behance", "dribbble", "vimeo", "youtube", "artstation", "sketchfab", "kaggle", "imdb", "figma"];

/** Words that say a page shows someone's work (beyond the words of check.mjs PORTFOLIO_WORDS). */
export const WORK_WORDS = new RegExp(String.raw`\b(${FIELDS.filter(([name]) => name !== "software").map(([, w]) => w).join("|")}|showreel|reel|case stud(?:y|ies)|my work|selected work)\b`, "i");
