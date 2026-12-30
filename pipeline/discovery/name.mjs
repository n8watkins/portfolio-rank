// Whose page is it? The name discovery reads from a page's title, main heading and first words (docs/DISCOVERY.md,
// "How a name is read"). It becomes the name on the list entry when a site is approved, so a wrong name is worse than
// none: a page without one goes to the owner's review (confidence.mjs). Two readings:
//
//   namesSomeone whether the page names anyone at all, with personName. Loose: it only helps decide which pages are
//                kept (check.mjs judgePage), where an error costs the owner a look and not a wrong entry.
//   pageOwner    the name to print, or null. Strict: every word has to be able to be part of a name, and one that
//                stands among other words needs a second sign.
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

// ---- The strict reading ---------------------------------------------------------------------------------------

/** An initial without its space, before a name ("S.Alex Kim", not "B.Tech") and after it ("Alex.K"). */
const GLUED = /(?<!\p{L})(?![BMD]\.(?:Tech|Sc|Com|Ed|Arch|Des|Pharm|Phil|Eng)(?!\p{L}))(?:\p{Lu}|Md|Mohd)\.(?=\p{Lu}(?:\p{Ll}|\.))/gu;
const GLUED_LAST = /(?<=\p{Ll}{2})\.(?=\p{Lu}(?:[.\s]|$))/gu;
/** Straight apostrophes, a letter and its accent in one piece, no invisible characters. The start of a text is all a name needs. */
const tidy = (s) =>
  String(s ?? "").slice(0, 2000).normalize("NFC").replace(/[’‘ʼ´`]/g, "'").replace(/[\u00ad\u200b\u200d-\u200f\u202a-\u202e\u2060-\u2069\ufe0e\ufe0f\ufeff]/g, "").replace(GLUED, "$& ").replace(GLUED_LAST, " ").replace(/\s+/g, " ").trim();
// Letters that keep their shape when accents are taken off, as addresses write them.
const FOLD = { ı: "i", ł: "l", đ: "d", ø: "o", ß: "ss", æ: "ae", œ: "oe", ð: "d", þ: "th" };
const plain = (s) => tidy(s).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[ıłđøßæœðþ]/g, (c) => FOLD[c]);
const wordSet = (...lists) => new Set(lists.flatMap((l) => l.split(" ").map(plain)));

/** "Portfolio" as people spell it. */
const PORTFOLIO = "portfolio portafolio portfólio portifólio portofolio protfolio портфолио";
/** What one person says they are, and "portfolio" ("for developers" is a product's audience): beside a name in a title, and no part of it. */
const ROLES = wordSet(
  PORTFOLIO,
  "developer engineer programmer coder designer editor animator artist architect analyst scientist technologist researcher student undergrad undergraduate freelancer freelance enthusiast specialist consultant",
  "desarrollador desarrolladora ingeniero ingeniera programador programadora diseñador diseñadora estudiante analista desenvolvedor desenvolvedora engenheiro engenheira estudante cientista développeur développeuse ingénieur ingénieure étudiant étudiante",
  "entwickler entwicklerin softwareentwickler webentwickler informatiker fachinformatiker studentin sviluppatore sviluppatrice ingegnere programmatore studente ontwikkelaar webontwikkelaar ontwerper utvikler utvecklare udvikler kehittäjä",
  "arquitecto arquitecta investigador investigadora arquiteto arquiteta pesquisador pesquisadora programmeur programmeuse graphiste chercheur chercheuse programmatrice progettista architetto studentessa ricercatore ricercatrice",
  "geliştirici tasarımcı yazılımcı mühendis mühendisi öğrenci öğrencisi projektant projektantka studentka programista programistka inżynier deweloper vývojář programátor pengembang mahasiswa insinyur разработчик программист инженер дизайнер студент"
);
// More words that names are not made of, from the titles and headings of 443 sites, the taglines on the list, and the names pages and their parts have.
const NOT_NAMES = wordSet(
  // Other roles, and what stands beside one ("Problem Solver", "Tech Lead", "Aspiring Physicist").
  "engineering engineers developers programming coding mca bca cse solopreneur maker builder builders creator thinker solver lead leader head admin administrator system systems expert experts enthusiastic activist instructor teacher trainer mentor advocate founder cofounder ceo cto coo cfo vp director chief president intern graduate research technician strategist innovator inventor storyteller hacker gamer streamer blogger author illustrator operator coordinator supervisor practitioner professor phd msc bsc swe sde sre pm qa cs it aspiring passionate independent certified level remote former competitive technical entrepreneur generalist scholar explorer nerd ninja physicist",
  "graphic civil interior fashion industrial textile instructional architectural landscape concept character tattoo makeup portrait film sound audio voice composer songwriter actor actress model copywriter ghostwriter journalist translator interpreter youtuber podcaster influencer program financial accountant auditor chartered prompt pentester bounty electronic structural aerospace environmental petroleum postdoc postdoctoral candidate assistant associate lecturer mathematician economist biologist chemist psychologist therapist physician dentist registered pharmacist veterinarian nutritionist fitness coach attorney estate realtor investor speaker virtual customer recruiter hr planner indie contributor principal applied sr mba",
  "final year third fourth second pursuing btech taught award winning oriented motivated highly detail disciplinary multidisciplinary multi excited thrilled glad interested super improving continuously proud addict lover obsessed dedicated hardworking fresher trainee versatile skilled self hard fresh solo result results studying experienced helping solving living really truly deeply constantly",
  // Subjects and products named in titles.
  "cobol ml llm llms nlp rag mcp genai agentic agent agents bot bots robotics automation distributed architecture network networks database databases server servers apis sdk saas os linux windows macos google apple microsoft amazon aws azure cloudflare discord telegram minecraft roblox wordpress kotlin flutter jetpack compose multiplatform blockchain web3 ethereum bitcoin quantum computing embedded electronics electrical mechanical finance statistics physics education college university academy community association organization enterprise startup team group club money energy renewable gaming gameplay scripting hosting hardware interface interfaces interactive visual motion plugin extension extensions framework toolkit package module script code terminal desktop browser cybersecurity physical scientific theory algebra analysis math maths mathematics chemistry processing planning natural language supply chain sales vibe power bi brand bubble",
  "terraform ansible grafana prometheus kafka redis postgres postgresql mysql sqlite mariadb pytorch tensorflow keras pandas numpy hadoop airflow snowflake databricks elasticsearch nginx webpack photoshop selenium jira kanban arduino raspberry haskell fortran perl godot latex jupyter langchain openai chatgpt gpt ollama",
  "mern mean pern node nuxt sveltekit astro gatsby remix vite reactjs nestjs fastapi springboot tailwind tailwindcss bootstrap bulma material gsap threejs webgl streamlit firebase supabase mongodb graphql vanilla html html5 css js iot mlops homelab cms erp crm sap oracle shopify salesforce odoo servicenow woocommerce freecodecamp bootcamp capstone minimalist minimalistic dynamic elegant stylish sleek retro neon cyberpunk brutalist parallax static galaxy matrix",
  // Pages without content, and the parts of a page ("Coming Soon", "Access Denied", "Privacy Policy").
  "index untitled document title generated lovable default sample example draft beta demo test testing status soon coming maintenance access denied forbidden missing expired invalid unknown unavailable sign login signup logout register registration account accounts settings privacy policy terms cookie cookies sitemap panel console resources roadmap timeline changelog wiki faq support help newsletter subscribe archives files upload uploads schedule booking meeting chat message messages mail inbox event events calendar guides tutorial tutorials course courses lesson lessons talks press media branding logo icons fonts themes templates components widgets hobbies interests references certifications values goals principles process approach strategy history milestones chapter volume phase",
  // The small words of headings, slogans and error pages.
  "your we our us they it's she his her their this that these those there here where when what why how who which is am are was were been being has have had does did done could would should must not no yes any every each all both few many much most other another such only same than too very just also even still already always never again once then today with without within into onto from by at on off over under up down out through between after before against if but because while until as based eu hey hola olá hallo",
  "make making made build building built create created crafting turn turning ship shipping learn write writing think loves want need working play playing try discover find found get getting take use using focused focusing driven powered seeking connecting connected successfully redirecting loading error banned suspended thanks please sorry",
  "thing things thoughts ideas mind life stories journey quest mission vision future past time years person human user users clients friends universe domain realm workshop playground archive collection gallery notes notebook journal post posts articles book books paper papers links list skill skills experience expertise certificates achievements awards testimonials arsenal stack background summary overview profile info information details feature works recent current favorite small amazing awesome clean smart fast happy low old young first last strong unique professional practical local public social random ultimate elite classic animated curious learner wizard pixel perfect quick daily weekly monthly merry christmas thank success center palette color colors colour colours side evening morning afternoon night owl portfolios codes builds creates writes designs films photos consulting productions hq tv youtube whoami",
  // Roles and page parts in other languages, beside the ones above ("Ingeniera Informática", "Página Inicial", "Обо мне").
  "informático informática informatik informatica informatique ingeniería universitario universitaria técnico técnica logiciel indépendant projet chef oprogramowania bilgisayar perangkat lunak gráfico gráfica графический веб experiencia laboral vindo página inicial propos projekt projekte projekty meine persönliche webseite sono pagina personale mio sayfa geldiniz strona główna mnie mně tentang saya proyek selamat datang mijn projecten mig обо мне мои проекты личный сайт добро пожаловать",
  "profesional académico académica creativo creativa artístico oficial sitio hoja vida vitae currículum datos competencias habilidades bienvenido bienvenida bienvenidos profissional pessoal acadêmico criativo currículo competências",
  "professionnel professionnelle personnel personnelle officiel officielle parcours suis compétences bienvenue bts sio sisr professionale ufficiale sito persönlicher offizielle lebenslauf bewerbung herzlich guten webdesign webentwicklung softwareentwicklung",
  "hjemmeside hemsida personlig kişisel sitesi pengalaman kerja riwayat pendidikan tugas pagi"
);
// Endings of a subject or a quality ("Oceanography", "Robotics", "Solutions"), and the names that end like them.
const TOPIC = /(?:ology|graphy|\wics|\wity|ities|ware|ism|\wive|ical|\wless|\w\wable|ible|\wship|ists|[^n]tions?|\w\wsions?|tures?|[^e]ments|i[sz]ed)$/;
const NOT_TOPIC = new Set(
  "clive olive charity chasity chastity felicity preity trinity verity serenity purity nation genevive aimable sive shive bible bless loveless lawless harless bayless wheless harkless chambless corless pless powless mccandless blankenship blankinship winship ware boulware taware zaware gaware couture sture bonaventure venable marable grable schaible wible weible garrity gerrity mcgarity mcgarrity cassity moriarity dority baity chism hession fation oltion markovics petrovics jankovics".split(" ")
);
/** Words that are names as well as roles, technologies or small words, or that slogans use, beside a word that is only a name: "Dev Tanaka", "Will Tanaka", "Alex Young". */
const ALSO_NAMES = new Set("dev maya meet art will can do go you junior im an he my so in to best light grant may more young chi ola sono sou saya vida sales low see soon post head strong still small her read back made say try even quick happy success merry rust swift vue seo catia power bi brand self hard fresh solo".split(" "));
/** Of these, the ones that also stand before a name or a thing: "Meet Alex", "My Canvas". */
const OPENER = /^(?:meet|my|an|in|to|so|best) /i;

/** Small words inside a name: "Ana de la Cruz", "Omar bin Said", "Eva van der Berg". */
const PARTICLES = new Set("de da do dos das di del della der den van von vom zu ter ten la le los las el al ul ud ur bin bint binti ibn abu ben".split(" "));
// What stands before or after a name in the same breath: "Hi, I'm Alex Kim", "Portfolio of Alex Kim", "Alex Kim Personal Website".
const BEFORE = new Set(`${PORTFOLIO} hi hey hello hola olá ola oi salut bonjour hallo ciao howdy there welcome to of by from about meet i'm i im am it's this is my name me dr mr mrs ms prof eng engr ing er ir arq lic personal official website site homepage home page blog resume résumé cv curriculum vitae`.split(" "));
const AFTER = new Set(`${PORTFOLIO} personal official website web site webpage homepage home page blog resume résumé cv curriculum vitae profile online digital space dev art phd msc bsc mba`.split(" "));
/** What people call their own page: "Alex's Portfolio", "Alex's Corner". */
const OWN_PAGE = /(?:^|\s)(?:p\w{2,4}t?folio\w?|portfólio|portifólio|web\s?site|site|web\s?page|page|home\s?page|space|blog|corner|projects|work|links|resume|résumé|cv)$/i;
/** The same in front of the name: "Portafolio Profesional de Alex Kim", "Design Portfolio of Alex Kim". */
const OF_PAGE = /^(?:p\w{2,4}t?f[oó]lio|web(?:site|seite)?|homepage|blog|sit(?:e|io|o)|p[áa]gina|page|cv|resume|curr[íi]cul(?:um|o)|vida|lebenslauf)$/iu;
const OF = new Set("of by de di von van da do del".split(" "));
/** Whether a text says a role or "portfolio". */
const hasRole = (...texts) => texts.some((t) => line(t).trim().split(" ").some(isRole));
/** German, Dutch and the Nordic languages write a role and its subject as one word: "Webentwicklerin", "Spelutvecklare". */
const isRole = (w) => ROLES.has(w) || /(?:(?:entwickler|informatiker|programmierer|gestalter|designer|student)(?:in)?|ontwikkelaar|ontwerper|utvecklare|utvikler|udvikler|kehittaja)$/.test(w);

/** Letters and digits only, to look for in an address. */
const flat = (s) => plain(s).replace(/[^\p{L}\p{N}]/gu, "");
/** Words only, to look for in a text. */
const line = (s) => ` ${plain(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
const bare = (w) => w.toLowerCase().replace(/^[.'-]+|[.'-]+$/g, "");

/** Where a title or heading changes subject: a separator, a symbol, a dash with a space, a mark at the edge of a word ("# Alex_"), the end of a sentence (not the dot of "J." or "Md."), Chinese, Japanese or Korean after our letters. */
const BREAK =
  /(?<=\p{L}{2})-(?=(?:portfolio|website|resume|cv)(?!\p{L}))|\s*[\p{S}·•‧\u2012-\u2015:：,，、;；()（）[\]{}«»“”„"/\\…!¡！?¿？。]+\s*|\s+-+\s*|\s*-+\s+|\s*(?<![\p{L}\p{N}])[#*_]+\s*|\s*[*_]+(?![\p{L}\p{N}])\s*|(?<!(?:^|[\s.])(?:\p{L}|dr|mrs?|ms|prof|engr?|ing|er|ir|arq|lic|m[aou]?h?d|mu?o?h|moch|abd|ach|sk|chr|st|jr|sr))\.+(?=\s|$)\s*|(?<=\p{Script=Latin})\s*(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/iu;
/** A nickname inside a name: Alex "Lex" Kim, Alex (Lex) Kim. */
const NICKNAME = /(?<=\p{L}) ["“'(][^"”')]{1,20}["”')] (?=\p{Lu})/gu;
/** Words in Chinese and Korean as short as a name: hello, welcome, works, resume, about, blog, projects, notes, "a student", "-er". */
const CJK_STOP = /[你您]好|大家好|[早午晚]安|哈[喽囉啰]|[欢歡]迎|^안녕$|作品|简历|关于|博客|个人|项目|笔记|前端|后端|开发|学生|一[名个位]|[我网站页]|[师员者]$|소개|블로그|이력서|백엔드/u;
/** Vietnamese roles and page parts, whose words are names one by one: "Lập trình viên" is a programmer, "Sinh viên" a student. */
const VIETNAMESE =
  /lập trình|kỹ (?:sư|năng)|sinh viên|thiết kế|phát triển|giới thiệu|dự án|trang (?:chủ|web)|cá nhân|xin chào|chào (?:bạn|mừng)|về (?:tôi|mình)|sản phẩm|liên hệ|học vấn|kinh nghiệm|năng lực|chứng chỉ|sở thích|mục tiêu|bài viết|công nghệ|thông tin|khoa học|đại học|xem thêm|đang tải/i;

const isInitials = (w) => /^(?:\p{Lu}\.?){1,3}$/u.test(w);
const isCased = (w) => isInitials(w) || /^(?:(?:al|el|ul|ud|d|l)['-]|de|di|du|la|le|van|von)?\p{Lu}[\p{L}\p{M}]*(?:['-]+\p{L}[\p{L}\p{M}]*)*\.?$/u.test(w);
/** Whether names are not made of this word, or of either half of a hyphenated one ("Co-Founder", "Full-Stack"; the "seo" of "Min-seo" is no technology). */
const isOther = (w) => {
  const word = bare(w).replace(/^seo-|-seo$/, "");
  return [word, ...word.split(/-+/).filter((half) => half.length > 2)].some(
    (h) => h.length > 1 && (PERSON_STOP.has(h) || CAPS_STOP.has(h) || isRole(plain(h)) || NOT_NAMES.has(plain(h)) || (TOPIC.test(h) && !NOT_TOPIC.has(h)) || techHits(plain(h)) > 0)
  );
};

/** The names in a row of words, in order: { at, count, words }. */
function runsOf(words) {
  const runs = [];
  let at = 0;
  let run = [];
  const close = (next = "") => {
    // "Ana de" is Ana, and "Alex Junior Developer" is not Alex Junior ("Alex Young and ..." is). "Alex Kim A passionate developer" has an article.
    const extra = (w) => w === "A" || (ALSO_NAMES.has(bare(w)) && !THEN.has(bare(next)));
    while (run.length && (PARTICLES.has(run.at(-1)) || (next && extra(run.at(-1))))) run.pop();
    const count = run.length;
    // "AK Alex Kim": a logo's letters beside the name.
    const logo = run.filter((w) => /\p{Ll}/u.test(w)).map((w) => w[0]).join("");
    if (logo.length > 1) run = run.filter((w) => w !== logo);
    // Said more than once in a row (a logo beside its text) is said once.
    const once = run.findIndex((_, i) => i > 0 && count % i === 0 && run.every((w, j) => w === run[j % i]));
    if (once > 0) run = run.slice(0, once);
    // "The Quiet Foxes" are a team or a brand.
    if (run.some((w) => !ALSO_NAMES.has(bare(w))) && bare(words[at - 1] ?? "") !== "the") runs.push({ at, count, words: run });
    run = [];
  };
  words.forEach((w, i) => {
    const pronoun = w === "I" && /^\p{Ll}/u.test(words[i + 1] ?? "");
    const name = isCased(w) && !pronoun && (!isOther(w) || ALSO_NAMES.has(bare(w)));
    if (!name && !(run.length && PARTICLES.has(w))) return close(w);
    if (!run.length) at = i;
    run.push(w);
  });
  close();
  return runs;
}

/** "SONG RUOHAN" -> "Song Ruohan", "Marie DUPONT" -> "Marie Dupont". Initials and "III" stay, and so does a name of one word. */
function printed(words) {
  const caps = words.every((w) => !/\p{Ll}/u.test(w));
  const lower = (s) => (words.some((w) => w.includes("İ")) ? s.toLocaleLowerCase("tr") : s.toLowerCase());
  const shout = (w) => words.length > 1 && !/\p{Ll}|\.\p{L}|^(?:I{2,3}|IV)$/u.test(w) && w.replace(/\P{L}/gu, "").length > (caps ? 1 : 3);
  return words.map((w) => (shout(w) ? w.split(/(?<=['-])/).map((s) => s[0] + lower(s.slice(1))).join("") : w)).join(" ").replace(/\.$/, "");
}

/**
 * A row of name words as a name, or null. `words`: the ones that are more than an initial. `full`: more than one
 * word. `odd`: one word, alone or with initials ("Alex", "Orion QX"), or four words and more: a person's, a product's
 * or a slogan. `doubt`: its words that are in ALSO_NAMES. `sure`: neither, and no "A" in front that can be an article.
 */
function nameOf(run) {
  const caps = run.every((w) => !/\p{Ll}/u.test(w));
  const all = run.filter((w, i) => !(i > 0 && i < run.length - 1 && PARTICLES.has(bare(w))));
  const words = all.filter((w) => (caps ? flat(w).length > 1 : !isInitials(w)));
  if (!words.length || all.length > 5 || flat(run.join("")).length < 3) return null;
  const doubt = words.filter((w) => ALSO_NAMES.has(bare(w)));
  const odd = words.length < 2 || all.length > 3;
  return { name: printed(run), words, full: all.length > 1, odd, doubt, sure: !odd && !doubt.length && run[0] !== "A" };
}

/** The first `n` characters of a text, without the word they cut. */
function cut(text, n) {
  const t = String(text ?? "");
  return t.length > n ? t.slice(0, n).replace(/\S+$/, "") : t;
}

/** The subjects of a title or heading: the words left when greetings and "portfolio" are taken off both ends. */
function subjectsOf(text) {
  return tidy(cut(text, 400)).replace(NICKNAME, " ").split(BREAK).filter(Boolean).map((part, i) => {
    let words = part.split(" ");
    // "Meet Tanaka" can be somebody's name: the words stay together, and the name needs a second place.
    const both = (w, next, third) => ALSO_NAMES.has(bare(w)) && isCased(next) && !isOther(next) && (!third || /'s?$/i.test(next));
    const greets = ([w, next = "", third]) => (bare(w) === "the" ? BEFORE.has(bare(next)) : BEFORE.has(bare(w)) && !both(w, next, third));
    const of = words.findIndex((w, i) => {
      const before = words.slice(0, i);
      return OF.has(w) && isCased(words[i + 1] ?? "") && before.some((b) => OF_PAGE.test(b)) && before.every((b) => !isCased(b) || isOther(b) || BEFORE.has(bare(b)) || ALSO_NAMES.has(bare(b)));
    });
    words = words.slice(of + 1);
    while (words.length && greets(words)) words = words.slice(1);
    words = words.join(" ").replace(i > 0 || words.join(" ") !== part ? INTRO_NEXT : INTRO_START, "").split(" ");
    // "Alex's Portfolio", "Alex.dev" or "Alex.gg".
    const [, whose, what] = words.join(" ").match(/^(.+?)(?:'s|(?<=s)')(?: (\S+(?: \S+){0,3}))?$/i) ?? [];
    words = (whose ?? words.join(" ")).replace(/(\p{L}{3,})\.\p{L}{2,}$/u, "$1").split(" ").filter(Boolean);
    while (words.length && (AFTER.has(bare(words.at(-1))) || /^v?\d[\d.]*$/i.test(words.at(-1)))) words = words.slice(0, -1);
    return { part, words, owned: Boolean(whose), page: Boolean(whose && (!what || OWN_PAGE.test(what))) };
  });
}

/**
 * The names a title or heading holds, in order. `alone`: nothing else stands between the same two separators, or
 * `beside`: the words next to it. `start`: the text starts with it. `first`: no other subject comes before it.
 * `owned`: something is theirs, `page`: this page is.
 */
function namesIn(text) {
  const subjects = subjectsOf(text);
  const found = [];
  let first = true;
  subjects.forEach(({ part, words, owned, page }, i) => {
    const add = (n) => found.push({ ...n, start: i === 0, first, owned, page });
    if (CJK_NAME.test(part)) {
      // Chinese names have two or three characters, Korean ones mostly three. Four, or two Arabic words, can be anything.
      if (techHits(part) === 0 && !CJK_STOP.test(part)) add({ name: part, words: [part], full: true, alone: true, beside: [], odd: false, doubt: [], sure: /^(?:\p{Script=Han}{2,3}|\p{Script=Hangul}{2,3})(?:\s|$)/u.test(part) });
    } else if (!VIETNAMESE.test(part)) {
      for (const run of runsOf(words)) {
        const n = nameOf(run.words);
        if (n) add({ ...n, alone: run.count === words.length, beside: [words[run.at - 1], words[run.at + run.count]].filter(Boolean) });
      }
    }
    // A handle or an address before the name is still the same person.
    if (words.length && !/^@|\p{L}\.\p{L}{2,}$/u.test(part)) first = false;
  });
  return found;
}

// "I am" and "my name is" in other languages, and not "I am a", "I am from".
const INTRO_FOREIGN = "(?:" + [
  ...["(?:yo )?soy", "me llamo", "mi nombre es", "(?:eu )?sou(?: [oa])?", "me chamo", "(?:o )?meu nome é"],
  ...["je suis", "je m'appelle", "mon nom est", "moi,? c'est", "(?:io )?sono", "mi chiamo", "il mio nome è", "sunt", "mă numesc"],
  ...["ich bin", "ich hei(?:ß|ss)e", "mein name ist", "ik ben", "mijn naam is", "jag (?:är|heter)", "jeg (?:er|heter|hedder)", "(?:minä )?olen", "nimeni on"],
  ...["jestem", "nazywam się", "mam na imię", "jsem", "jmenuji se", "volám sa", "ja sam", "zovem se", "я", "меня зовут", "мене звати"],
  ...["(?:mình|tôi) (?:là|tên là)", "tên (?:mình|tôi) là", "nama saya", "(?:benim )?adım", "ako si"],
].join("|") + ")(?! (?:une?|una|uno|uma?|eine?|een|en|de|di|à) )";
// The words that say it only after a greeting: "Hi, it's Alex", "Merhaba, ben Alex", "Halo, saya Alex".
const INTRO_GREETED = [
  ...["(?:hi|hey|hello)[^\\p{L}\\p{N}]{0,4}(?:it's|this is)", "(?:merhaba|selam)[^\\p{L}\\p{N}]{0,4}ben", "ahoj[^\\p{L}\\p{N}]{0,4}som"],
  ...["(?:halo|hai|hi|hello|perkenalkan)[^\\p{L}\\p{N}]{0,4}(?:saya|aku)", "(?:hei|moi|moikka|tere)[^\\p{L}\\p{N}]{0,4}olen"],
].join("|");
/**
 * "Hi, I'm Alex Kim", "my name is Alex", "soy Alex", "mình là Thu": the page introduces its owner. "Im Alex" only where
 * a sentence starts or after a greeting: a German "im" stands between other words.
 */
const INTRO = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:i\\s?'\\s?a?m|i a?m|iam|(?<=(?:^|[^\\p{L}\\p{N}\\s]|(?<![\\p{L}\\p{N}])(?:hi|hey|hello|there|yo))\\s*)im|my name(?: is|'s)|${INTRO_FOREIGN}|${INTRO_GREETED})(?![\\p{L}\\p{N}'])[\\s,|]*`,
  "giu"
);
/** The same where a subject starts: "Soy Alex Kim" is Alex Kim. The English ones are in BEFORE. "Sou Tanaka" and "Sono Tanaka" can be names. */
const INTRO_START = new RegExp(`^(?!(?:sou|sono|olen) \\S+$)${INTRO_FOREIGN} `, "iu");
const INTRO_NEXT = new RegExp(`^${INTRO_FOREIGN} `, "iu");
const INTRO_HAN = /(?:我是|我叫|(?<!\p{L})(?:I'?\s?a?m|my name is))\s*([\p{Script=Han}]{2,4})(?![\p{Script=Han}])/iu;
/** What may follow one name in an introduction: "I'm Alex and ...". Any other word in small letters makes it a sentence ("I'm Keen on maps"). */
const THEN = new Set("and a an the from aka also or i i'm e y o un une ein eine um uma và".split(" "));
/** And what makes it one with every word in capitals: "I'm Obsessed With Maps", "I'm Super Excited To Share". */
const GOES_ON = new Set("with for about by on at in to of over".split(" "));

/** The words after each introduction in these texts, up to the end of its sentence. */
function* introductions(texts) {
  for (const text of texts) {
    const t = tidy(String(text ?? "").slice(0, 720));
    for (const m of t.matchAll(INTRO)) if (m.index < 600) yield t.slice(m.index + m[0].length).slice(0, 120).split(BREAK)[0].split(" ");
  }
}

/** The name a page's headings or first words introduce its owner by, or null. */
export function introducedName(...texts) {
  for (const words of introductions(texts)) {
    // "I'm A Shopify Expert" with every word in capitals: an article, and not the initial of "A. Kim".
    if (/^(?:a \p{L}{2}|an [aeiou])/iu.test(words.join(" "))) continue;
    const [run] = runsOf(words);
    const n = run?.at === 0 ? nameOf(run.words) : null;
    const next = words[run?.count] ?? "";
    // "I'm Alex's assistant" is not Alex.
    if (n && !/'s?$/.test(words[run.count - 1]) && (/^\p{Ll}/u.test(next) ? n.full || THEN.has(bare(next)) : !GOES_ON.has(bare(next)))) return n.name;
  }
  return texts.map((t) => tidy(t).match(INTRO_HAN)?.[1]).find((h) => h && techHits(h) === 0 && !CJK_STOP.test(h)) ?? null;
}

/**
 * Whether a page names anyone, sure or not: two words that can be a name in its title or heading, one at the start of
 * a title with a role or "portfolio" ("Nilo | Engineer"), or one after "I'm". Loose, as personName.
 */
export function namesSomeone(p) {
  const nameLike = (w) => /^\p{Lu}[\p{L}'.-]{2,}$/u.test(w ?? "") && !PERSON_STOP.has(bare(w)) && !CAPS_STOP.has(bare(w)) && techHits(bare(w)) === 0;
  return (
    Boolean(personName(p.title, p.ogTitle, p.h1)) ||
    (hasRole(p.title) && Boolean(subjectsOf(p.title).find((s) => s.words.length)?.words.every(nameLike))) ||
    [...introductions([p.h1, ...(p.headings ?? []).slice(0, 2), p.text])].some(([first]) => nameLike(first))
  );
}

/** An address without its ending, as letters and digits: "alexkim" for https://alex-kim.dev/. */
function addressOf(url) {
  try {
    const u = new URL(url);
    return flat(`${u.hostname.split(".").slice(0, -1).join(" ")}${u.pathname}`);
  } catch {
    return "";
  }
}

/**
 * The person a page belongs to, or null: a site that passes without a name waits for the owner's review
 * (docs/DISCOVERY.md, "How a name is read"). A full name counts by itself where the title starts with it, and in the
 * main heading when the title only says "portfolio" or a role. Anywhere else, and for one word, a second place has to
 * give it too.
 */
export function pageOwner(p, url) {
  const text = String(p.text ?? "");
  const firstWords = tidy(cut(text, 600));
  const title = namesIn(p.title), preview = namesIn(p.ogTitle), h1 = namesIn(p.h1);
  const intro = [p.h1, ...(p.headings ?? []).slice(0, 2), text];
  // An introduced name ends where its line does, but a heading can have its last word on the next line ("Hi, I'm Alex<br>Kim").
  const opened = introducedName(p.opening), inFull = opened?.includes(" ");
  const said = (inFull ? opened : introducedName(p.h1) ?? opened) ?? introducedName(...intro);
  const address = addressOf(url);
  const copyright = [...text.slice(-20000).matchAll(/(?:©|\bcopyright\b|\(c\))[^.|]{0,60}/giu)].map((m) => line(m[0])).join("|");
  // The description and the end of the page repeat a name, and seldom a slogan.
  const passing = [String(p.description ?? ""), text.slice(600).slice(-300)].map(line).join("|");
  // The page speaks of a person: a role in its title or description, or "I'm" in its first words.
  const role = hasRole(p.title, p.ogTitle);
  const personal = role || hasRole(p.description) || /\b(?:i'?m|i am|my name|about me)\b/i.test(firstWords);

  const shares = (words, name) => Boolean(name) && words.some((w) => flat(w).length > 1 && line(name).includes(line(w)));
  // "Alex" elsewhere on the page backs "Alex Kim", and "Dev" has to be there as well for "Dev Kim".
  const backs = (name, n) => shares(n.words, name) && n.doubt.every((w) => shares([w], name));
  const inAddress = (words) => words.every((w) => address.includes(flat(w)));
  const near = (words) => words.some((w) => flat(w).length > 3 && address.includes(flat(w)));
  // The address spells the name, and not the words beside it as well: react-hook-form.com is not Hook Form's.
  const spelled = (n) => inAddress(n.words) && !n.beside.some((w) => !hasRole(w) && near([w]));
  // A second place: an introduction, the other of title and heading, the address, the copyright line. "Orion QX" stands in all but the first as well.
  const again = (n, others) =>
    backs(said, n) ||
    ((!n.odd || personal) && ((!OPENER.test(n.name) && others.some((o) => o.alone && flat(o.name) === flat(n.name))) || spelled(n) || copyright.includes(line(n.name))));
  /** The full name one place gives. `itself` says when one that starts it counts without a second place. */
  const full = (list, others, itself) => {
    // "ALEX - Alex Kim", or "Alex" in the title and "Alex Kim" in the heading: the longer one is the name in full.
    const short = [...list, ...others].find((n) => n.first && n.alone && !n.full)?.name;
    // "Software Engineer | Alex Kim" is backed by a description that has the name as well.
    const described = (n) => n.alone && n.sure && role && passing.includes(line(n.name));
    return list.find((n) => n.full && ((n.first && n.alone && !OPENER.test(n.name) && itself(n)) || again(n, others) || backs(short, n) || described(n)));
  };
  // The preview title only where the page itself names nobody else: a template's author often stays in it.
  const own = said ?? [...title, ...h1].find((n) => n.alone)?.name;
  const inTitle = full(title, h1, (n) => n.sure || role) ?? full(preview, h1, (n) => (n.sure || role) && (!own || backs(own, n)));
  // The title names nobody ("Portfolio", "Software Engineer in Porto"), or has one word that may be a page as well ("Lantern | Portfolio", not "Alex's Portfolio" or the word that comes after "I'm").
  const plainTitle = (role && !title.some((n) => n.full || n.page || shares(n.words, said))) || subjectsOf(p.title).every((s) => s.words.every((w) => isOther(w) || !isCased(w)));
  const inH1 = full(h1, title, (n) => n.sure && (plainTitle || near(n.words) || passing.includes(line(n.name))));
  // "Alex Moon's Website" can hold a nickname, "Alex K." is short, and "Alex Kims Portfolio" has no apostrophe: a heading that is a name says it better.
  const nickname = inTitle && h1.find((n) => n.sure && n.alone && (inTitle.owned || inTitle.odd ? shares(inTitle.words, n.name) : inTitle.name === `${n.name}s`));
  const name = nickname || (inTitle ?? inH1);
  // "Hi, I'm Alex Kim<br>Berlin": the introduction knows where the name ends.
  if (inFull && name === inH1 && name?.name.startsWith(`${opened} `)) return opened;
  // "Copper Lantern | Web apps" on a page that says "Hi, I'm Alex Kim": a full name introduced beats one nothing else backs.
  if (said?.includes(" ") && !(name && again(name, name === inTitle ? h1 : title))) {
    // With a role beside it the title may be right, and the introduction a sentence ("I Am Detail Oriented"): a third place decides.
    const third = `${copyright}|${passing}`.includes(line(said)) || inAddress(said.split(" "));
    return name && name === inTitle && role && !third ? null : said;
  }
  if (name) return name.name;

  /** "Alex" is Alex Kim where the description starts with that name, or a heading is it. */
  const longer = (word) => {
    const starts = namesIn(p.description).filter((n) => n.first && (n.alone || /^\p{Ll}/u.test(n.beside.at(-1) ?? "")));
    const heads = (p.headings ?? []).slice(0, 3).flatMap(namesIn).filter((n) => n.alone);
    return [...starts, ...heads].find((n) => n.sure && flat(n.words[0]) === flat(word))?.name ?? word;
  };
  // One word is as often a page or a product: the page introduces its owner by it, or the title says a role or whose page
  // it is and the address spells it. The title's first word can be repeated in one of the other places instead.
  const one = title.find((n) => n.alone && !n.full && (n.page || role) && (inAddress(n.words) || (n.start && `${copyright}|${passing}`.includes(line(n.name)))));
  if (one && !shares(one.words, said)) return longer(one.name);
  if (said) return longer(said);

  // A name in small letters or with digits ("alex kim", "nilo04") has to be in the address as well.
  const small = (words) => words.every((w) => /^[\p{L}\p{N}_]+(?:['-][\p{L}\p{N}]+)*$/u.test(w) && !isOther(w)) && words.join("").replace(/\P{L}/gu, "").length > 2;
  const shown = (words) => words.join(" ").replace(/_+/g, " ").replace(/(?<![\p{L}\p{N}])\p{Ll}/gu, (c) => c.toUpperCase());
  const subject = subjectsOf(p.title).find((s) => s.words.length);
  if (subject && small(subject.words)) {
    if (inAddress(subject.words) && (subject.page || hasRole(p.title) || /\b(?:home ?page|about me)\b/i.test(p.title))) return shown(subject.words);
    if (flat(p.title) === flat(p.h1) && near(subject.words) && personal) return shown(subject.words);
  }
  for (const words of introductions(intro)) {
    const end = words.findIndex((w) => THEN.has(bare(w)) || isOther(w));
    const row = end < 0 ? words : words.slice(0, end);
    if (small(row) && inAddress(row)) return shown(row);
  }
  // In the page's first words only what the address spells out too: two capitalised words there usually are its menu.
  return namesIn(firstWords).find((n) => n.words.length > 1 && spelled(n))?.name ?? null;
}
