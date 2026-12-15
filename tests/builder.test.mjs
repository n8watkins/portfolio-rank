// The portfolio builder's content schema and page designs (lib/builder,
// docs/BUILDER.md): validation and its caps, the public projection (private
// fields never reach a page), conflicts that block publishing, project
// screenshots and the accent colour, and the four designs drawn from the
// synthetic fixtures with every string escaped and empty sections left out. Offline; the browser check of the designs at
// 360px is tests/builder-ui.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  DEFAULT_DESIGN,
  DESIGNS,
  LIMITS,
  SCHEMA_VERSION,
  cleanAccent,
  cleanScreenshot,
  cleanUrl,
  emptyDraft,
  publicProjection,
  publishBlockers,
  resolveConflict,
  validateContent,
} from "../lib/builder/schema.mjs";
import { CREDIT_URL, DESIGN_NAMES, dateRange, esc, renderPortfolio } from "../lib/builder/render.mjs";
import { contrast, pageAccent } from "../lib/builder/designs/color.mjs";
import { STUDIO_ACCENT } from "../lib/builder/designs/studio.mjs";
import { FOLIO_ACCENT } from "../lib/builder/designs/folio.mjs";
import { CASEBOOK_ACCENT } from "../lib/builder/designs/casebook.mjs";
import { NIGHT_ACCENT } from "../lib/builder/designs/night.mjs";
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
  assert.equal(r.value.theme, "gallery"); // Studio, the default design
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

test("four designs, Studio first and the default, each with a name", () => {
  assert.deepEqual(DESIGNS, ["gallery", "resume", "casestudy", "night"]);
  assert.equal(DEFAULT_DESIGN, "gallery");
  assert.equal(validateContent({ profile: { name: "A" } }).value.theme, "gallery");
  assert.equal(validateContent({ profile: { name: "A" }, theme: "night" }).value.theme, "night");
  for (const d of DESIGNS) assert.ok(DESIGN_NAMES[d], d);
  // An unknown design asked for draws the draft's own.
  assert.match(renderPortfolio({ ...complete, theme: "night" }, "neon"), /design night"/);
});

// Real file headers, so the type check on the bytes passes; the rest is filler.
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]).toString("base64");
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]).toString("base64");
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4, 1), Buffer.from("WEBP"), Buffer.alloc(64, 7)]).toString("base64");
const shot = (type, b64) => `data:image/${type};base64,${b64}`;

test("screenshots: only a PNG, JPEG or WebP the builder stored, never a link, within the size caps", () => {
  for (const ok of [shot("png", PNG), shot("jpeg", JPEG), shot("webp", WEBP)]) assert.equal(cleanScreenshot(ok).value, ok);
  assert.deepEqual(cleanScreenshot(""), { value: "", bytes: 0 });
  for (const bad of [
    "https://example.org/shot.png",
    "//example.org/shot.png",
    "javascript:alert(1)",
    `data:image/svg+xml;base64,${Buffer.from("<svg onload=alert(1)>").toString("base64")}`,
    `data:image/gif;base64,${Buffer.from("GIF89a").toString("base64")}`,
    `data:image/png,${PNG}`, // not base64-marked
    shot("png", JPEG), // says PNG, is a JPEG
    shot("jpeg", "not base64!"),
    `${shot("png", PNG)}"><script>`,
    42,
    { src: shot("png", PNG) },
  ])
    assert.ok(cleanScreenshot(bad).error, `should refuse ${String(bad).slice(0, 40)}`);
  const big = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(LIMITS.screenshotBytes)]).toString("base64");
  assert.match(cleanScreenshot(shot("png", big)).error, /larger than/);

  // In a draft: kept on its project, dropped with an error when bad, and the draft's total is capped.
  const r = validateContent({
    profile: { name: "A" },
    projects: [
      { title: "One", screenshot: shot("png", PNG) },
      { title: "Two", screenshot: "https://example.org/x.png" },
    ],
  });
  assert.equal(r.value.projects[0].screenshot, shot("png", PNG));
  assert.equal(r.value.projects[1].screenshot, undefined);
  assert.ok(r.errors.some((e) => e.path === "projects[1].screenshot"));
  const near = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(LIMITS.screenshotBytes - 10)]).toString("base64");
  const many = validateContent({ profile: { name: "A" }, projects: Array.from({ length: 8 }, (_, i) => ({ title: `P${i}`, screenshot: shot("jpeg", near) })) });
  const kept = many.value.projects.filter((p) => p.screenshot).length;
  assert.equal(kept, Math.floor(LIMITS.screenshotsBytes / (LIMITS.screenshotBytes - 6)));
  assert.ok(many.errors.some((e) => /past/.test(e.message)));
});

test("the public projection keeps a screenshot, and every design shows it or falls back to a poster", () => {
  const draft = validateContent({ ...complete, projects: complete.projects.map((p, i) => (i === 0 ? { ...p, screenshot: shot("webp", WEBP) } : p)) }).value;
  const pub = publicProjection(draft);
  assert.equal(pub.projects[0].screenshot, shot("webp", WEBP));
  assert.equal(pub.projects[1].screenshot, undefined);
  for (const design of DESIGNS) {
    const html = renderPortfolio(draft, design);
    assert.ok(html.includes(`<img src="${shot("webp", WEBP)}" alt="Screenshot of ${esc(draft.projects[0].title)}"`), `${design}: shows the screenshot`);
    assert.equal((html.match(/<img /g) ?? []).length, 1, `${design}: no picture for projects without one`);
    const plain = renderPortfolio(complete, design);
    assert.ok(!/<img /.test(plain), `${design}: no picture without a screenshot`);
  }
  // Studio and Night draw a poster from the project's name instead.
  for (const design of ["gallery", "night"]) assert.match(renderPortfolio(complete, design), /aria-hidden="true"><div class="(?:poster|mark)"/);
  // A screenshot slipped into a projection by hand is checked again when drawn.
  const p0 = publicProjection(complete).projects[0];
  const forged = { ...publicProjection(complete), projects: [{ ...p0, screenshot: "https://evil.example/x.png" }] };
  for (const design of DESIGNS) assert.ok(!renderPortfolio(forged, design).includes("evil.example"), design);
});

test("accent colour: from the name unless the owner picks one that reads; never below AA", () => {
  assert.equal(cleanAccent("#2A6DF4"), "#2a6df4");
  assert.equal(cleanAccent("#abc"), "#aabbcc");
  for (const bad of ["red", "#12345", "rgb(1,2,3)", "#ggg000", "", null, "#2a6df4; background:url(x)"]) assert.equal(cleanAccent(bad), "");
  const r = validateContent({ profile: { name: "A" }, accent: "url(javascript:x)" });
  assert.equal(r.value.accent, undefined);
  assert.ok(r.errors.some((e) => e.path === "accent"));
  assert.equal(validateContent({ profile: { name: "A" }, accent: "#2A6DF4" }).value.accent, "#2a6df4");
  assert.equal(publicProjection({ profile: { name: "A" }, accent: "#2a6df4" }).accent, "#2a6df4");

  const all = { gallery: STUDIO_ACCENT, resume: FOLIO_ACCENT, casestudy: CASEBOOK_ACCENT, night: NIGHT_ACCENT };
  const reads = (spec, a) => {
    for (const mode of ["light", "dark"]) if (spec[mode]) for (const bg of spec[mode].against) assert.ok(contrast(a[mode], bg) >= 4.5, `${a[mode]} on ${bg}: ${contrast(a[mode], bg).toFixed(2)}`);
  };
  // Whatever the name, the derived accent reads in every mode of every design.
  for (const name of ["Rowan Vale", "Sam Okafor", "A", "Ζωή", "李雷", "x".repeat(120)]) for (const spec of Object.values(all)) reads(spec, pageAccent({ name, accent: "" }, spec));
  // A readable choice is used; an unreadable one falls back per mode.
  const deep = pageAccent({ name: "A", accent: "#1f3fbf" }, STUDIO_ACCENT);
  assert.equal(deep.light, "#1f3fbf");
  assert.notEqual(deep.dark, "#1f3fbf"); // too dark on the night background
  assert.deepEqual(deep.own, { light: true, dark: false });
  reads(STUDIO_ACCENT, deep);
  const pale = pageAccent({ name: "A", accent: "#ffe066" }, CASEBOOK_ACCENT);
  assert.equal(pale.light, "#2347d6"); // the design's own cobalt
  assert.equal(pale.dark, "#ffe066");
  for (const accent of ["#000000", "#ffffff", "#777777", "#ff0000", "#00ff00"]) for (const spec of Object.values(all)) reads(spec, pageAccent({ name: "A", accent }, spec));
  // And it reaches the page.
  assert.match(renderPortfolio({ ...complete, accent: "#1f3fbf" }, "gallery"), /--accent:#1f3fbf/);
});

test("free pages carry a small Made with PortfolioRank link; a paid plan can drop it", () => {
  for (const [name, f] of Object.entries({ complete, sparse, bare: { profile: { name: "Bare Name" } } })) {
    for (const design of DESIGNS) {
      const on = renderPortfolio(f, design);
      assert.equal(on.split(`href="${CREDIT_URL}"`).length - 1, 1, `${name}/${design}: one credit link`);
      assert.match(on, /<footer[\s\S]*Made with <a [^>]*>PortfolioRank<\/a>[\s\S]*<\/footer>/, `${name}/${design}: in the footer`);
      const off = renderPortfolio(f, design, { credit: false });
      assert.ok(!off.includes("Made with") && !off.includes(CREDIT_URL), `${name}/${design}: none when turned off`);
    }
  }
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
