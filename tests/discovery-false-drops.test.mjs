// Portfolios the owner found among a trial's drops (2026-12-13), each kept
// for its own reason: a "Documentation" menu item, a name in capitals or
// Chinese characters, a page in a language the rule cannot read, digital
// marketing, and a bot checkpoint. Offline: pages are built in the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkpointEvidence, evidenceOf, judgePage, parsePage } from "../pipeline/discovery/check.mjs";
import { personName } from "../pipeline/discovery/name.mjs";
import { filterPage } from "../pipeline/discovery/filter.mjs";
import { confidence, signalsOf, unsureText } from "../pipeline/discovery/confidence.mjs";

const base = { status: 200, type: "text/html", url: "https://x.dev/", finalUrl: "https://x.dev/" };
const html = (title, body, lang = "en") => `<!doctype html><html lang="${lang}"><head><title>${title}</title></head><body>${body}</body></html>`;
/** The check, then the filter, as a run does. */
function verdict(page) {
  const j = judgePage({ ...base, html: page });
  if (j.reason) return { dropped: j.detail };
  const e = evidenceOf(j.page, { url: base.url, finalUrl: base.url, person: j.person, admittedBy: j.admittedBy, unreadLanguage: j.unreadLanguage });
  const f = filterPage(e);
  return f.keep ? { field: f.field, trial: f.trialRules, e, f } : { dropped: f.detail };
}

test("a person's page with a Documentation menu item is not a docs site", () => {
  const body = `<nav>Home About Me Resume Projects Documentation Contact</nav><h1>System Administrator</h1>
    Hi, I'm Hunter. I build practical IT documentation, endpoint management workflows and reporting dashboards. ${"Support processes that make day-to-day operations easier. ".repeat(12)}
    <a href="https://www.linkedin.com/in/hunter">LinkedIn</a>`;
  const v = verdict(html("Home | Hunter Ryskoski", body));
  assert.equal(v.dropped, undefined, `dropped as ${v.dropped}`);
  assert.equal(v.field, "software");
  // A docs site with no person is still left out.
  assert.equal(verdict(html("Acme developer docs", `Developer documentation for the Acme API: projects, API reference and changelog. ${"Install the SDK and call the endpoints. ".repeat(20)}`)).dropped !== undefined, true);
});

test("names in capitals, and Chinese or Korean names on their own, are names", () => {
  assert.equal(personName("2027 · PORTFOLIO / 2026 宋若晗 SONG RUOHAN AI 产品经理"), "Song Ruohan");
  assert.equal(personName("宋若晗 · AI 产品经理 | 个人作品集"), "宋若晗");
  assert.equal(personName("김민준 | 포트폴리오"), "김민준");
  // Words in capitals that are not a name.
  assert.equal(personName("OPEN TO WORK"), null);
  assert.equal(personName("AI PRODUCT MANAGER"), null);
  assert.equal(personName("SKIP TO CONTENT"), null);
  assert.equal(personName("FULL STACK DEVELOPER"), null);
  const body = `跳到主要内容 宋若晗 AI PRODUCT MANAGER 项目 能力 经历 联系 下载简历 PORTFOLIO ${"把复杂的问题，做成好用的产品。".repeat(30)}`;
  const v = verdict(html("宋若晗 · AI 产品经理 | 个人作品集", `<h1>宋若晗</h1>${body}`, "zh"));
  assert.equal(v.dropped, undefined, `dropped as ${v.dropped}`);
  assert.equal(v.field, "management");
});

test("a page in a language the rule cannot read, with a name in its title, goes to the owner", () => {
  const body = `Einar Sigurður Eiríksson · Reykjavík <h1>Vörumerki, umbúðir og vefir.</h1> ${"Ég hanna vöruumbúðir og merkingar sem fara í prentun, og vefi sem fara í loftið. ".repeat(10)}`;
  const v = verdict(html("Einar Sigurður Eiríksson — vöruumbúðir, vefir og prent", body, "is"));
  assert.equal(v.dropped, undefined, `dropped as ${v.dropped}`);
  assert.ok(v.trial.includes("unread-language"));
  const c = confidence(signalsOf(v.e, v.f));
  assert.equal(c.auto, false, "never listed on its own");
  assert.match(unsureText(c.why), /a language the rule cannot read/);
  // In English, a page with no portfolio words is still dropped.
  assert.equal(verdict(html("Jane Rivera — recipes", `${"Today we bake bread with the family and share the recipe. ".repeat(15)}`)).dropped, "no_portfolio_words");
});

test("digital marketing counts as technical work, as a trial field", () => {
  const body = `Digital Marketer / Growth Strategist <h1>MARKETER</h1> Hello, I'm Shehan Maduharshana, Digital Marketer &amp; Growth Specialist. I plan paid media, SEO and conversion rate optimization campaigns. ${"Data-driven performance that scales brands. ".repeat(15)} Projects Contact`;
  const v = verdict(html("Shehan Maduharshana — Digital Marketer &amp; Growth Strategist", body));
  assert.equal(v.dropped, undefined, `dropped as ${v.dropped}`);
  assert.equal(v.field, "marketing");
  assert.ok(v.trial.includes("field:marketing"));
});

test("a page behind a bot checkpoint goes to the owner, never listed on its own", () => {
  const e = checkpointEvidence("https://chris.dev/", "https://chris.dev/");
  const f = filterPage(e);
  assert.equal(f.keep, true);
  const c = confidence(signalsOf(e, f));
  assert.equal(c.auto, false);
  assert.match(unsureText(c.why), /bot checkpoint/);
  assert.equal(parsePage(html("x", "y"), "https://x.dev/").title, "x");
});
