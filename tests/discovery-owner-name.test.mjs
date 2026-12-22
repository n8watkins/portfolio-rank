// Whose page is it? The names discovery reads, and the sites it must not list by itself, from the
// re-check of its first trial week (2026-12-21): menus read as people ("Leaderboards Teams Plugins",
// wakatime.com), products, single project pages and template demos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { introducedName, pageOwner } from "../pipeline/discovery/check.mjs";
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
