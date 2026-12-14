// No visitor action spends our Gemini key (owner, 2026-11-12). Checked
// statically: from every route, page and layout under app/, and every Worker
// entry, follow the imports and list the ones that can reach code calling
// Gemini (createGemini or Google's API address). Anything outside the
// allowed list fails, so a new path has to be looked at.
//
// No visitor action calls Gemini on any key: the old visitor grader, with its
// "use your own Gemini key" option and its people queue, is retired (owner,
// 2026-12-13), and /add runs code checks only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
// One reader of imports for the repository: CI sorts pull requests with it too.
import { importsOf as importedFiles } from "../scripts/ci-lanes.mjs";

const ROOT = resolve(import.meta.dirname, "..");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const importsOf = new Map();
function imports(file) {
  if (!importsOf.has(file)) {
    importsOf.set(file, importedFiles(ROOT, relative(ROOT, file)).map((f) => join(ROOT, f)));
  }
  return importsOf.get(file);
}

/** Files that call Gemini themselves (the client's definition excluded). */
const callsGemini = (file) => {
  if (file.endsWith("pipeline/gemini.mjs")) return false;
  const src = readFileSync(file, "utf8");
  return /\bcreateGemini\s*\(/.test(src) || /generativelanguage\.googleapis\.com/.test(src);
};

/** Every file `entry` imports, directly or not. */
function reachable(entry) {
  const seen = new Set();
  const stack = [entry];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    stack.push(...imports(f));
  }
  return seen;
}

const reaches = (entry) => {
  for (const f of reachable(entry)) if (callsGemini(f)) return relative(ROOT, f);
  return null;
};

// Allowed: the admin's tools (requireAdmin on every route) and the scheduled
// Workers (cron and Workflows, no visitor).
const ALLOWED = [/^app\/api\/admin\//, /^app\/admin\//, /^worker\//];

test("only the admin and the scheduled jobs can reach Gemini on our key", () => {
  const entries = [
    ...walk(join(ROOT, "app")).filter((f) => /\/(route|page|layout)\.tsx?$/.test(f)),
    ...walk(join(ROOT, "worker")).filter((f) => /\.ts$/.test(f)),
  ];
  const reaching = entries.map((e) => [relative(ROOT, e), reaches(e)]).filter(([, via]) => via);
  const visitor = reaching.filter(([e]) => !ALLOWED.some((r) => r.test(e)));
  assert.deepEqual(visitor, [], `visitor entry points that can reach Gemini:\n${visitor.map(([e, v]) => `${e} -> ${v}`).join("\n")}`);
  // The walk works: the scheduled Worker reaches Gemini.
  const names = reaching.map(([e]) => e);
  assert.ok(names.includes("worker/night.ts"), names.join("\n"));
  if (process.env.GEMINI_REACH_LIST) console.log(reaching.map(([e, v]) => `${e} -> ${v}`).join("\n"));
});

test("the retired grader's routes, its own-key module and its people queue are gone", () => {
  for (const f of ["app/api/grade/route.ts", "app/api/grade/[id]/finish/route.ts", "lib/grader/own-key.mjs", "lib/grader/queue.mjs", "pipeline/people.mjs"]) {
    assert.throws(() => statSync(join(ROOT, f)), { code: "ENOENT" }, f);
  }
});
