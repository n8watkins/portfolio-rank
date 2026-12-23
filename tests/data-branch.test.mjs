// The two nightly data pull requests (.github/scripts/data-branch.mjs): the
// daily sync's and the health check's both add sites at the end of the same
// files, which git calls a conflict, so one used to stay stuck for days (#398,
// #421). Runs the real script against scratch git repositories; no network.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DATA_FILES, mergeData, mergeList } from "../.github/scripts/data-branch.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const SCRIPT = path.join(ROOT, ".github/scripts/data-branch.mjs");
const [FEED, ADDITIONS, EXCLUDED] = DATA_FILES;
const SYNC = "data/sync-upstream";
const HEALTH = "data/health-exclusions";

const GIT_ENV = {
  PATH: process.env.PATH,
  HOME: os.tmpdir(),
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const script = (cwd, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, env: GIT_ENV, encoding: "utf8" });

const roots = [];
after(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));

const site = (name, extra = {}) => ({ name, url: `https://${name}.dev`, ...extra });
const names = (list) => list.map((e) => e.name);
const readData = (cwd, rev) => Object.fromEntries(DATA_FILES.map((f) => [f, JSON.parse(git(cwd, "show", `${rev}:${f}`))]));
function writeData(cwd, data) {
  for (const f of DATA_FILES) fs.writeFileSync(path.join(cwd, f), `${JSON.stringify(data[f], null, 2)}\n`);
}

/** A bare "GitHub" whose main lists a, b and c, and has x excluded. */
function github() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "data-branch-test-"));
  roots.push(root);
  const seed = path.join(root, "seed");
  fs.mkdirSync(path.join(seed, "data"), { recursive: true });
  git(seed, "init", "-q", "-b", "main");
  writeData(seed, {
    [FEED]: [site("a"), site("b"), site("c")],
    [ADDITIONS]: [site("c", { source: "review" })],
    [EXCLUDED]: [site("x", { kind: "down", last_checked: "2026-12-01" }), site("y", { kind: "down", last_checked: "2026-12-01" })],
  });
  fs.writeFileSync(path.join(seed, "code.txt"), "main\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-q", "-m", "seed");
  git(root, "clone", "-q", "--bare", seed, "origin.git");
  return { root, origin: path.join(root, "origin.git") };
}

let clones = 0;
/** A checkout as the nightly jobs make it: main only, one commit deep, with the release's code in the tree. */
function checkout(gh) {
  const dir = path.join(gh.root, `job-${++clones}`);
  git(gh.root, "clone", "-q", "--depth", "1", "--single-branch", `file://${gh.origin}`, dir);
  fs.writeFileSync(path.join(dir, "code.txt"), "the release\n");
  return dir;
}

/** The end of a nightly job: commit, move onto the newest main (unless `old`), push. */
function pushJob(dir, branch, change, { old = false } = {}) {
  const data = readData(dir, "HEAD");
  change(data);
  writeData(dir, data);
  git(dir, "switch", "-q", "-c", branch);
  git(dir, "add", ...DATA_FILES);
  git(dir, "commit", "-q", "-m", `update ${branch}`, "-m", "Release-note: skip");
  let commit = "HEAD";
  if (!old) {
    git(dir, "fetch", "-q", "--no-tags", "--depth", "1", "origin", "main");
    const r = script(dir, "rebase", "--base", "HEAD~1", "--ours", "HEAD", "--onto", "FETCH_HEAD");
    assert.equal(r.status, 0, r.stderr);
    commit = r.stdout.trim();
    if (!commit) return null;
  }
  git(dir, "push", "-q", "--force", "origin", `${commit}:refs/heads/${branch}`);
  assert.equal(fs.readFileSync(path.join(dir, "code.txt"), "utf8"), "the release\n", "the release's code in the tree is untouched");
  return commit;
}

/** Whether GitHub could merge the branch into main. */
const mergeable = (gh, branch) => spawnSync("git", ["merge-tree", "--write-tree", "main", branch], { cwd: gh.origin, env: GIT_ENV }).status === 0;

/** GitHub's squash merge. */
function squash(gh, branch) {
  assert.ok(mergeable(gh, branch), `${branch} is in conflict`);
  const tree = git(gh.origin, "merge-tree", "--write-tree", "main", branch).split("\n")[0];
  git(gh.origin, "update-ref", "refs/heads/main", git(gh.origin, "commit-tree", tree, "-p", "main", "-m", branch));
}

/** What data-refresh.yml does after a change to the data files on main. */
function refresh(gh, branch) {
  const dir = path.join(gh.root, `refresh-${++clones}`);
  git(gh.root, "clone", "-q", `file://${gh.origin}`, dir);
  return script(dir, "refresh", branch);
}

// What each night's jobs changed in December: discovery's new sites on one
// side, sites back from the archive on the other, both at the end of the files.
const syncChange = (d) => {
  d[FEED].splice(1, 0, site("a2")); // the community list adds one in the middle
  d[FEED].push(site("found"));
  d[ADDITIONS].push(site("found", { source: "discovery" }));
};
const healthChange = (d) => {
  d[FEED].push(site("x"));
  d[ADDITIONS].push(site("x", { source: "left_community_list" }));
  d[EXCLUDED] = d[EXCLUDED].filter((e) => e.name !== "x").map((e) => ({ ...e, last_checked: "2026-12-20" }));
};
const bothLanded = (gh) => {
  const d = readData(gh.origin, "main");
  assert.deepEqual([...names(d[FEED])].sort(), ["a", "a2", "b", "c", "found", "x"]);
  assert.deepEqual([...names(d[ADDITIONS])].sort(), ["c", "found", "x"]);
  assert.deepEqual(d[EXCLUDED], [site("y", { kind: "down", last_checked: "2026-12-20" })]);
};

test("the clash as it happened: pushed from the checkout, the health pull request conflicts with the sync that merged meanwhile", () => {
  const gh = github();
  const [sync, health] = [checkout(gh), checkout(gh)]; // both start at 20:30
  pushJob(sync, SYNC, syncChange, { old: true });
  squash(gh, SYNC);
  pushJob(health, HEALTH, healthChange, { old: true });
  assert.equal(mergeable(gh, HEALTH), false);
});

test("the sync merges while the health check runs: its pull request opens on the newest main", () => {
  const gh = github();
  const [sync, health] = [checkout(gh), checkout(gh)];
  pushJob(sync, SYNC, syncChange);
  squash(gh, SYNC);
  const commit = pushJob(health, HEALTH, healthChange);
  assert.equal(git(health, "log", "-1", "--format=%B", commit), `update ${HEALTH}\n\nRelease-note: skip`);
  assert.deepEqual(git(health, "diff", "--name-only", "FETCH_HEAD", commit).split("\n").sort(), [...DATA_FILES].sort(), "data only, never the release's code");
  squash(gh, HEALTH);
  bothLanded(gh);
});

for (const [first, second] of [[SYNC, HEALTH], [HEALTH, SYNC]]) {
  test(`both pull requests are open: after ${first} merges, the refresh frees ${second}`, () => {
    const gh = github();
    const [sync, health] = [checkout(gh), checkout(gh)];
    pushJob(sync, SYNC, syncChange);
    pushJob(health, HEALTH, healthChange);
    squash(gh, first);
    assert.equal(mergeable(gh, second), false, "in conflict, as GitHub sees it");
    const r = refresh(gh, second);
    assert.equal(r.stdout.trim(), "refreshed", r.stderr);
    squash(gh, second);
    bothLanded(gh);
  });
}

test("a pull request that is not in conflict is left alone", () => {
  const gh = github();
  const [sync, health] = [checkout(gh), checkout(gh)];
  pushJob(sync, SYNC, (d) => d[FEED].splice(1, 0, site("a2")));
  pushJob(health, HEALTH, healthChange);
  squash(gh, SYNC);
  const before = git(gh.origin, "rev-parse", HEALTH);
  assert.equal(refresh(gh, HEALTH).stdout.trim(), "clean");
  assert.equal(git(gh.origin, "rev-parse", HEALTH), before);
});

test("a change main already has ends as nothing to push", () => {
  const gh = github();
  const [one, two] = [checkout(gh), checkout(gh)];
  pushJob(one, SYNC, healthChange);
  squash(gh, SYNC);
  assert.equal(pushJob(two, HEALTH, healthChange), null);
});

test("a data branch that changes anything but the data files is refused, not trimmed", () => {
  const gh = github();
  const [sync, health] = [checkout(gh), checkout(gh)];
  pushJob(health, HEALTH, healthChange);
  git(health, "checkout", "-q", "-f", HEALTH);
  fs.writeFileSync(path.join(health, "code.txt"), "by hand\n");
  git(health, "commit", "-q", "-am", "by hand");
  git(health, "push", "-q", "origin", HEALTH);
  pushJob(sync, SYNC, syncChange);
  squash(gh, SYNC);
  const before = git(gh.origin, "rev-parse", HEALTH);
  const r = refresh(gh, HEALTH);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /also changes code\.txt/);
  assert.equal(git(gh.origin, "rev-parse", HEALTH), before);
});

test("a site taken off by hand meanwhile stays off", () => {
  const base = { [FEED]: [site("a"), site("b")], [ADDITIONS]: [site("b")], [EXCLUDED]: [] };
  const main = { [FEED]: [site("a")], [ADDITIONS]: [], [EXCLUDED]: [site("b", { kind: "not_portfolio" }), "https://late.dev"] };
  // The nightly job still lists b, and lists one that was excluded while it ran.
  const ours = { [FEED]: [site("a"), site("b"), site("late")], [ADDITIONS]: [site("b"), site("new")], [EXCLUDED]: [] };
  const merged = mergeData(base, ours, main);
  assert.deepEqual(names(merged[FEED]), ["a"]);
  assert.deepEqual(names(merged[ADDITIONS]), ["new"]);
  assert.deepEqual(merged[EXCLUDED], main[EXCLUDED]);
});

test("one site both sides changed: field by field, main wins the field both changed", () => {
  const merged = mergeList(
    [site("a", { kind: "down", last_checked: "1", first_failed: "0" })],
    [site("a", { kind: "dead", last_checked: "2" })],
    [site("a", { kind: "owner_request", last_checked: "1", first_failed: "0" })]
  );
  assert.deepEqual(merged, [site("a", { kind: "owner_request", last_checked: "2" })]);
});

test("the same site added on both sides under two spellings is listed once, as main has it", () => {
  const merged = mergeList([], [{ name: "A", url: "https://www.a.dev/" }], [{ name: "A", url: "https://a.dev" }]);
  assert.deepEqual(merged, [{ name: "A", url: "https://a.dev" }]);
});

test("new sites keep their place in the list", () => {
  const list = (s) => [...s].map((n) => site(n));
  assert.equal(names(mergeList(list("bd"), list("abcde"), list("bdz"))).join(""), "abcdez");
});

test("both nightly jobs push through the script, and the refresh covers both branches", () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, ".github/workflows", f), "utf8");
  for (const [file, branch] of [["sync-upstream.yml", SYNC], ["health.yml", HEALTH]]) {
    const text = read(file);
    assert.match(text, new RegExp(`BRANCH: ${branch}\\n`));
    assert.match(text, /data-branch\.mjs rebase --base HEAD~1 --ours HEAD --onto FETCH_HEAD/, file);
    assert.doesNotMatch(text, /git push --force origin "HEAD:/, file);
    assert.ok(read("data-refresh.yml").includes(branch), branch);
  }
  for (const f of DATA_FILES) assert.ok(read("data-refresh.yml").includes(`- ${f}\n`), f);
});
