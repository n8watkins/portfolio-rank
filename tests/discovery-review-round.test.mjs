// The owner's second look at a trial (2026-12-13): real portfolios that went
// to review for words in other languages, pages built by JavaScript, a
// freelancer's wording or AI-agent work, and businesses that should never
// have reached him. Offline: pages are built in the test, and the browser
// is a stand-in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPage, evidenceOf, judgePage, needsBrowser } from "../pipeline/discovery/check.mjs";
import { personName } from "../pipeline/discovery/name.mjs";
import { filterPage } from "../pipeline/discovery/filter.mjs";
import { confidence, signalsOf, unsureText } from "../pipeline/discovery/confidence.mjs";
import { cappedRenderer } from "../pipeline/discovery/run.mjs";

const base = { status: 200, type: "text/html", url: "https://x.dev/", finalUrl: "https://x.dev/" };
const html = (title, body, lang = "en") => `<!doctype html><html lang="${lang}"><head><title>${title}</title></head><body>${body}</body></html>`;
/** The check, the filter and the listing rule, as a run does them. */
function verdict(page) {
  const j = judgePage({ ...base, html: page });
  if (j.reason) return { dropped: j.detail };
  const e = evidenceOf(j.page, { url: base.url, finalUrl: base.url, person: j.person, admittedBy: j.admittedBy, unreadLanguage: j.unreadLanguage });
  const f = filterPage(e);
  if (!f.keep) return { dropped: f.detail };
  const c = confidence(signalsOf(e, f));
  return { auto: c.auto, why: unsureText(c.why), field: f.field };
}
const filler = (s, n = 12) => `${s} `.repeat(n);

test("projects, contact and a résumé in other languages count like the English words", () => {
  const pt = verdict(
    html("Alex Sandro, QA júnior", `<nav>Projetos Habilidades Contato</nav><h2>O que já fiz</h2>Sou técnico de TI migrando para QA. Automatizo fluxos web com Playwright e Python. ${filler("Testes de API e automação E2E com relatórios claros e casos bem documentados.", 14)}<a href="https://github.com/alex/qa">repo</a>`, "pt")
  );
  assert.equal(pt.auto, true, pt.why ?? pt.dropped);
  const zh = verdict(
    html("贺宇涛 · 个人数字画像", `<h1>你好，我是 贺宇涛</h1>首页 关于 技能 项目 联系 一名软件技术专业学生，全栈方向。${filler("把喜欢的事，做成能跑起来的东西，也相信每一行代码都是数字画像上的一笔。软件技术 开发 工程师", 14)}<a href="https://github.com/he">GitHub</a>`, "zh")
  );
  assert.equal(zh.auto, true, zh.why ?? zh.dropped);
});

test("a page built by JavaScript is judged as a visitor's browser draws it", async () => {
  const shell = html("Mahmoud Aly · Software Engineer", '<div id="root"></div><script src="/app.js"></script>');
  assert.equal(needsBrowser(judgePage({ ...base, html: shell })), true);
  const drawn = html(
    "Mahmoud Aly · Software Engineer",
    `<h1>Mahmoud Aly</h1><h2>Projects</h2>${filler("I build Android apps with Kotlin and Jetpack Compose, and web apps with React.")}<a href="https://github.com/ma/app">app</a><a href="mailto:m@aly.dev">Email</a>`
  );
  const fetchPage = async (u) => (String(u).endsWith("/robots.txt") ? new Response("", { status: 404 }) : new Response(shell, { status: 200, headers: { "content-type": "text/html" } }));
  const renders = [];
  const renderPage = async (u) => {
    renders.push(u);
    return { status: 200, finalUrl: u, html: drawn };
  };
  const c = await checkPage({ url: "https://ma.dev/" }, { fetchPage, renderPage });
  assert.equal(c.status, "passed");
  assert.equal(c.evidence.rendered, true);
  assert.equal(confidence(signalsOf(c.evidence, filterPage(c.evidence))).auto, true);
  assert.deepEqual(renders, ["https://ma.dev/"]);
  // A full page is never opened in the browser; a broken browser leaves the plain verdict.
  assert.equal(needsBrowser(judgePage({ ...base, html: drawn })), false);
  const broken = await checkPage({ url: "https://ma.dev/" }, { fetchPage, renderPage: async () => Promise.reject(new Error("no chromium")) });
  assert.equal(broken.evidence?.rendered, undefined);
  assert.equal(confidence(signalsOf(broken.evidence, filterPage(broken.evidence))).auto, false, "a shell the browser could not draw is never listed on its own");
});

test("the browser is opened at most the run's cap", async () => {
  let made = 0;
  const b = cappedRenderer(2, () => {
    made++;
    return { render: async (u) => ({ status: 200, finalUrl: u, html: "" }), close: async () => {} };
  });
  for (const u of ["a", "b", "c"]) await b.renderPage(`https://${u}.dev/`);
  assert.equal(b.count(), 2);
  assert.equal(made, 1, "one browser for the run");
  assert.equal(await b.renderPage("https://d.dev/"), null);
  await b.close();
});

test("a freelancer's portfolio is not a company for saying clients and let's work together", () => {
  const v = verdict(
    html("Portfolio | Damian Watracz - Freelance Web & UI Designer", `<h2>Case studies</h2><h2>Let's work together</h2>Website and user interface designer. Our clients include startups. ${filler("UI design, web design and Figma prototypes for products.")}<a href="https://dribbble.com/dw">Dribbble</a> Contact me`)
  );
  assert.equal(v.auto, true, v.why);
  // A developer's own product page still reads as a product.
  const p = verdict(html("Jane Rivera | Software Engineer", `<h2>Projects</h2>Our SaaS platform helps teams. Pricing. ${filler("I build web apps with React and TypeScript.")}<a href="https://github.com/j/x">x</a> Contact`));
  assert.match(p.why, /product or company/);
});

test("AI agent and LLM work counts as software", () => {
  const v = verdict(html("Ginej Neupane · Agentic AI, AI agents, automation", `<h2>Work</h2>${filler("I build AI agents, copilots and LLM apps for teams.")}<a href="https://github.com/g/agent">agent</a> Contact`));
  assert.equal(v.field, "software");
});

test("local businesses in a language the rule reads, a company with no person and a template demo are dropped", () => {
  assert.ok(verdict(html("Desentupidora Brasil 500 em Paulínia | (19) 99548-2101", filler("Desentupimento de pias e vasos. Orçamento grátis. Chamar no WhatsApp.", 20), "pt")).dropped);
  assert.ok(verdict(html("Banho e Tosa Sol · Banho e tosa para cães", filler("Cuidado, carinho e o brilho que o seu pet merece. Agendar pelo WhatsApp.", 20), "pt")).dropped);
  assert.equal(verdict(html("LORD Labs — Projects & possibilities", `<h2>Projects</h2>${filler("Useful software. We build open source tools in React and TypeScript. Our team ships.")}<a href="https://github.com/lordlabs/zipzap">ZipZap</a>`)).dropped, "company_no_person");
  assert.equal(verdict(html("Alex Rivera - Software Engineer", `alex-rivera.example ${filler("Software engineer. Projects and experience. Contact.")}`)).dropped, "placeholder_name");
  // A menu in Spanish is not a name.
  assert.equal(personName("Servicios Casos Proceso Blog Contacto"), null);
});
