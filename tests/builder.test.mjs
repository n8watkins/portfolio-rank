// The portfolio builder's content schema and page designs (lib/builder,
// docs/BUILDER.md): validation and its caps, the public projection (private
// fields never reach a page), conflicts that block publishing, and the three
// designs drawn from the synthetic fixtures with every string escaped and
// empty sections left out. Offline; the browser check of the designs at
// 360px is tests/builder-ui.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  DESIGNS,
  LIMITS,
  SCHEMA_VERSION,
  cleanUrl,
  emptyDraft,
  publicProjection,
  publishBlockers,
  resolveConflict,
  validateContent,
} from "../lib/builder/schema.mjs";
import { dateRange, esc, renderPortfolio } from "../lib/builder/render.mjs";
import { builderEnabled, builderPreviewAllowed } from "../lib/builder/flag.mjs";

const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`../lib/builder/fixtures/${name}.json`, import.meta.url), "utf8"));
const complete = fixture("complete");
const sparse = fixture("sparse");
const conflicting = fixture("conflicting");

test("the three fixtures are valid drafts of the current schema version", () => {
  for (const [name, f] of Object.entries({ complete, sparse, conflicting })) {
    const r = validateContent(f);
    assert.deepEqual(r.errors, [], `${name}: ${JSON.stringify(r.errors)}`);
    assert.equal(r.ok, true);
    assert.equal(r.value.schemaVersion, SCHEMA_VERSION);
  }
});

test("validation never throws, keeps what it can and says what it dropped", () => {
  for (const bad of [null, undefined, 42, "x", [], { profile: "nope", projects: "nope", skills: 5 }]) {
    const r = validateContent(bad);
    assert.equal(r.ok, false);
    assert.ok(r.value.schemaVersion === SCHEMA_VERSION);
  }
  const r = validateContent({
    profile: { name: "A".repeat(500), headline: "ok" },
    projects: [{ title: "" }, { title: "Keep", url: "javascript:alert(1)", repoUrl: "data:text/html,x" }],
    experience: [{ start: "yesterday" }, { title: "Dev", start: "last year", end: "Present" }],
    contact: [{ kind: "carrier-pigeon", value: "x" }, { kind: "email", value: "not an email" }],
    theme: "neon",
  });
  assert.equal(r.value.profile.name.length, LIMITS.short);
  assert.equal(r.value.projects.length, 1);
  assert.equal(r.value.projects[0].url, "");
  assert.equal(r.value.projects[0].repoUrl, "");
  assert.equal(r.value.experience.length, 1);
  assert.equal(r.value.experience[0].start, "");
  assert.equal(r.value.experience[0].end, "Present");
  assert.equal(r.value.contact.length, 0);
  assert.equal(r.value.theme, "resume");
  const paths = r.errors.map((e) => e.path);
  for (const p of ["profile.name", "projects[0].title", "projects[1].url", "projects[1].repoUrl", "experience[0]", "experience[1].start", "contact[0].kind", "contact[1].value", "theme"])
    assert.ok(paths.includes(p), `expected an error at ${p}: ${paths.join(", ")}`);
});

test("lists are capped, ids made unique, skills deduplicated", () => {
  const many = Array.from({ length: LIMITS.projects + 5 }, (_, i) => ({ id: "same", title: `P${i}` }));
  const r = validateContent({ profile: { name: "N" }, projects: many, skills: ["Go", "go", "GO", "Rust"] });
  assert.equal(r.value.projects.length, LIMITS.projects);
  assert.equal(new Set(r.value.projects.map((p) => p.id)).size, LIMITS.projects);
  assert.deepEqual(r.value.skills.map((s) => s.name), ["Go", "Rust"]);
});

test("links: http(s) and mailto only, no credentials, bare domains get https", () => {
  assert.equal(cleanUrl("example.org"), "https://example.org/");
  assert.equal(cleanUrl("https://example.org/a b"), "https://example.org/a%20b");
  assert.equal(cleanUrl("mailto:a@example.org"), "mailto:a@example.org");
  for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,hi", "vbscript:x", "file:///etc/passwd", "https://user:pw@example.org", "http://localhost", "ftp://example.org", "//example.org"])
    assert.equal(cleanUrl(bad), "", bad);
});

test("contact methods are opt-in: hidden unless the owner turns each on", () => {
  const r = validateContent({ profile: { name: "N" }, contact: [{ kind: "email", value: "a@example.org" }, { kind: "phone", value: "+1 555 0100" }] });
  assert.ok(r.value.contact.every((c) => c.visible === false));
  assert.deepEqual(publicProjection(r.value).contact, []);
});

test("the public projection: phone, street address, hidden entries, provenance and conflicts never appear", () => {
  const pub = publicProjection(complete);
  const json = JSON.stringify(pub);
  assert.ok(!json.includes("555 0100"), "phone leaked");
  assert.ok(!json.includes("Example Street"), "street address leaked");
  assert.ok(!json.includes("dotfiles"), "a hidden project leaked");
  assert.ok(!json.includes('"source"'), "provenance leaked");
  assert.ok(!json.includes("directoryOptIn"));
  assert.ok(!json.includes("conflicts"));
  assert.deepEqual(pub.contact.map((c) => c.kind), ["email", "github", "linkedin"]);
  // An allowlist: a field the projection does not name is dropped.
  const extra = publicProjection({ ...complete, secretNotes: "private", profile: { ...complete.profile, ssn: "x" } });
  assert.ok(!JSON.stringify(extra).includes("private"));
  assert.ok(!("ssn" in extra.profile));
});

test("a private field the owner turns on does appear (it is their choice)", () => {
  const on = structuredClone(complete);
  on.contact.find((c) => c.kind === "phone").visible = true;
  assert.ok(publicProjection(on).contact.some((c) => c.kind === "phone"));
});

test("publishing: a sparse draft may go out as is; a conflicting one waits for the owner's choices", () => {
  assert.deepEqual(publishBlockers(sparse), []);
  assert.deepEqual(publishBlockers(complete), []);
  const blockers = publishBlockers(conflicting);
  assert.equal(blockers.length, 1);
  assert.match(blockers[0], /2 details/);
  assert.match(publishBlockers(emptyDraft())[0], /name/);
  assert.match(publishBlockers(emptyDraft("Only A Name")).join(" "), /at least one thing/);
});

test("resolving conflicts writes the chosen value and unblocks publishing", () => {
  let d = resolveConflict(conflicting, 0, 0);
  assert.equal(d.experience.find((e) => e.id === "lumen").title, "Software Engineer");
  d = resolveConflict(d, 1, 1);
  assert.equal(d.projects.find((p) => p.id === "queue-lite").summary, "A small job queue on top of SQLite.");
  assert.deepEqual(publishBlockers(d), []);
  // A bad choice changes nothing.
  assert.equal(resolveConflict(conflicting, 0, 7).conflicts[0].resolved, null);
  assert.equal(resolveConflict(conflicting, 9, 0).conflicts.length, 2);
});

test("every design renders every fixture: one h1, no script, private data absent", () => {
  for (const [name, f] of Object.entries({ complete, sparse, conflicting })) {
    for (const design of DESIGNS) {
      const html = renderPortfolio(f, design);
      assert.match(html, /^<!DOCTYPE html>/);
      assert.equal((html.match(/<h1[\s>]/g) ?? []).length, 1, `${name}/${design}: one h1`);
      assert.ok(!/<script/i.test(html), `${name}/${design}: no script`);
      assert.ok(!/\son[a-z]+=/i.test(html), `${name}/${design}: no event handler attributes`);
      assert.ok(!html.includes("555 0100") && !html.includes("Example Street"), `${name}/${design}: private data`);
      assert.match(html, /<html lang="en">/);
      assert.match(html, /name="viewport"/);
      assert.match(html, /Content-Security-Policy" content="default-src 'none'/);
    }
  }
});

test("empty sections are left out, nothing is padded", () => {
  for (const design of DESIGNS) {
    const html = renderPortfolio(sparse, design);
    for (const s of ["s-experience", "s-education", "s-skills", "s-about"]) assert.ok(!html.includes(`id="${s}"`), `${design}: ${s} should be absent`);
    assert.ok(html.includes("recipe-scaler"));
    assert.ok(!/lorem|ipsum|placeholder|your (title|company)/i.test(html));
  }
  // A name alone draws a page with a name and nothing invented.
  const bare = renderPortfolio({ profile: { name: "Bare Name" } }, "casestudy");
  assert.ok(!/<section/.test(bare));
});

test("section order follows the draft", () => {
  const html = renderPortfolio({ ...complete, sectionOrder: ["skills", "education", "experience", "projects"] }, "resume");
  assert.ok(html.indexOf('id="s-skills"') < html.indexOf('id="s-projects"'));
});

test("every string is escaped and every link checked again at render time", () => {
  const evil = {
    profile: { name: `<img src=x onerror=alert(1)>`, headline: `"><script>alert(1)</script>`, summary: "a & b < c" },
    projects: [{ title: "</h3><script>x</script>", summary: "' onmouseover='x", url: "javascript:alert(1)", tags: ["<b>"], highlights: ["<i>hi</i>"] }],
    contact: [{ kind: "website", value: "https://example.org/?q=\"><script>", visible: true }],
    skills: ["<svg/onload=alert(1)>"],
  };
  for (const design of DESIGNS) {
    const html = renderPortfolio(evil, design);
    assert.ok(!/<script/i.test(html), design);
    assert.ok(!/<img/i.test(html), design);
    assert.ok(!/<svg/i.test(html), design);
    assert.ok(!html.includes("javascript:"), design);
    assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"), design);
  }
  assert.equal(esc(`<a href="x">'&`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;");
});

test("dates read as people write them", () => {
  assert.equal(dateRange("2022-04", "Present"), "Apr 2022 – Present");
  assert.equal(dateRange("2017", "2019"), "2017 – 2019");
  assert.equal(dateRange("", "2019"), "2019");
  assert.equal(dateRange("", ""), "");
});

test("the switch is off unless BUILDER_ENABLED is exactly true, and the preview is local only", () => {
  assert.equal(builderEnabled({}), false);
  assert.equal(builderEnabled({ BUILDER_ENABLED: "false" }), false);
  assert.equal(builderEnabled({ BUILDER_ENABLED: "1" }), false);
  assert.equal(builderEnabled({ BUILDER_ENABLED: "true" }), true);
  assert.equal(builderPreviewAllowed({ BUILDER_ENABLED: "true", NODE_ENV: "production" }), false);
  assert.equal(builderPreviewAllowed({ BUILDER_ENABLED: "true", NODE_ENV: "development" }), true);
  assert.equal(builderPreviewAllowed({ BUILDER_ENABLED: "false", NODE_ENV: "development" }), false);
  const wrangler = fs.readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.match(wrangler, /"BUILDER_ENABLED": "false"/);
});
