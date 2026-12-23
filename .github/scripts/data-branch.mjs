#!/usr/bin/env node
// Keeps the two nightly data pull requests from blocking each other.
//
// The daily sync (sync-upstream.yml, branch data/sync-upstream) and the health
// check (health.yml, branch data/health-exclusions) both change data/feed.json,
// data/additions.json and data/excluded.json, and both add new sites at the end
// of the same files. Git reads two additions at the same place as a conflict,
// so whichever pull request merged first left the other one stuck: #398 for
// three days, #421 from 2026-12-20 to 2026-12-23. The files are lists of sites,
// so this merges them by site (pipeline/list-key.mjs listKey) instead of by
// line, and writes the result as one commit on top of the newest main.
//
//   node .github/scripts/data-branch.mjs rebase --base REV --ours REV --onto REV
//     The commit `ours` made on top of `base`, moved onto `onto`. Prints the
//     new commit, or nothing when `onto` already holds the whole change. The two
//     nightly jobs run it just before they push, because main can move while they work.
//   node .github/scripts/data-branch.mjs refresh BRANCH [--remote origin]
//     Moves an open data branch onto the newest main, and pushes it, when the
//     two conflict. Prints "clean" (nothing to do), "refreshed" or "empty"
//     (main already holds the whole change; nothing is pushed).
//     data-refresh.yml runs it after every change to the data files on main.
//
// It only builds git objects: the working tree and the index stay as they are,
// since in the nightly jobs they hold the release's code (release-code action).
// It lives in .github/ because that folder is always main's in those jobs.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { listKey } from "../../pipeline/list-key.mjs";

export const DATA_FILES = ["data/feed.json", "data/additions.json", "data/excluded.json"];

/** An entry's site key; excluded.json may also hold plain addresses. */
const keyOf = (e) => listKey(typeof e === "string" ? e : (e?.url ?? ""));

/** The entries by site key; the first entry of a key wins, as in the feed build. */
function byKey(list) {
  const m = new Map();
  for (const e of list) if (!m.has(keyOf(e))) m.set(keyOf(e), e);
  return m;
}

/** One entry both sides may have changed, field by field; main wins a field both changed. */
function mergeEntry(base, ours, main) {
  if (isDeepStrictEqual(ours, main) || isDeepStrictEqual(ours, base)) return main;
  if (isDeepStrictEqual(main, base)) return ours;
  if ([ours, main].some((e) => typeof e !== "object" || e === null)) return main;
  const was = base && typeof base === "object" ? base : {};
  const out = {};
  for (const f of new Set([...Object.keys(main), ...Object.keys(ours)])) {
    const v = isDeepStrictEqual(main[f], was[f]) ? ours[f] : main[f];
    if (v !== undefined) out[f] = v;
  }
  return out;
}

/**
 * Pure: `main` with the change from `base` to `ours` made to it, site by site.
 * Main keeps its order. A site `ours` added goes after the site it follows in
 * `ours`. A site either side removed stays removed.
 */
export function mergeList(base, ours, main) {
  const was = byKey(base);
  const mine = byKey(ours);
  const theirs = byKey(main);
  const kept = [];
  for (const [key, entry] of theirs) {
    if (was.has(key) && !mine.has(key)) continue;
    kept.push([key, mine.has(key) ? mergeEntry(was.get(key), mine.get(key), entry) : entry]);
  }
  const here = new Set(kept.map(([key]) => key));
  // The new sites, grouped by the site each group follows (null: the start of the list).
  const after = new Map();
  let anchor = null;
  for (const [key, entry] of mine) {
    if (here.has(key)) anchor = key;
    else if (!was.has(key)) after.set(anchor, [...(after.get(anchor) ?? []), entry]);
  }
  return [...(after.get(null) ?? []), ...kept.flatMap(([key, entry]) => [entry, ...(after.get(key) ?? [])])];
}

/**
 * Pure: the three files merged. Each argument is { "data/feed.json": [...], ... }.
 * A site one side listed while the other excluded it stays off the feed, as in
 * the feed build (pipeline/build-feed.mjs).
 */
export function mergeData(base, ours, main) {
  const out = Object.fromEntries(DATA_FILES.map((f) => [f, mergeList(base[f], ours[f], main[f])]));
  const excluded = new Set(out["data/excluded.json"].map(keyOf));
  out["data/feed.json"] = out["data/feed.json"].filter((e) => !excluded.has(keyOf(e)));
  return out;
}

const git = (args, options = {}) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...options }).trim();

function dataAt(rev) {
  return Object.fromEntries(
    DATA_FILES.map((f) => {
      const list = JSON.parse(git(["show", `${rev}:${f}`]));
      if (!Array.isArray(list)) throw new Error(`${f} at ${rev} is not a list`);
      return [f, list];
    })
  );
}

/** The commit `ours` made on `base`, as a commit on `onto`; null when it would change nothing. */
export function rebase({ base, ours, onto }) {
  const [from, commit, main] = [base, ours, onto].map((rev) => git(["rev-parse", "--verify", `${rev}^{commit}`]));
  if (from === main) return commit;
  // A data branch holds data only: anything else in it would be lost here, so stop instead.
  const other = git(["diff", "--name-only", from, commit]).split("\n").filter((f) => f && !DATA_FILES.includes(f));
  if (other.length) throw new Error(`the data branch also changes ${other.join(", ")}: merge it by hand`);
  const mainData = dataAt(main);
  const merged = mergeData(dataAt(from), dataAt(commit), mainData);
  const changed = DATA_FILES.filter((f) => !isDeepStrictEqual(merged[f], mainData[f]));
  if (!changed.length) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "data-branch-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(dir, "index") };
    git(["read-tree", main], { env });
    for (const f of changed) {
      const blob = git(["hash-object", "-w", "--stdin"], { input: `${JSON.stringify(merged[f], null, 2)}\n` });
      git(["update-index", "--cacheinfo", `100644,${blob},${f}`], { env });
    }
    const tree = git(["write-tree"], { env });
    return git(["commit-tree", tree, "-p", main, "-F", "-"], { input: `${git(["log", "-1", "--format=%B", commit])}\n` });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Does git see a conflict between the two commits, as GitHub would? */
function conflicts(a, b) {
  const r = spawnSync("git", ["merge-tree", "--write-tree", a, b], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.status === 0) return false;
  if (r.status === 1) return true;
  throw new Error(`git merge-tree failed: ${r.stderr || r.error?.message}`);
}

/** See "refresh" above. */
export function refresh(branch, { remote = "origin" } = {}) {
  const main = `refs/remotes/${remote}/main`;
  const local = `refs/remotes/${remote}/${branch}`;
  git(["fetch", "--quiet", "--no-tags", remote, `+refs/heads/main:${main}`, `+refs/heads/${branch}:${local}`]);
  const head = git(["rev-parse", local]);
  if (!conflicts(main, head)) return "clean";
  const next = rebase({ base: git(["merge-base", main, head]), ours: head, onto: main });
  if (!next) return "empty";
  // The lease refuses the push when a nightly job pushed a newer version meanwhile.
  git(["push", "--quiet", `--force-with-lease=refs/heads/${branch}:${head}`, remote, `${next}:refs/heads/${branch}`]);
  return "refreshed";
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [command, ...rest] = process.argv.slice(2);
  const opt = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
  if (command === "rebase" && opt("--base") && opt("--ours") && opt("--onto")) {
    console.log(rebase({ base: opt("--base"), ours: opt("--ours"), onto: opt("--onto") }) ?? "");
  } else if (command === "refresh" && rest[0]) {
    console.log(refresh(rest[0], { remote: opt("--remote") }));
  } else {
    console.error("usage: data-branch.mjs rebase --base REV --ours REV --onto REV | refresh BRANCH [--remote origin]");
    process.exitCode = 1;
  }
}
