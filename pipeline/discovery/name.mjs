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
// A name in Chinese characters or Hangul, alone as the first part of a title or heading ("林晓雨", "김하늘").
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
  "clive olive charity chasity chastity felicity preity trinity verity serenity purity nation genevive aimable sive shive bible bless loveless lawless harless bayless wheless harkless chambless corless pless powless mccandless blankenship blankinship winship ware boulware taware zaware gaware couture sture bonaventure venable marable grable schaible wible weible garrity gerrity mcgarity mcgarrity cassity moriarity dority baity chism hession fation oltion markovics petrovics jankovics maity".split(" ")
);
/** Words that are names as well as roles, technologies or small words, or that slogans use, beside a word that is only a name: "Dev Tanaka", "Will Tanaka", "Alex Young". */
const ALSO_NAMES = new Set("dev maya meet art will can do go you junior im an he my so in to best light grant may more young chi ola sono sou saya vida sales low see soon post head strong still small her read back made say try even quick happy success merry rust swift vue seo catia power bi brand self hard fresh solo".split(" "));
/** Of these, the ones that also stand before a name or a thing: "Meet Alex", "My Canvas". */
const OPENER = /^(?:meet|my|an|in|to|so|best) /i;

/** Small words inside a name: "Ana de la Cruz", "Omar bin Said", "Eva van der Berg". */
const PARTICLES = new Set("de da do dos das di del della der den van von vom zu ter ten la le los las el al ul ud ur bin bint binti ibn abu ben".split(" "));
// What stands before or after a name in the same breath: "Hi, I'm Alex Kim", "Portfolio of Alex Kim", "Alex Kim Personal Website".
const BEFORE = new Set(`${PORTFOLIO} hi hey hello hola olá ola oi salut bonjour hallo ciao howdy there welcome to of by from about meet i'm i im am it's this is my name me dr mr mrs ms prof eng engr ing er ir arq lic personal official website site homepage home page blog resume résumé cv curriculum vitae`.split(" "));
const AFTER = new Set(`${PORTFOLIO} personal official website websites web site sites webpage webpages homepage home page pages products projects blog resume résumé cv curriculum vitae profile online digital space dev art phd msc bsc mba`.split(" "));
/** Page and shop words that are also surnames when they have an accent, so compared letter for letter ("Kim Pages", not "Kim Pagès"). */
const PAGE_WORDS = new Set("pages products plan plans standard".split(" "));
/** "I've", "we're", "let's", "don't": the word after a name starts a sentence. */
const CONTRACTION = /^(?:(?:i|we|you|they|he|she|it|that|what|who|here|there|how|where|let)'(?:m|ve|ll|d|s|re)|\p{L}+n't)$/iu;
/** The last word of a company's name: "Red Lantern Technologies" is no Red Lantern. */
const FIRM = new Set("technologies technology solutions studio studios lab labs agency systems inc ltd llc gmbh corp corporation company group consulting productions media software ventures partners holdings analytics enterprises industries services games concept concepts foundation school university college academy institute".split(" "));
/** What stands before a place or an employer: "Engineer in San Diego", "Filmmaker em São Paulo", "Designer at Acme Foods". */
const PLACE_BEFORE = new Set("in em en at à aus bei chez from near dans @".split(" "));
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
/**
 * Words in Chinese and Korean as short as a name: hello, welcome, works, resume, about, blog, projects, notes, "a student",
 * "-er"; and ones that start like a family name: plan, efficient, safe, install, game, finance, article, program, summary,
 * and in Korean my, our, junior, newcomer, planner, marketer, researcher, mobile, server, service, image, story.
 */
const CJK_STOP =
  /[你您]好|大家好|[早午晚]安|哈[喽囉啰]|[欢歡]迎|^안녕$|作品|简历|关于|博客|个人|项目|笔记|前端|后端|开发|学生|一[名个位]|[我网站页]|[师员者]$|소개|블로그|이력서|백엔드|方[案法向]|高[级效]|安[全装]|关注|[游遊][戏戲]|万物|金融|文[章档件化字]|程序|简介|管理|路[由线]|向量|单页|华丽|^나의$|^우리|개발|디자|신입|경력|기획|마케|연구|주니어|유튜|사진|공학|전공|모바일|서버|서비스|이미지|이야기|영상/u;
/** Vietnamese roles and page parts, whose words are names one by one: "Lập trình viên" is a programmer, "Sinh viên" a student. */
const VIETNAMESE =
  /lập trình|kỹ (?:sư|năng)|sinh viên|thiết kế|phát triển|giới thiệu|dự án|trang (?:chủ|web)|cá nhân|xin chào|chào (?:bạn|mừng)|về (?:tôi|mình)|sản phẩm|liên hệ|học vấn|kinh nghiệm|năng lực|chứng chỉ|sở thích|mục tiêu|bài viết|công nghệ|thông tin|khoa học|đại học|xem thêm|đang tải/i;

/** "'s portfolio", "'s site" and "resume" after a Chinese or Korean name. */
const OWN_PAGE_CJK = /(?:的|의)?\s?(?:(?:个人|個人)?(?:主页|主頁|网站|網站|博客|作品集|简历|履歷)|포트폴리오|홈페이지|블로그|이력서)$/u;

/** Family names. A Chinese or Korean name starts with one, and a phrase as short as a name seldom does: "创造" is "to create", "招聘方" a recruiter. */
const HAN_FAMILY = new RegExp(
  "^(?:" +
    "欧阳|歐陽|司马|司馬|上官|诸葛|諸葛|司徒|东方|東方|独孤|獨孤|南宫|南宮|夏侯|皇甫|尉迟|尉遲|公孙|公孫|慕容|令狐|长孙|長孫|宇文|轩辕|軒轅|端木|" +
    "佐藤|鈴木|高橋|田中|伊藤|渡辺|渡邊|山本|中村|小林|加藤|吉田|山田|佐々木|山口|松本|井上|木村|斎藤|清水|山崎|森田|池田|橋本|阿部|石川|石井|小川|前田|岡田|長谷川|藤田|後藤|近藤|村上|遠藤|青木|坂本|福田|太田|西村|藤井|金子|岡本|藤原|中島|中野|原田|松田|竹内|小野|田村|中山|和田|石田|上田|内田|柴田|酒井|宮崎|横山|高木|安藤|宮本|大野|小島|谷口|今井|丸山|増田|杉山|村田|大塚|新井|小山|平野|藤本|河野|上野|野口|武田|松井|千葉|菅原|久保|松尾|岩崎|桜井|野村|木下|菊地|佐野|大西|杉本|" +
    "[王李张張刘劉陈陳杨楊黄黃赵趙吴吳周徐孙孫马馬朱胡郭何高林罗羅郑鄭梁谢謝宋唐许許韩韓冯馮邓鄧曹彭曾肖萧蕭田董袁潘于蒋蔣蔡余杜叶葉程苏蘇魏吕呂丁任沈姚卢盧姜崔钟鍾谭譚陆陸汪范石廖贾賈夏韦韋付傅方白邹鄒孟熊秦邱江尹薛闫閆段雷侯龙龍史陶黎贺賀顾顧毛郝龚龔邵万萬钱錢严嚴覃武戴莫孔向汤湯洪温溫康施文牛樊葛邢安齐齊易乔喬伍庞龐颜顏倪庄莊聂聶章鲁魯岳翟殷詹申欧歐耿关關兰蘭焦俞左柳甘祝包宁寧符舒阮柯纪紀梅童凌毕畢单單裴霍涂塗苗谷盛曲翁冉骆駱蓝藍路游辛靳管柴蒙鲍鮑华華喻祁蒲房滕屈饶饒牟艾尤阳陽穆卓缪繆简簡麦麥窦竇岑党黨费費卜冷晏席卫衛柏宗瞿桂佟臧闵閔苟邬鄔边邊姬仇栾欒隋刁沙荣榮巫寇桑郎甄丛叢仲虞敖巩鞏佘池查邝鄺封谈談匡鞠惠荆荊郁楚楼樓])",
  "u"
);
const HANGUL_FAMILY = /^(?:남궁|황보|제갈|선우|독고|사공|서문|[김이박최정강조윤장임한오서신권황안송전홍유고문양손배백허남심노하곽성차주우구나민류진지엄채원천방공현함변염여추도소석선설마길연위표명기반라왕금옥육인맹제모탁국어은편용예경봉사부가복태목형두감음빈동온호범좌팽승간])/u;
/** Two to four words in a script without capitals: "רות כהן", "سارة أحمد". Nothing in their letters says that they are a name. */
const NO_CAPITALS = /^(?:[\p{Script=Hebrew}\p{M}'"־׳״]{2,14}(?: [\p{Script=Hebrew}\p{M}'"־׳״]{2,14}){1,3}|[\p{Script=Arabic}\p{M}\u200c]{2,14}(?: [\p{Script=Arabic}\p{M}\u200c]{2,14}){1,3}|[\p{Script=Devanagari}\p{M}]{2,16}(?: [\p{Script=Devanagari}\p{M}]{2,16}){1,3}|[\p{Script=Bengali}\p{M}]{2,16}(?: [\p{Script=Bengali}\p{M}]{2,16}){1,3}|[\p{Script=Tamil}\p{M}]{2,20}(?: [\p{Script=Tamil}\p{M}]{2,20}){1,3}|[\p{Script=Thai}\p{M}]{2,20}(?: [\p{Script=Thai}\p{M}]{2,20}){1,2}|[\p{Script=Georgian}]{2,16}(?: [\p{Script=Georgian}]{2,18}){1,2})$/u;
/** Words of a page in those scripts: portfolio, home page, about me, my work, projects, welcome, contact, résumé, website, developer, designer, company, studio, services, shop. */
const NO_CAPITALS_STOP =
  /תיק|עבודות|הבית|אודות|עליי|עמוד|אתר|פרויקט|ברוכ|שלום|קשר|חיים|מפתח|מעצב|פיתוח|עיצוב|סטודיו|חברת|שירות|חנות|תוכנה|הנדס|معرض|أعمال|اعمال|الرئيسية|الصفحة|نبذة|حول|مرحب|أهلا|تواصل|اتصل|مشاريع|مشروع|سيرة|السيرة|موقع|مصمم|شركة|تصميم|تطوير|برمجة|خدمات|متجر|حلول|نمونه|درباره|خانه|صفحه|توسعه|طراح|برنامه|شرکت|پروژه|رزومه|وب|سایت|سلام|خوش|فروشگاه|پورتفو|بورتفو|पोर्टफोलियो|परियोजना|मेरा|मेरी|मेरे|नमस्ते|स्वागत|डेवलपर|वेबसाइट|পোর্টফোলিও|প্রকল্প|আমার|স্বাগত|ডেভেলপার|போர்ட்ஃபோலியோ|வணக்கம்|พอร์ต|ผลงาน|สวัสดี|ยินดี|นักพัฒนา|เว็บ|პორტფოლიო|გამარჯობა/u;
/** Whether a part of a title is a name in Chinese, Korean or another script without capitals: "sure", "maybe" (another place has to give it too) or null. */
function otherScript(part) {
  if (techHits(part) > 0) return null;
  if (NO_CAPITALS.test(part)) return NO_CAPITALS_STOP.test(part) ? null : "maybe";
  // "Lantern AI" after four signs is a product; "KEL" or "Haneul" beside a name is the name again.
  if (!CJK_NAME.test(part) || CJK_STOP.test(part) || /\s\p{Lu}{2}$/u.test(part)) return null;
  const [name] = part.split(/\s/);
  const family = HAN_FAMILY.exec(name)?.[0] ?? HANGUL_FAMILY.exec(name)?.[0];
  if (name.length > 3) return family && family.length > 1 ? "maybe" : null;
  // Without a family name it can be what somebody calls themselves, or any word.
  return family && name.length > family.length ? "sure" : "maybe";
}

const isInitials = (w) => /^(?:\p{Lu}\.?){1,3}$/u.test(w);
const isCased = (w) => isInitials(w) || /^(?:(?:al|el|ul|ud|d|l)['-]|de|di|du|la|le|van|von)?\p{Lu}[\p{L}\p{M}]*(?:['-]+\p{L}[\p{L}\p{M}]*)*\.?$/u.test(w);
/** Whether names are not made of this word, or of either half of a hyphenated one ("Co-Founder", "Full-Stack"; the "seo" of "Min-seo" is no technology). */
const isOther = (w) => {
  const word = bare(w).replace(/^seo-|-seo$/, "");
  if (CONTRACTION.test(word) || PAGE_WORDS.has(word)) return true;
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
 * word. `odd`: one word, alone or with initials ("Alex", "Orion QX"), or four words and more without them: a person's, a product's
 * or a slogan. `doubt`: its words that are in ALSO_NAMES. `sure`: neither, and no "A" in front that can be an article.
 */
function nameOf(run) {
  const caps = run.every((w) => !/\p{Ll}/u.test(w));
  const all = run.filter((w, i) => !(i > 0 && i < run.length - 1 && PARTICLES.has(bare(w))));
  const words = all.filter((w) => (caps ? flat(w).length > 1 : !isInitials(w)));
  if (!words.length || all.length > 5 || flat(run.join("")).length < 3) return null;
  const doubt = words.filter((w) => ALSO_NAMES.has(bare(w)));
  const odd = words.length < 2 || words.length > 3;
  // "A V Alex Kim" has two initials, and "A Harbour Wrangler" an article.
  return { name: printed(run), words, full: all.length > 1, odd, doubt, sure: !odd && !doubt.length && (run[0] !== "A" || isInitials(run[1])) };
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
 * `owned`: something is theirs, `page`: this page is. `opens`: no word stands before it. `firm`: the word after it makes
 * it a company's. `unsaid`: words in a script without capitals that nothing shows to be a name yet.
 */
function namesIn(text) {
  const subjects = subjectsOf(text);
  const found = [];
  let first = true;
  subjects.forEach(({ part, words, owned, page }, i) => {
    const add = (n) => found.push({ ...n, start: i === 0, first, owned, page });
    // "林晓雨的作品集", "김하늘 포트폴리오"
    const name = part.replace(OWN_PAGE_CJK, "");
    if (CJK_NAME.test(name) || NO_CAPITALS.test(name)) {
      const is = otherScript(name);
      if (is) add({ name, words: [name], full: true, alone: true, opens: true, beside: [], odd: false, doubt: [], sure: is === "sure", unsaid: is !== "sure" });
    } else if (!VIETNAMESE.test(part)) {
      for (const run of runsOf(words)) {
        const n = nameOf(run.words);
        const before = words[run.at - 1] ?? "", after = words.slice(run.at + run.count);
        // "Engineer in San Diego": a place.
        if (n && !PLACE_BEFORE.has(before.toLowerCase())) add({ ...n, firm: FIRM.has(bare(run.words.at(-1))) || (after.length === 1 && FIRM.has(bare(after[0]))), alone: run.count === words.length, opens: run.at === 0, beside: [before, after[0]].filter(Boolean) });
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
  `(?<![\\p{L}\\p{N}])(?:i\\s?'\\s?a?m|i a?m|iam|(?<=(?:^|[^\\p{L}\\p{N}\\s]|(?<![\\p{L}\\p{N}])(?:hi|hey|hello|there|yo))\\s*)im|my name(?: is|'s)|${INTRO_FOREIGN}|${INTRO_GREETED})(?![\\p{L}\\p{N}'])[\\s,|]*|我[是叫]\\s*(?=\\p{Script=Latin})`,
  "giu"
);
/** The same where a subject starts: "Soy Alex Kim" is Alex Kim. The English ones are in BEFORE. "Sou Tanaka" and "Sono Tanaka" can be names. */
const INTRO_START = new RegExp(`^(?!(?:sou|sono|olen) \\S+$)${INTRO_FOREIGN} `, "iu");
const INTRO_NEXT = new RegExp(`^${INTRO_FOREIGN} `, "iu");
const INTRO_HAN = /(我是|我叫|(?<!\p{L})(?:I'?\s?a?m|my name is))\s*([\p{Script=Han}]{2,4})(?![\p{Script=Han}])/iu;
/** "My name is" in Hebrew, Arabic and Persian ("I am" is as often followed by a role), and two or three words up to the end of the sentence. */
const INTRO_NO_CAPITALS = /(?<!\p{L})(?:שמי|קוראים לי|اسمي|اسم من|نام من)\s+([\p{L}\p{M}\u200c]+(?: [\p{L}\p{M}\u200c]+){1,2}?)(?= ?(?:[^\p{L}\p{M}\s]|$)| (?:و|است|هستم|ואני) )/u;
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
  for (const t of texts.map(tidy)) {
    const [, says, han = ""] = t.match(INTRO_HAN) ?? [];
    const is = otherScript(han);
    // "我是" (I am) also comes before a role, so there the word has to start with a family name.
    if (is === "sure" || (is && says !== "我是")) return han;
    const other = t.match(INTRO_NO_CAPITALS)?.[1];
    if (other && otherScript(other)) return other;
  }
  return null;
}

/** The full names after "I am" anywhere on a page. Below its first words that is as often a customer who is quoted, so one alone decides nothing. */
function lateIntroductions(text) {
  const found = [];
  for (const m of text.slice(0, 40000).matchAll(/(?<![\p{L}\p{N}])(?:I\s?['’]\s?m|I am|my name is)\s+([^.!?|]{3,60})/giu)) {
    const words = tidy(m[1]).split(BREAK)[0].split(" ");
    const [run] = runsOf(words);
    const n = run?.at === 0 ? nameOf(run.words) : null;
    if (n?.sure && !/'s?$/.test(words[run.count - 1]) && !GOES_ON.has(bare(words[run.count] ?? ""))) found.push(n);
  }
  return found;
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

/** An address without its ending, as letters and digits: "alexkim" for https://alex-kim.dev/. `site` leaves the path out. */
function addressOf(url) {
  try {
    const u = new URL(url);
    const site = u.hostname.split(".").slice(0, -1).join(" ");
    return { site: flat(site), address: flat(`${site}${u.pathname}`) };
  } catch {
    return { site: "", address: "" };
  }
}

/** Whether a description opens with this Chinese or Korean name as somebody's: "晓林的个人网站", "晓林（Xiaolin）", "认识晓林：". */
function introduces(about, name) {
  const rest = about.replace(/^(?:认识|認識|我是|我叫)/u, "");
  return rest.startsWith(name) && /^\s?(?:的(?:个人|個人|网站|網站|主页|主頁|博客|作品)|[（(：:]|$)/u.test(rest.slice(name.length));
}

/** Portfolio, personal site, résumé, developer, engineer and designer in the languages without capitals. */
const SOMEBODYS =
  /作品|个人|個人|简历|履歷|开发者|開發者|工程[师師]|设计师|設計師|포트폴리오|개발자|디자이너|תיק עבודות|מפתח|מעצב|מהנדס|معرض [أا]عمال|بورتفوليو|مطور|مصمم|مهندس|نمونه.?کار|پورتفولیو|توسعه.?دهنده|طراح|पोर्टफोलियो|डेवलपर|পোর্টফোলিও|ডেভেলপার|พอร์ต|นักพัฒนา|პორტფოლიო/u;

/** What says that a page speaks of a person: a form of address before the title, a trade no program has, a sentence with "I". */
const FORM_OF_ADDRESS = /^(?:prof(?:essor)?|dr|mrs?|ms|д-р)(?!\p{L})/iu;
const TRADE = /\b(?:actor|actress|filmmaker|photographer|writer|author|musician|professor|lecturer|teacher|founder|graduate)\b/i;
const FIRST_PERSON = /\b(?:i'?m|i am|i've|my name|about me|i (?:build|make|write|design|develop|create|study|work|love|like))\b/i;
/** A copyright line. The dot of an initial or of "Prof." does not end it: "© 2026 Alex B. Kim". */
const COPYRIGHT = /(?:©|\bcopyright\b|\(c\))(?:[^.|]|(?<=(?<!\p{L})(?:\p{L}|prof|dr|mrs?|ms|md))\.){0,60}/giu;

/**
 * The person a page belongs to, or null: a site that passes without a name waits for the owner's review
 * (docs/DISCOVERY.md, "How a name is read"). A full name counts by itself where the title starts with it, and in the
 * main heading when the title only says "portfolio" or a role. Anywhere else, and for one word, a second place has to
 * give it too. A full name that two places give beats a brand or a project that only the title has.
 */
export function pageOwner(p, url) {
  const text = String(p.text ?? "");
  const firstWords = tidy(cut(text, 600));
  const title = namesIn(p.title), preview = namesIn(p.ogTitle), h1 = namesIn(p.h1);
  const intro = [p.h1, ...(p.headings ?? []).slice(0, 2), text];
  // An introduced name ends where its line does, but a heading can have its last word on the next line ("Hi, I'm Alex<br>Kim").
  const opened = introducedName(p.opening), inFull = opened?.includes(" ");
  const said = (inFull ? opened : introducedName(p.h1) ?? opened) ?? introducedName(...intro);
  const { site, address } = addressOf(url);
  const credits = [...text.slice(-20000).matchAll(COPYRIGHT)].map((m) => m[0]);
  const copyright = credits.map(line).join("|");
  // The description and the end of the page repeat a name, and seldom a slogan.
  const about = tidy(p.description).replace(NICKNAME, " ");
  const passing = [about, text.slice(600).slice(-300)].map(line).join("|");
  // The page speaks of a person: a role in its title or description, or "I'm" in its first words.
  const role = hasRole(p.title, p.ogTitle);
  const personal = role || hasRole(about) || TRADE.test(about) || FORM_OF_ADDRESS.test(tidy(p.title)) || FIRST_PERSON.test(firstWords);

  const shares = (words, name) => Boolean(name) && words.some((w) => flat(w).length > 1 && line(name).includes(line(w)));
  // "Alex" elsewhere on the page backs "Alex Kim", and "Dev" has to be there as well for "Dev Kim".
  const backs = (name, n) => shares(n.words, name) && n.doubt.every((w) => shares([w], name));
  const inAddress = (words) => words.every((w) => address.includes(flat(w)));
  const near = (words) => words.some((w) => flat(w).length > 3 && address.includes(flat(w)));
  // The address spells the name, and not the words beside it as well: react-hook-form.com is not Hook Form's.
  const spelled = (n) => inAddress(n.words) && !n.beside.some((w) => !hasRole(w) && near([w]));
  // A second place: an introduction, the other of title and heading, the address, the copyright line. "Orion QX" stands in all but the first as well.
  const again = (n, others) => {
    if (backs(said, n) || (n.unsaid && introduces(about, n.name))) return true;
    // A project has its name in the title and the heading as well, so the page has to say too that it is somebody's.
    if ((n.odd && !personal) || (n.unsaid && !personal && !SOMEBODYS.test(`${p.title} ${about}`))) return false;
    if (!OPENER.test(n.name) && others.some((o) => o.alone && flat(o.name) === flat(n.name))) return true;
    return !n.firm && (spelled(n) || copyright.includes(line(n.name)));
  };
  // "Alex Lee Mira Kim" in the title, and the heading calls the same person "Alex Kim".
  const shortened = (n, others) => n.words.length > 2 && !n.firm && others.some((o) => o.alone && o.sure && o.words.every((w) => shares([w], n.name)));
  // "Copper Lantern Studio - Quiet Morning Light": what follows a company's name is its slogan, unless the page says who that is.
  const slogan = (n) => title[0]?.firm && title.some((o) => o.name === n.name) && !backs(said, n) && !about.includes(n.name) && !copyright.includes(line(n.name));
  /** The full name one place gives. `itself` says when one that starts it counts without a second place. */
  const full = (list, others, itself) => {
    // "ALEX - Alex Kim", or "Alex" in the title and "Alex Kim" in the heading: the longer one is the name in full.
    const short = [...list, ...others].find((n) => n.first && n.alone && !n.full)?.name;
    // "Software Engineer | Alex Kim" is backed by a description that has the name as well.
    const described = (n) => n.alone && n.sure && (role || hasRole(about)) && passing.includes(line(n.name));
    return list.find((n) => n.full && !slogan(n) && ((n.first && n.alone && !OPENER.test(n.name) && itself(n)) || again(n, others) || shortened(n, others) || backs(short, n) || described(n)));
  };
  // The preview title only where the page itself names nobody else: a template's author often stays in it.
  const own = said ?? [...title, ...h1].find((n) => n.alone)?.name;
  const inTitle = full(title, h1, (n) => n.sure || (role && !n.unsaid)) ?? full(preview, h1, (n) => (n.sure || (role && !n.unsaid)) && (!own || backs(own, n)));
  // The title names nobody ("Portfolio", "Software Engineer in Porto"), or has one word that may be a page as well ("Lantern | Portfolio", not "Alex's Portfolio" or the word that comes after "I'm").
  const plainTitle = (role && !title.some((n) => n.full || n.page || shares(n.words, said))) || subjectsOf(p.title).every((s) => s.words.every((w) => isOther(w) || !isCased(w)));
  const inH1 = full(h1, title, (n) => n.sure && (plainTitle || near(n.words) || passing.includes(line(n.name))));
  // "Alex Moon's Website" can hold a nickname, "Alex K." is short, and "Alex Kims Portfolio" has no apostrophe: a heading that is a name says it better, unless it only leaves a part out.
  const shorter = (n) => n.words.length < inTitle.words.length && n.words.every((w) => shares([w], inTitle.name));
  const nickname = inTitle && h1.find((n) => n.sure && n.alone && !shorter(n) && (inTitle.owned || inTitle.odd ? shares(inTitle.words, n.name) : inTitle.name === `${n.name}s`));
  const name = nickname || (inTitle ?? inH1);
  // "Hi, I'm Alex Kim<br>Berlin": the introduction knows where the name ends.
  if (inFull && name === inH1 && name?.name.startsWith(`${opened} `)) return opened;

  // The places that give a full name each on their own: title, main heading (or an introduction anywhere), the start of the
  // description, the copyright line, and the site's address with one of its longer words.
  const signed = credits.flatMap((c) => namesIn(c.replace(/©|\(c\)|\bcopyright\b|\ball rights reserved(?: by)?|\d[\d\s–-]*/giu, " "))).filter((n) => n.first && n.opens);
  const described = namesIn(about).filter((n) => n.first && n.opens);
  const met = lateIntroductions(text);
  const given = (n, list) => list.some((o) => !o.firm && flat(o.name) === flat(n.name));
  const places = (n) => {
    const spoken = [
      title.some((o) => o.alone && given(n, [o])),
      h1.some((o) => o.alone && given(n, [o])) || flat(said ?? "") === flat(n.name) || given(n, met),
      given(n, described),
    ].filter(Boolean).length;
    // A footer's next link can run into the name after "©", so that line and the address alone do not make two.
    return spoken && spoken + Number(given(n, signed)) + Number(n.words.some((w) => flat(w).length > 4 && site.includes(flat(w))));
  };
  // Four words are more often a sentence than a name, so they need a third place.
  const enough = (n) => places(n) > (n.words.length > 3 ? 2 : 1);
  // Of two names in as many places, the one that signs the page is the person's.
  const before = (a, b) => places(b) - places(a) || Number(given(b, signed)) - Number(given(a, signed));
  const [stated] = [...title, ...h1, ...described, ...signed, ...met]
    .filter((n) => (n.sure || n.words.length > 3) && !n.doubt.length && n.full && !n.firm && !n.unsaid && !OPENER.test(n.name) && !slogan(n) && enough(n))
    .sort(before);
  // "Copper Lantern" in the title, and Alex Kim in the description and the copyright line: the page is Alex Kim's.
  // "Alex Lee Kim" there and "Alex Kim Rivera" here are one person.
  const same = (a, b) => flat(a.words[0]) === flat(b.words[0]) || a.words.every((w) => shares([w], b.name)) || b.words.every((w) => shares([w], a.name));
  const brand = (n) => !backs(said, n) && !n.beside.includes(stated.name) && !given(n, described) && !same(n, stated) && before(n, stated) > 0;
  if (stated && name && brand(name)) return stated.name;
  // "Copper Lantern | Web apps" on a page that says "Hi, I'm Alex Kim": a full name introduced beats one nothing else backs.
  if (said?.includes(" ") && !(name && again(name, name === inTitle ? h1 : title))) {
    // With a role beside it the title may be right, and the introduction a sentence ("I Am Detail Oriented"): a third place decides.
    const third = `${copyright}|${passing}`.includes(line(said)) || inAddress(said.split(" "));
    return name && name === inTitle && role && !third ? null : said;
  }
  if (name) return name.name;

  /** "Alex" is Alex Kim where the description or the copyright line starts with that name, or a heading is it. */
  const longer = (word) => {
    const starts = namesIn(p.description).filter((n) => n.first && (n.alone || /^\p{Ll}/u.test(n.beside.at(-1) ?? "")));
    const heads = [...(p.headings ?? []).slice(0, 3).flatMap(namesIn), ...signed].filter((n) => n.alone);
    return [...starts, ...heads].find((n) => n.sure && flat(n.words[0]) === flat(word))?.name ?? word;
  };
  // One word is as often a page or a product: the page introduces its owner by it, or the title says a role or whose page
  // it is and the address spells it. The title's first word can be repeated in one of the other places instead.
  const one = title.find((n) => n.alone && !n.full && (n.page || role) && (inAddress(n.words) || (n.start && `${copyright}|${passing}`.includes(line(n.name)))));
  if (one && !shares(one.words, said)) return stated?.name ?? longer(one.name);
  if (said) return longer(said);
  if (stated) return stated.name;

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
  return namesIn(firstWords).find((n) => n.words.length > 1 && !n.firm && spelled(n))?.name ?? null;
}
