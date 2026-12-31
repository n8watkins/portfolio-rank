// Whose page is it? The names discovery reads, and the sites it must not list by itself, from the
// re-check of its first trial week (2026-12-21): menus read as people ("Leaderboards Teams Plugins",
// wakatime.com), products, single project pages and template demos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { introducedName, pageOwner } from "../pipeline/discovery/name.mjs";
import { confidence, signalsOf } from "../pipeline/discovery/confidence.mjs";

const page = (title, text = "", h1 = "", headings = [h1]) => ({ title, h1, headings, text });

test("a menu, a product or a trade is not a person's name", () => {
  const none = [
    [page("WakaTime - Personal coding stats for developers", "Toggle navigation WakaTime Leaderboards Teams Plugins Docs Log In"), "https://wakatime.com/"],
    [page("React Hook Form - Performant React Form Validation Library", "Skip to content React Hook Form Get Started"), "https://react-hook-form.com/"],
    [page("TaskFord | Project planned. Team aligned.", "TaskFord Platform VIEWS Table Kanban Gantt Scheduler"), "https://taskford.com/en"],
    [page("Nuxt: The Full-Stack Vue Framework", "Showcase Nuxters Updates"), "https://nuxt.com/"],
  ];
  for (const [p, url] of none) assert.equal(pageOwner(p, url), null, url);
});

test("a menu on a person's own page does not replace the name in the title or heading", () => {
  const is = (name, p, url) => assert.equal(pageOwner(p, url), name);
  is("Abhishek", page("Abhishek | Backend Engineer", "Shadow Distributed systems"), "https://abhishek.win/");
  is("Suprit U", page("Suprit U — Backend & AI Engineer", "Suprit U Zero Trust"), "https://suprit-u.github.io/");
  is("Gangadhara K V", page("Gangadhara K V — Python Dev | Student Portfolio", "Technologies Explored"), "https://gangadhara-k-v-portfolio.vercel.app/");
  is("Pragati Swami", page("Pragati | Portfolio", "Know Me", "Hi, I'm Pragati Swami"), "https://pragatiswami421.github.io/my-portfolio-website");
  is("Jane Doe", page("Web Developer | Jane Doe", "Home About"), "https://janedoe.dev/");
});

test("a name found only in the page's text counts when the address has it", () => {
  const text = "Welcome. Elyas Al Abbasi builds things";
  assert.equal(pageOwner(page("My Website", text), "https://elyasalabbasi1-maker.github.io/my-website"), "Elyas Al Abbasi");
  assert.equal(pageOwner(page("My Website", text), "https://example-site.dev/"), null);
});

test("an introduction gives the name, not the words after it", () => {
  assert.equal(introducedName("Hi, I'm Neeraj"), "Neeraj");
  assert.equal(introducedName("Hola, soy Taratara"), "Taratara");
  assert.equal(introducedName("I'm building tools for teams"), null);
  assert.equal(introducedName("I am a developer"), null);
});

test("a project's page, a demo and a school go to the owner's review", () => {
  const clear = {
    title: "Jane Rivera | Software Engineer", description: "I build web apps with React and TypeScript.", person: "Jane Rivera", contact: true, repoLinks: 3,
    text: "Hi, I'm Jane Rivera, a software engineer. Projects, experience and contact below. ".repeat(10), textChars: 900, headings: ["Projects"], finalUrl: "https://janerivera.dev/",
  };
  const why = (e) => confidence(signalsOf({ ...clear, ...e }, { field: "software" })).why;
  assert.deepEqual(why({}), []);
  assert.deepEqual(why({ finalUrl: "https://janerivera.dev/projects/orion" }), ["project"]);
  assert.deepEqual(why({ finalUrl: "https://janerivera.dev/projects" }), []);
  assert.deepEqual(why({ finalUrl: "https://career-portfolio-demo.vercel.app/" }), ["demo"]);
  assert.deepEqual(why({ text: `Fictional demo Use this template ${clear.text}` }), ["demo"]);
  assert.deepEqual(why({ title: "Best Computer Training Institute in Yamuna Vihar" }), ["organisation"]);
});

// The first 50 approved sites were opened by hand on 2026-12-30, and 7 had a name that was not the person's. The shapes of
// those pages, with made-up names.
const full = (fields) => ({ title: "", ogTitle: "", description: "", h1: "", headings: [], opening: "", text: "", ...fields });
const reads = (cases) => {
  for (const [name, url, fields] of cases) assert.equal(pageOwner(full(fields), url), name, `${fields.title} (${url})`);
};

test("the seven wrong names of the first 50 approved sites read as the person", () => {
  reads([
    // Read as two words of the menu and the heading: "Lisbon Building".
    ["Oduya M K", "https://oduya-mk-portfolio.example.site/", { title: "Oduya M K · Full Stack Developer", h1: "Building software that lasts", text: "Oduya M K Lisbon Building software that lasts" }],
    // Read as "One Ab": the studio is written like a name, and the person comes later on the page.
    ["Tomas Aldervane", "https://q-one-ab-website.tomasaldervane.workers.dev/", { title: "Q-ONE AB SOLUTIONS | Software & AI studio, Porto", h1: "Software that works", text: `Q-ONE AB SOLUTIONS Services Work ${"We build and maintain systems. ".repeat(40)} I am Tomas Aldervane, a software engineer in Porto.` }],
    // Read as "Let's Make Move".
    ["Oren Vale", "https://orenvale123.github.io/space-portfolio", { title: "Oren Vale Portfolio", h1: "Let's Make Ideas Move", text: "Let's Make Ideas Move About Skills Projects" }],
    // Read as "Hook Form", from a list of tools.
    ["林晓雨", "https://xylin.github.io/", { title: "林晓雨｜前端工程師作品集", h1: "林晓雨 前端 工程師", description: "林晓雨,前端工程師。", text: "林晓雨 前端 工程師 React Hook Form" }],
    // Read as "Revit P-": the page is in Hebrew.
    ["נועם ברקת", "https://noam-portfolio.example.app/", { title: "נועם ברקת · תיק עבודות", h1: "נועם ברקת", description: "תיק עבודות של נועם ברקת", text: "נועם ברקת Revit Photoshop" }],
    // Read as "Magic Archive": the owner goes by a handle.
    ["Miloqx", "https://miloqx.github.io/", { title: "miloqx · 星光城堡", h1: "星光城堡", text: "星光城堡 Star Archive 你好，我是 miloqx，喜欢写代码。" }],
    // Read as "Nora Aldervane Pages".
    ["Nora Aldervane", "https://noraaldervane.github.io/", { title: "Nora Aldervane Pages", h1: "Hi, I'm Nora Aldervane.", text: "Hi, I'm Nora Aldervane. I study maps." }],
  ]);
});

test("a name keeps its last part, its initials and its form of address", () => {
  reads([
    ["Sami Abd El Nour", "https://samiabd.dev/", { title: "Sami Abd El Nour | AI Engineer", h1: "Sami Abd El Nour" }],
    ["Lena Marsh-Aldervane", "https://lena.dev/", { title: "Lena Marsh-Aldervane | Front-End Engineer", h1: "Building for the web" }],
    ["Oduya M K", "https://oduya.dev/", { title: "Oduya M K | DevOps Engineer", h1: "Hello" }],
    ["A V Oren Vale", "https://tidefern.com/", { title: "A V Oren Vale - Digital Transformation Leader", h1: "A V Oren Vale", description: "A V Oren Vale - Digital Transformation Leader" }],
    ["Tomas Clein B. Aldervane", "https://tomasclein.example.app/", { title: "Tomas Clein B. Aldervane · I find the problem", h1: "I find the problem", text: "I build things people use. © 2026 Tomas Clein B. Aldervane" }],
    ["Oren Mira Tomas Vale", "https://omvale.example.io/", { title: "Oren Mira Tomas Vale - IT & Operations", h1: "Oren Vale", headings: ["Oren Vale"], text: "Oren Vale IT and operations" }],
    ["Noor Selma Idrisi Vale", "https://nsvale.github.io/", { title: "Prof. Noor Selma Idrisi Vale", h1: "Noor Selma Idrisi Vale" }],
    ["Tomas Mira Orenson Vale", "https://tomasorensonvale.github.io/", { title: "Tomas Mira Orenson Vale · Estadística espacial", h1: "Tomas Mira Orenson Vale", text: "© 2026 Tomas Mira Orenson Vale" }],
  ]);
});

test("a person named in two places beats the brand in the title", () => {
  reads([
    ["Tomas Aldervane", "https://lowearthpath.com/", { title: "Low Tide Orbit", h1: "I build maps", description: "Tomas Aldervane, engineer, on open data.", text: "I build maps © 2026 Tomas Aldervane · Published from its repository" }],
    ["Nora Aldervane", "https://aldervane1.dev/", { title: "Nora's System Notes", h1: "Notes", description: "Nora Aldervane builds backend systems.", text: "Notes © 2026 Nora Aldervane" }],
    // The next link of a footer runs into the name: that line and the address alone are not enough.
    [null, "https://lantern.example.com/", { title: "Lantern - Design worth studying", h1: "Design", description: "A library of the best design.", text: "Lantern Design © 2026 Lantern Orchard About Privacy" }],
  ]);
});

test("a company, its slogan, a place and a sentence are not a person", () => {
  reads([
    [null, "https://redlanterntechs.com/", { title: "Custom Software Development Company | Red Lantern Technologies", description: "Web and mobile development.", text: "© 2026 Red Lantern Technologies" }],
    [null, "https://quiet-harbour-studio.example.net/", { title: "Quiet Harbour Studio - Morning Light Rising", h1: "Morning Light Rising", description: "The studio's site.", text: "Quiet Harbour Studio Morning Light Rising" }],
    [null, "https://sorrel.example.com/", { title: "Sorrel REC - Filmmaker em São Tomé", h1: "Sorrel REC" }],
    ["Nora", "https://nora.dev/", { title: "Home | Open The Window", h1: "Cloud engineering", text: "Hi, I'm Nora. I've worked in the cloud." }],
  ]);
});

test("a name in another script counts when the page plainly gives it", () => {
  reads([
    ["林晓雨", "https://a.example.com/", { title: "林晓雨 · 个人主页" }],
    ["김하늘", "https://b.example.com/", { title: "김하늘 | 포트폴리오" }],
    ["김하늘", "https://b.example.com/2", { title: "김하늘 포트폴리오" }],
    ["林晓雨", "https://a.example.com/2", { title: "林晓雨的作品集" }],
    [null, "https://b.example.com/3", { title: "나의 포트폴리오" }],
    [null, "https://b.example.com/4", { title: "신입 기획자 포트폴리오" }],
    [null, "https://b.example.com/5", { title: "마케터 포트폴리오" }],
    [null, "https://a.example.com/3", { title: "游戏作品集" }],
    ["晓晓", "https://c.example.com/", { title: "晓晓 · Xiaoxiao", description: "晓晓（Xiaoxiao）的个人主页" }],
    ["سارة منصور", "https://d.example.com/", { title: "سارة منصور · معرض أعمال", h1: "سارة منصور" }],
    ["Нора Вальдова", "https://e.example.com/", { title: "NV Studio | Android приложения", h1: "Приложения", description: "Нора Вальдова - разработчик", text: "Приложения © 2026 Нора Вальдова" }],
    ["Orlin", "https://f.example.com/", { title: "作品集", h1: "你好", text: "你好，我是 Orlin，一名开发者。" }],
    // Words as short as a name: "create", "a recruiter", "home", "my work", "an app's name", "portfolio", "home page".
    [null, "https://g.example.com/", { title: "创造、探索与记录", h1: "创造" }],
    [null, "https://h.example.com/", { title: "首页 · QLV", text: "我是招聘方，想看项目。" }],
    [null, "https://i.example.com/", { title: "首页 | 作品" }],
    [null, "https://j.example.com/", { title: "바다생명 AX 어시스턴트", h1: "바다생명 AX" }],
    [null, "https://k.example.com/", { title: "תיק עבודות", h1: "תיק עבודות" }],
    [null, "https://l.example.com/", { title: "الصفحة الرئيسية", h1: "الصفحة الرئيسية" }],
    // Two words that only the title gives can be anything.
    [null, "https://m.example.com/", { title: "אור ירוק | Web Developer", h1: "ברוכים הבאים" }],
  ]);
});
