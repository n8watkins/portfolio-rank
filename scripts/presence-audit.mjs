#!/usr/bin/env node
// Runs a full presence audit from the command line and writes the result
// (docs/PRESENCE-AUDIT.md). The same engine the site calls
// (lib/presence/audit), with a real browser doing the capture the engine
// takes as input (lib/presence/audit/capture.mjs, the same capture an
// account's audit gets): screenshots, speed, phone layout, text contrast,
// what is on the first screen, how far down the first project is, what failed
// while the page loaded, and the pictures of a person the page shows.
//
//   pass-env run -e ANTHROPIC_API_KEY=portfolio-rank/ANTHROPIC_API_KEY -- \
//     node scripts/presence-audit.mjs --github n8watkins --site https://portfolio.n8builds.dev \
//       --photo "/path/avatar.jpg=GitHub avatar,site hero" --photo "/path/headshot.jpg=share card" \
//       --peer "gnavarro=https://gnavarro.dev" --out /path/to/run
//
//   --github <login>             GitHub username
//   --site <url>                 the personal site
//   --also-site <url>            another site of the same person (read, not scored); repeat
//   --photo <file>[=<where>,..]  a picture and where it is shown; repeat (pictures on the site are found by the capture)
//   --resume <file>              resume, PDF or text
//   --role <role>                a role the resume is for; repeat
//   --linkedin-export <dir>      LinkedIn's data export (Profile.csv, Positions.csv, Skills.csv, Education.csv)
//   --linkedin-text <file>       "Save to PDF" from the profile, or pasted text
//   --linkedin-url <url>         the profile's address
//   --linkedin-shot <file>       a screenshot of the profile; repeat
//   --peer <name>=<url>          a top-ranked peer to compare with; repeat
//   --name, --field, --line      who it is for; --goal job|contract|clients|showcase
//   --out <dir>                  where to write (default ./presence-audit-run)
//   --no-capture                 skip the browser: browser-only checks become "not checked"
//   --continue                   pick up <out>/state.json and run only the stages not done
//   --compare <dir>              an earlier run's folder: also writes compare.md, the two side by side. With
//                                nothing to audit, it compares the runs saved in <dir> and in --out, and needs
//                                no key: nothing is asked, opened or paid for
//
// Writes audit.json (the result), audit.md (the same, readable), capture.json
// (what the browser measured), state.json
// (after every stage) and shots/, and prints what every call to the model
// cost. The model key is read from the environment by name
// (ANTHROPIC_API_KEY); without it nothing is audited.
// GITHUB_API_TOKEN, when set, reads pins through GitHub's GraphQL API.
//
// The money stop is AUDIT_MAX_USD (lib/presence/audit/budget.mjs): before
// every request the most it can cost is worked out, and it is only sent when
// that still fits. The runs of one folder made with --continue count together.
// The site's limits per day are kept in its database, so they do not apply here.
import fs from "node:fs";
import path from "node:path";
import { extractResumeText } from "../lib/builder/resume.mjs";
import { isPublicHttpUrl } from "../lib/net-guard.mjs";
import { AUDIT_MAX_USD } from "../lib/presence/audit/budget.mjs";
import { captureLaunch, captureSite, captureTop } from "../lib/presence/audit/capture.mjs";
import { costLines, renderComparison } from "../lib/presence/audit/compare.mjs";
import { PresenceAiError, auditAiFromEnv, createState, finishAudit, imageInfo, planAudit, runStage } from "../lib/presence/audit/index.mjs";
import { discoverPhotos } from "../lib/presence/audit/pictures.mjs";
import { UA } from "../pipeline/gate.mjs";
import { createFilteringProxy } from "../pipeline/net-guard-node.mjs";

const args = process.argv.slice(2);
const many = (/** @type {string} */ flag) => args.flatMap((a, i) => (a === flag && args[i + 1] ? [args[i + 1]] : []));
const one = (/** @type {string} */ flag) => many(flag)[0];
const has = (/** @type {string} */ flag) => args.includes(flag);

const out = path.resolve(one("--out") ?? "presence-audit-run");
const shotsDir = path.join(out, "shots");

/** A fetch that follows redirects by hand and refuses any hop that is not a public http(s) address. */
function nodeFetcher() {
  return async (/** @type {string} */ url, /** @type {{ method?: string, timeoutMs: number }} */ { method = "GET", timeoutMs }) => {
    let current = url;
    for (let hop = 0; hop < 6; hop++) {
      if (!isPublicHttpUrl(current)) return null;
      let res;
      try {
        res = await fetch(current, { method, redirect: "manual", headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,*/*;q=0.8" }, signal: AbortSignal.timeout(timeoutMs) });
      } catch {
        return null;
      }
      const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!next) return { res, finalUrl: current };
      await res.body?.cancel().catch(() => {});
      current = new URL(next, current).href;
    }
    return null;
  };
}

const slug = (/** @type {string} */ s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

/** A picture file as the audit takes it, made smaller when the model API would refuse it. */
async function imageFromFile(/** @type {string} */ file, /** @type {string} */ id, /** @type {string} */ label) {
  let data = new Uint8Array(fs.readFileSync(file));
  const info = imageInfo(data);
  if (!info || data.length > 4_500_000 || Math.max(info.width, info.height) > 4000) {
    const { default: sharp } = await import("sharp");
    data = new Uint8Array(await sharp(data).rotate().resize({ width: 2000, height: 2000, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer());
  }
  return { id, label, data };
}

/** Writes a capture's pictures into shots/, so they can be looked at next to the result. */
function saveShots(/** @type {(import("../lib/presence/audit/types").ImageRef | undefined)[]} */ images) {
  for (const image of images) {
    const info = image?.data ? imageInfo(image.data) : null;
    if (image?.data && info) fs.writeFileSync(path.join(shotsDir, `${image.id}.${info.mediaType.split("/")[1].replace("jpeg", "jpg")}`), image.data);
  }
}

/** The result as a page of plain Markdown, for reading and for comparing two runs. */
function renderMarkdown(/** @type {import("../lib/presence/audit/types").AuditResult} */ r) {
  const lines = [`# Presence audit: ${r.subject.name ?? r.subject.githubLogin ?? r.subject.siteUrl ?? ""}`, "", `Audited ${r.auditedAt}.`, "", `**Overall ${r.overall.score ?? "no score"}** (${r.overall.surfacesRead} of ${r.overall.surfacesTotal} places read).`, "", r.headline, "", "| Place | Score | What was read |", "|---|---|---|"];
  for (const s of Object.values(r.surfaces)) {
    lines.push(`| ${s.id} | ${s.status === "read" ? `${s.score ?? "no score"}${s.potentialScore != null && s.potentialScore !== s.score ? ` (best real photo: ${s.potentialScore})` : ""}` : s.status} | ${s.status === "read" ? s.summary : (s.needs ?? s.error ?? "")} |`);
  }
  const finding = (/** @type {import("../lib/presence/audit/types").Finding} */ f, /** @type {number} */ i) => {
    lines.push("", `### ${i + 1}. ${f.title}`, "", `${f.surface}. ${f.effort}${f.thenEffort ? `, then ${f.thenEffort}` : ""}. Worth +${f.overallGain} overall${Object.entries(f.expectedGain).map(([s, g]) => `, +${g} ${s}`).join("")}.`, "");
    for (const e of f.evidence) lines.push(`- Evidence (${e.kind}, ${e.source}): ${e.text}`);
    lines.push("", `Why it matters: ${f.whyItMatters}`);
    // Only what was measured: "not measured" helps nobody.
    if (f.peerComparison.measured && f.peerComparison.text) lines.push("", `Peers: ${f.peerComparison.text}`);
    lines.push("", `Fix: ${f.fix}`);
    if (f.copyText) lines.push("", `Paste: ${f.copyText}`);
  };
  lines.push("", "## Top fixes");
  r.fixes.forEach(finding);
  lines.push("", "## Also worth doing");
  r.alsoWorthDoing.forEach(finding);
  lines.push("", "## Checklists");
  for (const s of Object.values(r.surfaces)) {
    if (s.status !== "read") continue;
    lines.push("", `### ${s.id} (${s.source})`, "", "| Check | By | Result | Note |", "|---|---|---|---|");
    for (const c of s.checks) lines.push(`| ${c.criterion} | ${c.by} | ${c.status} | ${c.note.replace(/\|/g, "/").replace(/\n/g, " ")} |`);
    if (s.advice?.length) lines.push("", "Advice:", ...s.advice.map((a) => `- ${a}`));
    if (s.caveats?.length) lines.push("", "Where this part is shaky:", ...s.caveats.map((c) => `- ${c}`));
  }
  lines.push("", `## What the second pass removed (${r.critic.removed.length}; it ${r.critic.ran ? "ran" : "did NOT run"}, kept ${r.critic.kept}, rewrote ${r.critic.rewritten})`, "");
  for (const x of r.critic.removed) lines.push(`- [${x.reason}] ${x.surface}: ${x.title}. ${x.note}`);
  lines.push("", "## Before you trust this audit", "", ...r.caveats.map((c) => `- ${c}`));
  lines.push("", "## Cost", "", `${r.usage.calls.length} model calls, ${r.usage.inputTokens.toLocaleString("en-US")} tokens in, ${r.usage.outputTokens.toLocaleString("en-US")} out, ${r.usage.usd == null ? "cost unknown" : `$${r.usage.usd.toFixed(2)}`}, ${Math.round(r.usage.ms / 1000)}s of model time.`, "", "| Stage | Model | In | Out | Images | Seconds | USD | OK |", "|---|---|---|---|---|---|---|---|");
  for (const c of r.usage.calls) lines.push(`| ${c.stage} | ${c.servedBy} | ${c.inputTokens} | ${c.outputTokens} | ${c.images} | ${Math.round(c.ms / 1000)} | ${c.usd ?? "?"} | ${c.ok ? "yes" : c.error} |`);
  return `${lines.join("\n")}\n`;
}

/** A run saved earlier in a folder, also one that was never finished: its state holds every place it did read. */
function savedRun(/** @type {string} */ dir) {
  const read = (/** @type {string} */ name) => (fs.existsSync(path.join(dir, name)) ? JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) : null);
  const result = read("audit.json");
  if (result) return result;
  const state = read("state.json");
  if (!state) throw new Error("it holds no audit.json and no state.json");
  return finishAudit({ subject: {} }, state, new Date(state.steps.at(-1)?.at ?? state.startedAt));
}

/** The same for a folder named on the command line, which ends the script when it holds no run. */
function savedRunOrExit(/** @type {string} */ dir) {
  try {
    return savedRun(dir);
  } catch (e) {
    console.error(`presence-audit: cannot read a saved run in ${dir}: ${/** @type {Error} */ (e).message}`);
    process.exit(1);
  }
}

function writeComparison(/** @type {import("../lib/presence/audit/types").AuditResult} */ before, /** @type {import("../lib/presence/audit/types").AuditResult} */ after) {
  fs.writeFileSync(path.join(out, "compare.md"), renderComparison(before, after));
  console.log(`Wrote ${path.join(out, "compare.md")}`);
}

async function main() {
  // The earlier run is read before anything is paid for: a wrong folder is found out now, not after the audit.
  let earlier;
  if (has("--compare")) {
    const dir = path.resolve(one("--compare") ?? "");
    if (!one("--compare") || dir === out) {
      console.error("presence-audit: --compare takes the folder of an earlier run, and it cannot be the folder of --out.");
      process.exit(1);
    }
    earlier = savedRunOrExit(dir);
    if (!["--github", "--site", "--photo", "--resume", "--linkedin-export", "--linkedin-text", "--linkedin-shot"].some(has)) return writeComparison(earlier, savedRunOrExit(out));
  }

  // The key first: without it nothing is fetched, captured or written.
  let ai;
  try {
    ai = auditAiFromEnv(process.env);
  } catch (e) {
    if (!(e instanceof PresenceAiError)) throw e;
    console.error(`presence-audit: ${e.message}`);
    console.error("Run it with the key in the environment, for example: pass-env run -e ANTHROPIC_API_KEY=portfolio-rank/ANTHROPIC_API_KEY -- node scripts/presence-audit.mjs ...");
    process.exit(2);
  }
  fs.mkdirSync(shotsDir, { recursive: true });
  const site = one("--site");
  const github = one("--github");
  const peers = many("--peer").map((p) => ({ name: p.slice(0, p.indexOf("=")), url: p.slice(p.indexOf("=") + 1) }));

  /** @type {import("../lib/presence/audit/types").AuditInput} */
  const input = { subject: { name: one("--name"), field: one("--field"), oneLine: one("--line"), goal: /** @type {any} */ (one("--goal")) } };
  if (github) input.github = { login: github };
  const withScheme = (/** @type {string} */ u) => (/^https?:\/\//i.test(u) ? u : `https://${u}`);
  if (site) input.site = { url: withScheme(site), also: many("--also-site").map((u) => ({ url: withScheme(u) })) };

  const photos = many("--photo");
  if (photos.length) {
    input.photos = [];
    for (const p of photos) {
      const at = p.lastIndexOf("=");
      const file = at > 0 ? p.slice(0, at) : p;
      const shownOn = at > 0 ? p.slice(at + 1).split(",").map((s) => s.trim()).filter(Boolean) : [];
      input.photos.push({ image: await imageFromFile(file, slug(path.basename(file, path.extname(file))), path.basename(file)), shownOn });
    }
  }
  const resume = one("--resume");
  if (resume) {
    const bytes = new Uint8Array(fs.readFileSync(resume));
    input.resume = { ...(/\.pdf$/i.test(resume) ? { pdf: bytes } : { text: new TextDecoder().decode(bytes) }), targetRoles: many("--role") };
  }
  const liDir = one("--linkedin-export");
  const liText = one("--linkedin-text");
  const liShots = many("--linkedin-shot");
  if (liDir || liText || liShots.length) {
    const read = (/** @type {string} */ name) => (liDir && fs.existsSync(path.join(liDir, name)) ? fs.readFileSync(path.join(liDir, name), "utf8") : undefined);
    input.linkedin = {
      profileUrl: one("--linkedin-url"),
      export: { profile: read("Profile.csv"), positions: read("Positions.csv"), skills: read("Skills.csv"), education: read("Education.csv") },
      text: liText ? (/\.pdf$/i.test(liText) ? await extractResumeText(new Uint8Array(fs.readFileSync(liText)), { type: "application/pdf" }) : fs.readFileSync(liText, "utf8")) : undefined,
      screenshots: await Promise.all(liShots.map((f, i) => imageFromFile(f, `linkedin-shot-${i + 1}`, `LinkedIn profile screenshot ${i + 1}`))),
    };
  }

  const stages = planAudit(input);
  if (!stages.length) {
    console.error("presence-audit: nothing to audit. Give at least --github, --site, --photo, --resume or a --linkedin option.");
    process.exit(1);
  }
  console.log(`audit    ${stages.join(", ")} with ${ai.model}, stopped before it can cost more than $${AUDIT_MAX_USD}`);

  if (!has("--no-capture") && (input.site || peers.length)) {
    const { chromium } = await import("playwright");
    // Started as the capture job starts it (scripts/presence-capture.mjs), with room for every peer's page as well.
    const proxy = await createFilteringProxy({ maxBytes: (300 + 60 * peers.length) * 1024 * 1024 });
    const browser = await chromium.launch(captureLaunch(proxy.url));
    try {
      if (input.site) {
        console.log(`capture  ${input.site.url}`);
        const capture = await captureSite(browser, input.site.url, input.subject.name ?? "", { userAgent: UA }).catch((e) => {
          console.log(`capture  failed: ${String(e?.message ?? e).split("\n")[0]}`);
          return undefined;
        });
        input.site.capture = capture;
        saveShots([capture?.desktopTop, capture?.phoneTop, ...(capture?.desktopSections ?? []), ...(capture?.phoneSections ?? []), ...(capture?.portraits ?? [])]);
        // The pictures of a person the page shows join the ones given with --photo (lib/presence/audit/pictures.mjs).
        if (capture?.portraits?.length) {
          const found = await discoverPhotos({ portraits: capture.portraits, siteHost: new URL(input.site.url).host.replace(/^www\./, "") });
          input.photos = [...(input.photos ?? []), ...found];
          console.log(`capture  found ${found.length} picture(s) of a person on the site`);
        }
        for (const also of input.site.also ?? []) {
          console.log(`capture  also ${also.url}`);
          /** @type {{ html?: string }} */
          const page = {};
          const host = new URL(also.url).host;
          const desktopTop = await captureTop(browser, also.url, `also-${slug(host)}`, `${host}, another site of the same person: first screen on desktop`, page, { userAgent: UA });
          saveShots([desktopTop]);
          also.capture = { desktopTop, renderedHtml: page.html };
        }
      }
      input.peers = [];
      for (const p of peers) {
        console.log(`capture  peer ${p.name}`);
        const desktopTop = await captureTop(browser, p.url, `peer-${slug(p.name)}`, `${p.name} (${p.url}), a top-ranked peer: first screen on desktop`, undefined, { userAgent: UA });
        saveShots([desktopTop]);
        input.peers.push({ ...p, desktopTop });
      }
    } finally {
      await browser.close().catch(() => {});
      await proxy.close().catch(() => {});
    }
    // What the browser measured and read, without the pictures and the page: for reading next to the result.
    const c = input.site?.capture;
    const portraits = c?.portraits?.map((p) => ({ ...p, data: undefined }));
    if (c) fs.writeFileSync(path.join(out, "capture.json"), JSON.stringify({ perf: c.perf, phoneLayout: c.phoneLayout, contrast: c.contrast, firstScreen: c.firstScreen, firstProjectScreens: c.firstProjectScreens, pageErrors: c.pageErrors, portraits, words: c.words }, null, 2));
  } else if (peers.length) input.peers = peers;

  const fetcher = nodeFetcher();
  const stateFile = path.join(out, "state.json");
  let state = has("--continue") && fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : createState();
  const deps = {
    ai,
    fetcher,
    githubToken: process.env.GITHUB_API_TOKEN || undefined,
    onProgress: (/** @type {import("../lib/presence/audit/types").ProgressStep} */ s) => console.log(`${s.stage.padEnd(8)} ${s.by ?? "    "} ${s.narration ?? ""}${s.narration && s.log ? " | " : ""}${s.log ?? ""}`),
  };
  for (const stage of stages) {
    const done = state.done.includes(stage) && (stage === "critic" ? state.critic?.ran : state.surfaces[stage]?.status === "read");
    // The critic and "together" read the other stages, so they run again whenever anything before them did.
    if (done && has("--continue") && stage !== "critic" && stage !== "together") continue;
    state = await runStage(input, state, stage, deps);
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 1));
  }
  const result = finishAudit(input, state);
  fs.writeFileSync(path.join(out, "audit.json"), JSON.stringify(result, null, 1));
  fs.writeFileSync(path.join(out, "audit.md"), renderMarkdown(result));
  console.log(`\nOverall ${result.overall.score ?? "no score"} (${result.overall.surfacesRead} of ${result.overall.surfacesTotal} places read)`);
  for (const s of Object.values(result.surfaces)) console.log(`  ${s.id.padEnd(9)} ${s.status === "read" ? (s.score ?? "no score") : s.status}`);
  console.log(`${result.fixes.length} top fixes, ${result.alsoWorthDoing.length} more, ${result.critic.removed.length} removed.`);
  console.log(`\n${costLines(result.usage.calls, AUDIT_MAX_USD).join("\n")}\n`);
  console.log(`Wrote ${path.join(out, "audit.json")} and ${path.join(out, "audit.md")}`);
  if (earlier) writeComparison(earlier, result);
  // An audit that read nothing is a failed run, whatever it wrote.
  if (result.overall.surfacesRead === 0) process.exitCode = 3;
}

await main();
