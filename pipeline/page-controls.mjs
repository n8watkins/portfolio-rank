// One pass over a page's HTML (the browser-rendered DOM for single-page apps,
// or a plain fetch's HTML in the Worker's quick grade) that reads what the
// facts (./facts.mjs) and the portfolio signals (./signals.mjs) need: every
// link, every control a visitor clicks that is not a plain link, the visible
// text, the title and h1 text, and the attribute values they look in.
//
// Controls are buttons, links without an href, elements with role="button"
// (or link, menuitem, tab), elements with an onclick attribute, and input
// buttons. A "View Resume" button that opens a PDF from script, a GitHub icon
// button, a "Contact" button that scrolls to the form: a person counts them,
// so the facts and signals count them too (facts audit, 2026-11-21:
// scripts/experiments/facts-audit/).
//
// The scanner reads tags the way a browser does (a quote starts a value only
// right after "=", so a stray quote in a name or an unquoted value is kept,
// and a ">" inside a quoted class such as "[&>svg]:size-4" does not end the
// tag), never backtracks, and gives up on a tag at the next "<" or at a quote
// that is never closed. Every character is read a bounded number of times,
// so time is linear in the input: the quick grade runs this on up to 1.5 MB
// from any address a visitor submits.

/** Longest control text read for words: buttons and menu items, not cards of prose. */
export const LABEL_MAX = 60;
/** Characters of text kept per link or control. */
const TEXT_CAP = 300;
/** How far up the open elements a closing tag looks for its match. */
const CLOSE_SEARCH = 64;

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW = { script: /<\/script/gi, style: /<\/style/gi };
const CONTROL_ROLES = new Set(["button", "link", "menuitem", "tab"]);
// Attributes whose value is a URL a control may open: for the GitHub fact only.
const URL_ATTRS = new Set(["data-href", "data-url", "data-link", "formaction"]);
// An element whose id, class or aria-label says it holds projects ("projects", "project-card", "portfolio",
// "my-work", "selected-work", "work-samples", "case-study", "showcase"), and a heading that names them
// ("Projects", "Selected work", "Things I've built"). A bare singular "work" in a class or id is not one:
// "work-section" (Work Experiences, nuwanjaliyagoda.com), "work-connections" (partners, sujanbhatta.tech) and
// "work-item" (employers, reaganhsu.com) are timelines and logo walls. The plural "works" is: "ul.works" is
// kentom.co.ke's list of its products.
//
// Words are matched whole with Unicode letter boundaries ("\b" does not work around "проекты" or "项目").
// Strong words name projects outright and win over a not-projects word ("Projects & experience"); weak words
// ("Featured", "Apps", "Lab", "Open source") count only when no not-projects word is there ("Featured clients",
// "Featured in", "Open source contributions" are not projects).
// Chinese, Japanese and Korean words are written without spaces ("我的项目"), so they match anywhere.
const whole = (alternatives, anywhere = "") =>
  new RegExp(String.raw`(?<!\p{L})(?:${alternatives})(?!\p{L})${anywhere ? `|${anywhere}` : ""}`, "iu");
// The "projects" family: the word itself in each language. Only these make an h1 a section's title (close()).
const PROJECTS_FAMILY = String.raw`projects?|projets|proyectos|projekte|projetos|progetti|projecten|projekty|projeler|projelerim|proyek|проекты|проекти`;
// A heading that says the person built, made, created, shipped or founded things, or worked on them (madeIt):
// "Things I built", "What have I built?", "What I've been building", "Things I've worked on", "Stuff I've made",
// "Companies I founded", "Products and platforms I built". The verb needs a made-things word for its object
// (MADE_THINGS) and none of MADE_NOT ("What I've worked on at Google", "Teams we built", "I'm working on my
// master's degree", "We are building the future of fintech", "Places I've made coffee"). A present tense
// ("building", "working on") is a weak word unless the heading asks "What I'm building". Not "I worked at".
const MADE_PAST = new RegExp(
  String.raw`(?<!\p{L})(?:(?:i|we)(?:\s*(?:'|’)\s*ve|\s+have)?(?:\s+been)?\s+(?:built|made|created|shipped|founded|launched|worked on)|(?:have|did)\s+(?:i|we)\s+(?:built|build|made|make|created|create|shipped|ship))(?!\p{L})`,
  "iu"
);
const MADE_NOW = new RegExp(String.raw`(?<!\p{L})(?:i|we)(?:\s*(?:'|’)\s*(?:ve|m|re)|\s+have|\s+am|\s+are)?(?:\s+been)?\s+(?:building|making|creating|shipping|working on)(?!\p{L})`, "iu");
const MADE_THINGS = new RegExp(
  String.raw`(?<!\p{L})(?:things|stuff|what|projects?|apps?|products?|tools?|sites?|websites?|companies|startups?|platforms?|integrations?|work|games?|librar(?:y|ies)|plugins?|extensions?|systems?|models?|agents?|bots?|solutions?|services?)(?!\p{L})`,
  "iu"
);
const MADE_NOT = /\bat\s+\p{Lu}|\b(?:this|my) (?:site|website|portfolio|blog)\b|\bmy (?:degree|master|masters|master's|thesis|phd|bachelor)|\bthe future\b|\bteams?\b|\bcoffee\b|\bcareer\b/iu;
/** "strong", "weak" or null: what a heading that says the person made things is worth (see MADE_PAST). */
function madeIt(words) {
  if (!MADE_THINGS.test(words) || MADE_NOT.test(words)) return null;
  if (MADE_PAST.test(words)) return "strong";
  if (MADE_NOW.test(words)) return /^\W*what\b/i.test(words) ? "strong" : "weak";
  return null;
}
// "Projects" and "work" as portfolios say it in Spanish, Portuguese, German, Italian, French, Dutch, Turkish and
// Indonesian: "Réalisations" (www.aalexis.fr), "Trabalhos", "Meine Arbeiten", "Lavori", "Mijn werk", "Çalışmalarım",
// "Karya".
const STRONG_ATTR_WORDS = String.raw`${PROJECTS_FAMILY}|portfolio|portafolio|portf[oó]lio|case\s*stud(?:y|ies)|showcase|my creations|client work|freelance (?:work|projects)|trabajos|travaux|r[eé]alisations|trabalhos|meine arbeiten|lavori|mijn werk|çalışmalar(?:ım)?|karya(?: saya)?`;
const CJK_WORDS = "项目|專案|作品|プロジェクト|ポートフォリオ|프로젝트|포트폴리오|작업물";
// Chinese, Japanese and Korean words that say a heading is about something else: experience, management, a blog,
// articles ("项目管理经验" is project management experience). They win over a Chinese "projects" word.
const CJK_NOT = /经验|经历|博客|文章|管理|复盘|总结|笔记|ブログ|経験|블로그|경력/u;
// "What I build" is mubaidr.js.org's (the label scan).
const WEAK_WORDS = String.raw`works|(?:my|our|selected|featured|recent|latest|past|personal|side|some of my) ?work|works? ?samples?|featured|open ?source|apps|products|experiments|lab|playground|builds|creations|what i build|things i build`;
const STRONG = whole(STRONG_ATTR_WORDS, CJK_WORDS);
const WEAK = whole(WEAK_WORDS);
const STRONG_ATTR = whole(STRONG_ATTR_WORDS, CJK_WORDS);
// A heading that says its section is not projects, whatever the classes around it: work experience, education,
// certificates, awards, testimonials, clients, a network ("Network & recognition."), what was written or said
// about the person, and other people's code ("Contributions", "Repos I like"). Its links are lowered.
const NOT_PROJECT_HEADING = whole(
  String.raw`experiences?|employment|careers?|work history|education|certifications?|certificates?|credentials?|awards?|honou?rs|testimonials?|clients?|network|recognition|featured in|as seen in|press|articles?|posts?|blog|talks?|publications?|contributions?|repos i like|starred|favou?rite repos|platforms|partners|integrations|sponsors|brands|companies|trusted by|worked with`
);
// The short title of a column or card inside a projects section, written as plain text rather than a heading
// ("<p>Company Experiences</p>" over two employers' logos inside krupal-portfolio.vercel.app's "Works"), that says
// the column is work experience: its column is not projects (close()). The whole title must be this, so "Client
// work", "Selected clients", "Companies I founded" or a project named "Career Compass" are left alone.
const COLUMN_OTHER_TITLE =
  /^(?:(?:my|work|company|professional|job|industry|corporate)\s+)?(?:experiences?|employment|employers?|career|work history|internships?|positions?|jobs)$|^companies(?:\s+i(?:'ve|’ve| have)?\s+worked\s+(?:at|for|with))?$|^where\s+i(?:'ve|’ve| have)?\s+worked$/i;
/** Elements whose own text may be such a title. */
const TITLE_TAGS = new Set(["p", "div", "span", "strong", "b", "small", "h5", "h6", "dt", "label"]);
// A number and a unit, or a few of them: a stat, not a section's title ("3 apps / 8 months", "20+ builds").
const STAT = /^[\s\d.,+%x×]*\d[\d.,+%x×]*\s*\p{L}+(?:\s*[/|·,-]\s*[\d.,+%x×]*\d[\d.,+%x×]*\s*\p{L}+)*\s*$/u;
/**
 * Whether a heading opens a projects section. A strong word (projects in any language, portfolio, case studies,
 * "I built", "client work") in a heading of up to 14 words; a weak word (featured, apps, lab, open source) in one
 * of up to 7, with no not-projects word. A longer one is an article's or a card's title ("Exploring Framer Motion:
 * Adding Smooth Animations to React Apps"); a stat opens nothing; Chinese, Japanese or Korean words for
 * experience, management or a blog win over a projects word there.
 */
const projectHeading = (words) => {
  // "How I built my homelab" is an article's title.
  if (STAT.test(words) || /^\W*how\b/i.test(words)) return false;
  const latin = words.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length;
  const cjk = (words.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) ?? []).length;
  if (cjk && CJK_NOT.test(words)) return false;
  const made = madeIt(words);
  if (latin <= 14 && cjk <= 12 && (STRONG.test(words) || made === "strong")) return true;
  return latin <= 7 && cjk <= 8 && (WEAK.test(words) || made === "weak") && !NOT_PROJECT_HEADING.test(words);
};
/** A heading that names projects (projectHeading: strong words win, weak ones yield to not-projects words). */
export const PROJECT_HEADING = { test: (words) => projectHeading(String(words)) };
/** An h1 that may title a projects section on a page of many h1s: the "projects" family only, not "My Portfolio". */
const H1_PROJECTS = whole(PROJECTS_FAMILY, CJK_WORDS);
// In an id or a class: strong words anywhere ("project-card", "mis-proyectos"). A weak word only as a whole name:
// in an id or aria-label any of them ("apps", "open-source", "featured-apps", "selected-work"); in a class only the
// "work" phrases ("works", "my-work", "selected-work", "work-samples"), never the single generic words ("apps" or
// "products" on a shop's grid, "lab"). Never with a not-projects word ("featured-posts", "featured-in",
// "as-seen-in"); bare "featured" never ("featured-image", "card featured").
const ATTR_WEAK_NAME = /^(?:(?:featured|my|selected|recent|side|personal|all)\s+)*(?:works|apps|products|experiments|lab|playground|builds|creations|open\s?source|work\s?samples?|(?:my|selected|recent|featured|side|personal)\s+work)$/i;
const CLASS_WEAK_NAME = /^(?:(?:featured|my|selected|recent|side|personal|all)\s+)*(?:works|work\s?samples?|(?:my|selected|recent|featured|side|personal)\s+work)(?:\s+(?:list|grid|section|wrapper|container|items?))?$/i;
const nameWords = (v) => attrWords(v).toLowerCase().replace(/\s+/g, " ").trim();
/** Whether an element's id, classes or aria-label say it holds projects. */
function projectAttr(id, cls, aria) {
  const all = attrWords(`${id} ${cls} ${aria}`);
  if (STRONG_ATTR.test(all)) return true;
  if (NOT_PROJECT_HEADING.test(all)) return false;
  if (ATTR_WEAK_NAME.test(nameWords(id)) || ATTR_WEAK_NAME.test(nameWords(aria))) return true;
  return String(cls).split(/\s+/).some((c) => CLASS_WEAK_NAME.test(nameWords(c)));
}
/** The id, class and aria-label test, for callers that have the three at hand. */
export const PROJECT_ATTR = { test: (id, cls = "", aria = "") => projectAttr(id, cls, aria) };
// The words right before a link that make it a credit, not a project: "Powered by Hugo & Narrow", "Theme by
// ...", "Designed by ...", "Built with Astro", "Made with care by". Only the text since the last block boundary
// counts.
const CREDIT_BEFORE =
  /\b(?:(?:built|made|crafted|created|coded|developed|designed|design|powered|hosted|deployed|theme(?:d)?|template|inspired|icons?|fonts?|photos?|illustrations?)\s+(?:with|by|on|using|from)(?:(?:\s+\S{1,12}){1,3}\s+(?:by|in))?|theme|template|credits?)\s*:?\s*(?:[^\n]{0,40}?\s(?:&|and|,|\+|\/)\s*)?$/i;
// An element or a section that lists where else to find the person ("~ find me ~", "Let's connect",
// "Socials", "Contact"): links there are profiles, never projects (stimmie.dev's 26 profile links).
const SOCIAL_ATTR = /\b(?:socials?|social links|find me|connect|follow|elsewhere|contact)\b/i;
const SOCIAL_HEADING = /\b(?:find me|connect|socials?|follow me|elsewhere|get in touch|contact(?: me)?)\b/i;
// An element or a section that looks like an aside (inAside): the tools the person uses ("Tools I use", "Tech
// stack", "Skills", "Built with", a "tech-stack" list), a cookie or consent banner, a comment widget. A guess,
// so it only lowers a link (projectCandidates: not in the projects), never removes it. A projects element or
// section wins: an aside opens only while none is open, and a projects heading ends an open aside. A heading
// must name only that, whole ("Tools I use", "My tech stack", "Skills & tools", "~ Technologies ~"):
// "Bridging Technology & Human Potential" (michellebrenner.com's about section) and "Tools I built" open nothing.
// Class and id words are whole words ("cookie clicker" is a cookie word; a project card inside the projects wins).
const ASIDE_ATTR = /\b(?:tools?|tool ?box|tool ?kit|tech|tech ?stack|technolog(?:y|ies)|skills?|uses|cookies?|cookiebot|onetrust|consent|gdpr|disqus|giscus|utterances|comments)\b/i;
const TOOL_WORD = String.raw`(?:tools?|tool ?box|tool ?kit|tech|tech ?stack|stack|technolog(?:y|ies)|skills|skill ?set|languages|frameworks|uses|what i use|what i work with|built with|powered by)`;
const ASIDE_HEADING = new RegExp(
  String.raw`^(?:(?:my|our|the|current)\s+)?${TOOL_WORD}(?:\s*(?:&|and|,)\s*${TOOL_WORD})*(?:\s+(?:i use|i work with|i love|i know|of choice|used))?$`,
  "i"
);
/** A heading's words without the decoration around them ("~ Tools ~", "02. Skills:", "Tech stack 🛠"). */
const headingCore = (words) => words.replace(/^[^a-z]+|[^a-z]+$/gi, "").replace(/\s+/g, " ");
// A heading that titles the page or the person rather than a section: "Ana Ruiz - Portfolio", "Ana's
// portfolio", "Portfolio of Ana Ruiz", "Portfolio website".
// (The dashes are a hyphen, an en dash and an em dash, U+2013 and U+2014.)
const TITLE_LIKE = new RegExp(String.raw`\s[-|${String.fromCharCode(0x2013, 0x2014)}:·]\s|['’]s\s+portfolio\b|\bportfolio\s+(?:of|by|website|site)\b`, "i");
// The page's frame: links here are navigation, credits and profiles, never the projects.
const CHROME = new Set(["nav", "header", "footer"]);
// A header or footer inside an article, section or aside is that card's, not the page's frame (HTML: it is a
// banner or contentinfo only outside sectioning content). A common template puts each project's links in its
// card's <header> (hellosagar.vercel.app's "Other Noteworthy Projects").
const SECTIONING = new Set(["article", "section", "aside"]);
const HEADINGS = new Set(["h1", "h2", "h3", "h4"]);
/** "project-card", "projectsGrid", "my_work" as words, so the patterns above can read them. */
const attrWords = (v) => String(v ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ");
const isSpace = (c) => c === " " || c === "\n" || c === "\t" || c === "\r" || c === "\f";
const isLetter = (c) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z");

export const decodeEntities = (s) =>
  String(s ?? "")
    .replace(/&amp;/gi, "&")
    .replace(/&#x2F;/gi, "/")
    .replace(/&#47;/g, "/")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ");

// A URL a control navigates to from script: window.open('...'), location.href = '...', location.assign('...').
const NAV_IN_SCRIPT = /(?:window\.open|location\.(?:assign|replace))\s*\(\s*(['"`])([^'"`]{1,2000})\1|location(?:\.href)?\s*=\s*(['"`])([^'"`]{1,2000})\3/g;

function resolve(u, baseUrl) {
  try {
    return new URL(u, baseUrl).href;
  } catch {
    return null;
  }
}

/** The numbers of the elements around a place, the outermost first. */
function around(place) {
  const ids = [];
  for (let p = place; p; p = p.up) ids.push(p.id);
  return ids.reverse();
}

/**
 * Reads `html` once. Returns { links, controls, text, head, attrValues, generator }:
 *   links      every <a> with a non-empty href, in page order: { raw, href, text, inProjects, inChrome }:
 *              `inProjects` it sits in an element whose id, class or aria-label says projects, or in the
 *              section after a "Projects" heading, and not in the nav, header or footer; `inChrome` it
 *              sits in the nav, header or footer
 *   controls   { tag, label, parts, text, navUrls, attrUrls, inLink, inProjects, inChrome }: `parts` the
 *              label's pieces (text when at most LABEL_MAX characters, aria-label, title, image alt, an
 *              input's value), `navUrls` URLs it opens from onclick, `attrUrls` URLs in data-href and the
 *              like, `inLink` the href of the link around it, if any; the last two as for links
 *   text       the visible text (no script or style), tags as spaces
 *   head       the text of the title and h1 elements
 *   attrValues values of attributes whose name ends in "href" or "id"
 *   generator  the meta generator's content
 */
export function scanPage(html, baseUrl) {
  const s = String(html ?? "");
  const n = s.length;
  // Three or more h1s: the page titles its sections with them (see close()).
  const h1Sections = (s.match(/<h1[\s>]/gi) ?? []).length >= 3;
  let h1Seen = 0;
  const links = [];
  const controls = [];
  const text = [];
  const head = [];
  const attrValues = [];
  let generator = "";
  /** @type {{ name: string, link?: any, control?: any, head?: boolean }[]} */
  const stack = [];
  const openLinks = [];
  const openControls = [];
  const openHeadings = [];
  let headOpen = 0;
  // How many open elements hold projects, and how many are the page's frame (nav, header, footer).
  let projectOpen = 0;
  let chromeOpen = 0;
  let socialOpen = 0;
  let asideOpen = 0;
  let sectioningOpen = 0;
  // Open sections whose heading says they are not projects (NOT_PROJECT_HEADING).
  let otherOpen = 0;
  // The page text since the last block boundary, for the words right before a link (CREDIT_BEFORE).
  let recent = "";
  const noQuote = { '"': false, "'": false };

  // Every open element gets a number, and every link the numbers of the elements around it (`anc`), so the
  // facts can tell which links share a container (a menu built from divs, ./facts.mjs menuLinks). The numbers are
  // put in a list only when asked for: the free checks (lib/grader/quick.ts) never do.
  let elementId = 0;
  // Open elements whose own text may be a column's title (COLUMN_OTHER_TITLE), innermost last.
  const openTitles = [];
  const addText = (t) => {
    if (!t || !/\S/.test(t)) return;
    text.push(t);
    // The innermost few ("<p><strong>Company</strong> Experiences</p>": both words are the p's title).
    for (const title of openTitles.slice(-3)) {
      if (title.len >= 80) continue;
      title.parts.push(t);
      title.len += t.length;
    }
    // Line breaks in the text are spaces here: only an element boundary ("\n" below) starts a new run.
    recent = `${recent} ${decodeEntities(t).replace(/\s+/g, " ")}`.slice(-200);
    if (headOpen) head.push(t);
    const h = openHeadings.at(-1);
    if (h && h.len < TEXT_CAP) {
      h.parts.push(t);
      h.len += t.length;
    }
    const l = openLinks.at(-1);
    if (l && l.len < TEXT_CAP) {
      l.parts.push(t);
      l.len += t.length;
    }
    const c = openControls.at(-1);
    if (c && c.len < TEXT_CAP) {
      c.textParts.push(t);
      c.len += t.length;
    }
  };
  const close = (rec) => {
    if (BLOCK_NAMES.test(rec.name)) recent += "\n";
    if (rec.link) openLinks.splice(openLinks.lastIndexOf(rec.link), 1);
    if (rec.control) openControls.splice(openControls.lastIndexOf(rec.control), 1);
    if (rec.head) headOpen--;
    if (rec.project) projectOpen--;
    if (rec.chrome) chromeOpen--;
    if (rec.social) socialOpen--;
    if (rec.aside) asideOpen--;
    if (SECTIONING.has(rec.name)) sectioningOpen--;
    if (rec.otherColumn) otherOpen--;
    if (rec.title) {
      openTitles.splice(openTitles.lastIndexOf(rec.title), 1);
      // A column's plain-text title that says work experience, first in its column and holding no link, inside a
      // projects section: the rest of the column is not projects ("Company Experiences" above employers' logos).
      const words = decodeEntities(rec.title.parts.join(" ")).replace(/\s+/g, " ").trim();
      const parent = stack.at(-1);
      if (projectOpen && parent && !parent.otherColumn && links.length === rec.title.linksAt && parent.linksAt === rec.title.linksAt && words.split(" ").length <= 5 && COLUMN_OTHER_TITLE.test(words)) {
        parent.otherColumn = true;
        otherOpen++;
      }
    }
    // The element a heading's section belongs to closed: its section ends with it. Unless that element only
    // wrapped the heading (no link since it): "<div><div>Projects</div><h2>Check out my latest work</h2></div>"
    // then the cards (sahilbajajportfolio.vercel.app); the section then is the one element that comes next
    // (the cards' container), and ends with it. Anything after that, an about line, a "Clients" block, is not in it.
    if (scope && scope.parent === rec) {
      if (links.length === scope.linksAt && stack.length && !scope.handedOn) {
        scope.parent = stack.at(-1);
        scope.awaitSibling = true;
        scope.handedOn = true;
      } else endScope();
    }
    if (rec.heading) {
      openHeadings.splice(openHeadings.lastIndexOf(rec.heading), 1);
      // A "Projects" heading opens a projects section, a "Find me" heading a list of profiles: what follows
      // it, up to the next heading of the same or a higher level, or the end of the element around it.
      // An h1 is the page's title ("Portfolio", "My Portfolio", "Ana Ruiz - Portfolio") and opens nothing:
      // only h2 to h4 open a section; a page whose projects sit under an h1 alone is read by its projects
      // elements (id, class, aria-label) and its repository links. A title-like h2 to h4 opens nothing either.
      // A projects heading at any level from h2 to h4 ends an open aside ("Skills" h2, then "Projects" h3).
      // A page with several h1s may use them as section titles ("about", "skills", "projects", "contact" on
      // beatrizneaime.com): there an h1 that names projects opens a projects section like an h2. Only the word
      // "projects" in some language, never the page's first h1 (its title, "My Portfolio"); big titles split into
      // h1s ("TURNING", "IDEAS", "Crafting Digital Experiences" on nitishkr.fun) open nothing.
      const words = decodeEntities(rec.heading.parts.join(" ")).replace(/\s+/g, " ").trim();
      const firstH1 = rec.heading.level === 1 && h1Seen++ === 0;
      const h1Section = h1Sections && !firstH1 && H1_PROJECTS.test(words) && PROJECT_HEADING.test(words);
      const titled = (rec.heading.level >= 2 || h1Section) && !TITLE_LIKE.test(words);
      // A projects heading ends an open tool list; an experience or blog section ends only at a heading with the
      // word "projects" in some language (or at an h2, by level): "<h2>Work Experience</h2><h3>What I've worked
      // on</h3>" and "<h2>Latest posts</h2><h3>How I built my homelab</h3>" stay what they are.
      const endsOther = scope?.kind === "other" && H1_PROJECTS.test(words) && PROJECT_HEADING.test(words);
      if (titled && ((scope?.kind === "aside" && PROJECT_HEADING.test(words)) || endsOther)) endScope();
      if (!scope && titled) {
        // "Work Experiences", "Education", "Network & recognition." are never projects, whatever their classes. Inside
        // a projects element only an h2 says so ("section.projects > h2 Clients"): an h3 or h4 there is a card's
        // title ("Dashboard for Companies' Data Analysis", "E-Commerce Platforms").
        const kind = PROJECT_HEADING.test(words)
          ? "project"
          : SOCIAL_HEADING.test(words)
            ? "social"
            : NOT_PROJECT_HEADING.test(words) && (!projectOpen || rec.heading.level <= 2)
              ? "other"
              : !projectOpen && ASIDE_HEADING.test(headingCore(words))
                ? "aside"
                : null;
        if (kind) {
          scope = { kind, level: rec.heading.level, parent: stack.at(-1) ?? null, linksAt: links.length };
          if (kind === "project") projectOpen++;
          else if (kind === "social") socialOpen++;
          else if (kind === "other") otherOpen++;
          else asideOpen++;
        }
      }
    }
  };
  /** The section a heading opened, while it lasts. */
  let scope = null;
  const endScope = () => {
    if (scope?.kind === "project") projectOpen--;
    else if (scope?.kind === "social") socialOpen--;
    else if (scope?.kind === "aside") asideOpen--;
    else if (scope?.kind === "other") otherOpen--;
    scope = null;
  };

  /**
   * Parses the tag at `i` ("<" then a letter). Returns { end, name, attrs,
   * selfClosing }, or { abort } where it gave up (the next "<", the end, or a
   * quote never closed): what it read is then text, and reading goes on from
   * there, so nothing is read twice.
   */
  const parseTag = (i) => {
    let p = i + 1;
    while (p < n && !isSpace(s[p]) && s[p] !== ">" && s[p] !== "/" && s[p] !== "<") p++;
    const name = s.slice(i + 1, p).toLowerCase();
    const attrs = new Map();
    let selfClosing = false;
    for (;;) {
      while (p < n && (isSpace(s[p]) || s[p] === "/")) {
        selfClosing = s[p] === "/";
        p++;
      }
      if (p >= n || s[p] === "<") return { abort: p };
      if (s[p] === ">") return { end: p + 1, name, attrs, selfClosing };
      selfClosing = false;
      const a0 = p;
      while (p < n && !isSpace(s[p]) && s[p] !== "=" && s[p] !== ">" && s[p] !== "<" && !(s[p] === "/" && s[p + 1] === ">")) p++;
      const attr = s.slice(a0, p).toLowerCase();
      while (p < n && isSpace(s[p])) p++;
      let value = "";
      if (s[p] === "=") {
        p++;
        while (p < n && isSpace(s[p])) p++;
        const q = s[p];
        if (q === '"' || q === "'") {
          if (noQuote[q]) return { abort: p + 1 };
          const j = s.indexOf(q, p + 1);
          if (j < 0) {
            noQuote[q] = true;
            return { abort: p + 1 };
          }
          value = s.slice(p + 1, j);
          p = j + 1;
        } else {
          const v0 = p;
          while (p < n && !isSpace(s[p]) && s[p] !== ">") p++;
          value = s.slice(v0, p);
        }
      }
      if (attr && !attrs.has(attr)) attrs.set(attr, value);
    }
  };

  let i = 0;
  let t0 = 0;
  while (i < n) {
    const lt = s.indexOf("<", i);
    if (lt < 0) break;
    const next = s[lt + 1];
    if (next === "!" || next === "?") {
      addText(s.slice(t0, lt));
      const isComment = s.startsWith("!--", lt + 1);
      const j = isComment ? s.indexOf("-->", lt + 4) : s.indexOf(">", lt + 2);
      if (j < 0) {
        t0 = n;
        break;
      }
      i = t0 = j + (isComment ? 3 : 1);
      continue;
    }
    if (next === "/") {
      addText(s.slice(t0, lt));
      let p = lt + 2;
      while (p < n && !isSpace(s[p]) && s[p] !== ">" && s[p] !== "<") p++;
      const name = s.slice(lt + 2, p).toLowerCase();
      const j = s.indexOf(">", p);
      if (j < 0) {
        t0 = n;
        break;
      }
      for (let k = stack.length - 1; k >= 0 && k >= stack.length - CLOSE_SEARCH; k--) {
        if (stack[k].name !== name) continue;
        while (stack.length > k) close(stack.pop());
        break;
      }
      i = t0 = j + 1;
      continue;
    }
    if (!isLetter(next ?? "")) {
      i = lt + 1;
      continue;
    }
    const tag = parseTag(lt);
    if (tag.abort != null) {
      // Not a tag after all: what was read is text, and reading goes on where it stopped.
      i = Math.max(lt + 1, tag.abort);
      continue;
    }
    addText(s.slice(t0, lt));
    i = t0 = tag.end;
    const { name, attrs } = tag;
    for (const [k, v] of attrs) if (k.endsWith("href") || k.endsWith("id")) attrValues.push(v);
    if (name === "meta" && String(attrs.get("name") ?? "").toLowerCase() === "generator") generator ||= attrs.get("content") ?? "";
    if (RAW[name]) {
      const re = RAW[name];
      re.lastIndex = i;
      const m = re.exec(s);
      if (!m) {
        t0 = n;
        break;
      }
      const j = s.indexOf(">", m.index);
      if (j < 0) {
        t0 = n;
        break;
      }
      i = t0 = j + 1;
      continue;
    }
    if (name === "img") {
      const c = openControls.at(-1);
      if (c && attrs.get("alt")) c.alts.push(attrs.get("alt"));
    }
    const rec = { name };
    if (BLOCK_NAMES.test(name)) recent += "\n";
    const cardFrame = (name === "header" || name === "footer") && sectioningOpen > 0;
    if ((CHROME.has(name) && !cardFrame) || /^(?:navigation|banner|contentinfo)$/i.test(String(attrs.get("role") ?? "").trim())) rec.chrome = true;
    else if (name !== "html" && name !== "body" && name !== "main") {
      const own = `${attrs.get("id") ?? ""} ${attrs.get("class") ?? ""} ${attrs.get("aria-label") ?? ""}`;
      const words = attrWords(own);
      if (projectAttr(attrs.get("id") ?? "", attrs.get("class") ?? "", attrs.get("aria-label") ?? "")) rec.project = true;
      else if (SOCIAL_ATTR.test(words)) rec.social = true;
      // Only while no projects element or section is open: a "card-tech" footer in a project card is the card's.
      else if (!projectOpen && ASIDE_ATTR.test(words)) rec.aside = true;
    }
    if (HEADINGS.has(name)) {
      rec.heading = { parts: [], len: 0, level: Number(name[1]) };
      // A heading of the same or a higher level ends the section the last one opened.
      if (scope && rec.heading.level <= scope.level) endScope();
    }
    // Where it sits: inside an element that holds projects (itself included), in the page's frame, or in a list of profiles.
    const where = () => {
      const chrome = chromeOpen + (rec.chrome ? 1 : 0) > 0;
      const social = socialOpen + (rec.social ? 1 : 0) > 0;
      // A projects element opened inside an aside (a "tech-theme" page wrapper) wins over it; a section whose
      // heading says it is not projects ("Work Experiences") is not, whatever its classes, and is lowered.
      const projects = projectOpen + (rec.project ? 1 : 0) > 0 && !otherOpen;
      const aside = (asideOpen + (rec.aside ? 1 : 0) > 0 || otherOpen > 0) && !projects;
      // inOther: in a section whose heading says it is not projects; even a repository there is lowered.
      return { inProjects: projects && !chrome && !social, inChrome: chrome, inSocial: social, inAside: aside, ...(otherOpen > 0 ? { inOther: true } : {}) };
    };
    const href = attrs.get("href");
    const raw = href == null ? "" : decodeEntities(href).trim();
    if (name === "a" && raw) {
      // A credit ("Powered by Hugo & <a>Narrow</a>"): the words since the last block boundary end in a credit phrase.
      const credit = CREDIT_BEFORE.test(recent.slice(recent.lastIndexOf("\n") + 1).replace(/\s+/g, " ").trim());
      rec.link = { raw, aria: attrs.get("aria-label") ?? "", parts: [], len: 0, around: stack.at(-1)?.place ?? null, ...where(), ...(credit ? { credit: true } : {}) };
      links.push(rec.link);
    }
    const role = String(attrs.get("role") ?? "").trim().toLowerCase().split(/\s+/)[0];
    const type = String(attrs.get("type") ?? "").trim().toLowerCase();
    const isControl =
      name === "button" ||
      (name === "a" && href == null) ||
      CONTROL_ROLES.has(role) ||
      attrs.has("onclick") ||
      (name === "input" && (type === "button" || type === "submit"));
    if (isControl && !rec.link) {
      const navUrls = [];
      for (const m of String(attrs.get("onclick") ?? "").matchAll(NAV_IN_SCRIPT)) {
        const u = resolve(decodeEntities(m[2] ?? m[4]), baseUrl);
        if (u) navUrls.push(u);
      }
      const attrUrls = [];
      for (const [k, v] of attrs) {
        if (!URL_ATTRS.has(k)) continue;
        const u = resolve(decodeEntities(v).trim(), baseUrl);
        if (u) attrUrls.push(u);
      }
      rec.control = {
        tag: name,
        aria: attrs.get("aria-label") ?? "",
        title: attrs.get("title") ?? "",
        value: name === "input" ? (attrs.get("value") ?? "") : "",
        alts: [],
        textParts: [],
        len: 0,
        navUrls,
        attrUrls,
        inLink: openLinks.at(-1)?.raw ?? null,
        ...where(),
      };
      controls.push(rec.control);
    }
    if (name === "title" || name === "h1") rec.head = true;
    if (VOID.has(name) || tag.selfClosing) continue;
    // The element right after a heading's link-less wrapper takes the section (see close()).
    if (scope?.awaitSibling && stack.at(-1) === scope.parent) {
      scope.parent = rec;
      scope.awaitSibling = false;
    }
    rec.place = { id: ++elementId, up: stack.at(-1)?.place ?? null };
    rec.linksAt = links.length - (rec.link ? 1 : 0);
    if (TITLE_TAGS.has(name)) {
      rec.title = { parts: [], len: 0, linksAt: rec.linksAt };
      openTitles.push(rec.title);
    }
    stack.push(rec);
    if (rec.link) openLinks.push(rec.link);
    if (rec.control) openControls.push(rec.control);
    if (rec.head) headOpen++;
    if (rec.heading) openHeadings.push(rec.heading);
    if (rec.project) projectOpen++;
    if (rec.chrome) chromeOpen++;
    if (rec.social) socialOpen++;
    if (rec.aside) asideOpen++;
    if (SECTIONING.has(name)) sectioningOpen++;
  }
  addText(s.slice(t0, n));

  return {
    links: links
      .map((l) => {
        const href = resolve(l.raw, baseUrl);
        if (!href) return null;
        const t = l.parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 80);
        return { raw: l.raw, href, text: `${t} ${l.aria}`.trim(), inProjects: l.inProjects, inChrome: l.inChrome, inSocial: l.inSocial, inAside: l.inAside, ...(l.inOther ? { inOther: true } : {}), ...(l.credit ? { credit: true } : {}), get anc() { return around(l.around); } };
      })
      .filter(Boolean),
    controls: controls.map((c) => {
      const own = decodeEntities(c.textParts.join(" ")).replace(/\s+/g, " ").trim();
      const parts = [own.length <= LABEL_MAX ? own : "", c.aria, c.title, ...c.alts, c.value].map((x) => decodeEntities(x).replace(/\s+/g, " ").trim()).filter(Boolean);
      return { tag: c.tag, label: parts.join(" "), parts, text: own.slice(0, 200), navUrls: c.navUrls, attrUrls: c.attrUrls, inLink: c.inLink, inProjects: c.inProjects, inChrome: c.inChrome, inSocial: c.inSocial, inAside: c.inAside, ...(c.inOther ? { inOther: true } : {}) };
    }),
    text: text.join(" "),
    head: head.join(" "),
    attrValues,
    generator,
  };
}

/**
 * The HTML with every "<...>" replaced by a space, as /<[^>]+>/g did, in one
 * pass. With `lines`, a block element or <br> becomes a line break instead,
 * as a browser lays the text out (the footer year reads lines).
 */
export function stripTags(html, { lines = false } = {}) {
  const s = String(html ?? "");
  let out = "";
  let i = 0;
  for (;;) {
    const lt = s.indexOf("<", i);
    if (lt < 0) break;
    const gt = s.indexOf(">", lt + 1);
    if (gt < 0) break; // no ">" left: the rest stays as it is
    if (gt === lt + 1) {
      out += s.slice(i, gt + 1); // "<>" is not a tag
      i = gt + 1;
      continue;
    }
    out += `${s.slice(i, lt)}${lines && BLOCK_TAG.test(s.slice(lt + 1, Math.min(gt, lt + 12))) ? "\n" : " "}`;
    i = gt + 1;
  }
  return out + s.slice(i);
}
const BLOCK_TAG = /^\/?(?:br|p|div|li|ul|ol|h[1-6]|footer|header|section|article|main|nav|tr|td|table|address|blockquote|pre|hr)(?![a-z0-9])/i;
/** The same block elements by name: a boundary for the words right before a link (CREDIT_BEFORE). */
const BLOCK_NAMES = /^(?:br|p|div|li|ul|ol|h[1-6]|footer|header|section|article|main|nav|tr|td|table|address|blockquote|pre|hr)$/i;

/**
 * The HTML without its <name>...</name> elements (a space in their place), as
 * /<name[\s\S]*?<\/name>/gi did, in one pass: once no closing tag is left,
 * none of the later openings has one either.
 */
export function removeElements(html, name) {
  const s = String(html ?? "");
  const open = new RegExp(`<${name}`, "gi");
  const end = new RegExp(`</${name}>`, "gi");
  let out = "";
  let i = 0;
  for (;;) {
    open.lastIndex = i;
    const o = open.exec(s);
    if (!o) break;
    end.lastIndex = o.index;
    const e = end.exec(s);
    if (!e) break;
    out += `${s.slice(i, o.index)} `;
    i = e.index + e[0].length;
  }
  return out + s.slice(i);
}

/** The text of the first <title> element, as /<title[^>]*>([\s\S]*?)<\/title>/i read it, in one pass. */
export function firstTitle(html) {
  const s = String(html ?? "");
  const open = /<title/gi;
  for (let o = open.exec(s); o; o = open.exec(s)) {
    const gt = s.indexOf(">", o.index + 6);
    if (gt < 0) return "";
    const close = /<\/title>/gi;
    close.lastIndex = gt + 1;
    const c = close.exec(s);
    if (!c) return "";
    return s.slice(gt + 1, c.index);
  }
  return "";
}

/**
 * The first <name>...</name> element, as /<name\b[^>]*>([\s\S]*?)<\/name>/i read it, in one pass: { start, end } of
 * what is inside it, or null.
 */
export function firstElement(html, name) {
  const s = String(html ?? "");
  const open = new RegExp(`<${name}\\b`, "i").exec(s);
  const gt = open ? s.indexOf(">", open.index) : -1;
  if (gt < 0) return null;
  const close = new RegExp(`</${name}>`, "gi");
  close.lastIndex = gt + 1;
  const end = close.exec(s);
  return end ? { start: gt + 1, end: end.index } : null;
}

/** The text of the first title with no tag in it, as /<title[^>]*>([^<]*)<\/title>/i read it, in one pass; or null. */
export function plainTitle(html) {
  const s = String(html ?? "");
  const open = /<title/gi;
  while (open.exec(s)) {
    const gt = s.indexOf(">", open.lastIndex);
    const lt = gt < 0 ? -1 : s.indexOf("<", gt);
    if (lt < 0) return null;
    if (/^<\/title>/i.test(s.slice(lt, lt + 8))) return s.slice(gt + 1, lt);
    open.lastIndex = lt;
  }
  return null;
}

/** The opening tags `open` (with the flag g) finds the beginning of, as /<name\b[^>]*>/gi gave them, in one pass. */
export function openTags(html, open) {
  const s = String(html ?? "");
  const tags = [];
  open.lastIndex = 0;
  for (let m = open.exec(s); m; m = open.exec(s)) {
    const gt = s.indexOf(">", open.lastIndex);
    if (gt < 0) break;
    tags.push(s.slice(m.index, gt + 1));
    open.lastIndex = gt + 1;
  }
  return tags;
}

/** The non-link controls of `html` (scanPage). */
export function extractControls(html, baseUrl) {
  return scanPage(html, baseUrl).controls;
}

// Main's word test for links, kept as it was so a link that counted still counts.
const RESUME_WORD_ASCII = /\b(resume|résumé|cv|curriculum vitae)\b/i;
// The same with letter-aware edges, so "Résumé" and "Resumé" end where a person sees them end.
const RESUME_WORD_LATIN = /(?<![A-Za-z0-9À-ɏ])(resume|résumé|resumé|cv|curriculum vitae)(?![A-Za-z0-9À-ɏ])/i;
/** A resume word in a link's text or address (main's test, plus accented endings). */
export const RESUME_WORDS = { test: (s) => RESUME_WORD_ASCII.test(s) || RESUME_WORD_LATIN.test(s) };
export const RESUME_PATH = /resume|\/cv\b|[-_]cv\.pdf/i;
/**
 * A control label that is a resume and nothing else: "Resume", "View Resume",
 * "Download CV", "Resume.pdf", "下载CV". "Resume slideshow" (a carousel's
 * pause and resume) is not.
 */
const RESUME_LABEL =
  /^[\s\p{P}\p{S}]*(?:(?:view|download|open|see|get|read|check out)\s+)?(?:(?:my|the)\s+)?(?:resume|résumé|resumé|cv|curriculum vitae)(?:\s*\.?\s*pdf)?[\s\p{P}\p{S}]*$/iu;
const CJK_RESUME = /^[\s\p{P}\p{S}]*[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]*(?:resume|résumé|cv)[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]*[\s\p{P}\p{S}]*$/iu;
export const isResumeLabel = (part) => {
  if (part.length > 120) return false;
  // A word shown twice for a hover effect ("Resume Resume") is read once.
  const p = part.replace(/(\S+)(?:\s+\1)+/giu, "$1");
  return RESUME_LABEL.test(p) || CJK_RESUME.test(p);
};
export const CONTACT_WORDS = /\bcontact\b|get in touch|hire me|say hello|let'?s talk|email me|reach out/i;

/** github.com's own pages: a first path segment that is not a user or an organization. */
export const GH_RESERVED =
  /^(sponsors|topics|features|about|pricing|marketplace|orgs|organizations|settings|notifications|explore|login|join|new|search|apps|collections|readme|site|customer-stories|enterprise|team|security|contact|trending|events|github-copilot)$/i;

/** A GitHub profile or repository URL (not github.com's own pages). */
export function isGithubProfile(href) {
  try {
    const u = new URL(href);
    if (u.hostname.toLowerCase().replace(/^www\./, "") !== "github.com") return false;
    const first = u.pathname.split("/").filter(Boolean)[0];
    return Boolean(first) && !GH_RESERVED.test(first);
  } catch {
    return false;
  }
}

const pathOf = (u) => {
  try {
    return new URL(u).pathname;
  } catch {
    return "";
  }
};

/**
 * What the non-link controls show: { resume, github, contact }. Resume needs a
 * resume-like label or a resume file it opens; GitHub needs a github.com
 * profile or repository URL on the control (the word alone, as in "Sign in
 * with GitHub", is not a link); contact a contact label or a mailto it opens.
 */
export function controlFacts(controls, isGithubProfile) {
  let resume = false;
  let github = false;
  let contact = false;
  for (const c of controls) {
    const urls = [...c.navUrls, ...c.attrUrls];
    if (c.parts.some(isResumeLabel) || urls.some((u) => RESUME_PATH.test(pathOf(u)))) resume = true;
    if (urls.some(isGithubProfile)) github = true;
    if (c.parts.some((p) => p.length <= LABEL_MAX && CONTACT_WORDS.test(p)) || urls.some((u) => /^mailto:/i.test(u))) contact = true;
  }
  return { resume, github, contact };
}
