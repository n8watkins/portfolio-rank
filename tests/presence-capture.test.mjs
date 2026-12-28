// The keys the audit's browser capture works with, and who gets them
// (.github/workflows/presence-capture.yml, scripts/presence-capture.mjs,
// lib/presence/audit/capture.mjs captureLaunch): the job opens sites nobody
// here has checked, so the browser is started without this process's
// environment, and no step of the job but the capture itself is given a key.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { captureLaunch } from "../lib/presence/audit/capture.mjs";

const PROXY = "http://127.0.0.1:9";

test("the browser is started with its sandbox, through the proxy, and with nothing of the environment but where things are", () => {
  const options = captureLaunch(PROXY, { PATH: "/bin", HOME: "/home/x", TURSO_AUTH_TOKEN: "t", R2_SECRET_ACCESS_KEY: "s", ANTHROPIC_API_KEY: "a", GITHUB_TOKEN: "g", NODE_OPTIONS: "--x", SOMETHING_NEW: "n" });
  assert.deepEqual(options.env, { PATH: "/bin", HOME: "/home/x" }, "a name that is not on the list is left out");
  assert.equal(options.chromiumSandbox, true, "Playwright turns the sandbox off unless told otherwise");
  assert.equal(options.proxy.server, PROXY);
  assert.ok(options.args.includes("--mute-audio"));
  // The capture job and the audit from the command line start their browser with this and nothing else.
  for (const file of ["scripts/presence-capture.mjs", "scripts/presence-audit.mjs"]) {
    const script = fs.readFileSync(file, "utf8");
    assert.deepEqual(script.match(/chromium\.launch\w*\(.*/g), ["chromium.launch(captureLaunch(proxy.url));"], file);
  }
});

test("a real Chromium started for the capture is handed no key", { skip: process.platform === "win32" && "needs a shell script" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "presence-capture-"));
  const given = path.join(dir, "env");
  // Chromium writes over its own copy of the environment, so it is noted on the way in: this stands in
  // for the browser, writes down what it was given and becomes the real one.
  const executablePath = path.join(dir, "chromium");
  fs.writeFileSync(executablePath, `#!/bin/sh\nenv > '${given}'\nexec '${chromium.executablePath()}' "$@"\n`, { mode: 0o755 });
  const secrets = { TURSO_DATABASE_URL: "libsql://canary-url", TURSO_AUTH_TOKEN: "canary-token", R2_ACCESS_KEY_ID: "canary-id", R2_SECRET_ACCESS_KEY: "canary-secret", R2_PRIVATE_BUCKET: "canary-bucket" };
  const before = Object.fromEntries(Object.keys(secrets).map((name) => [name, process.env[name]]));
  Object.assign(process.env, secrets);
  /** What the browser was given, once it has shown a page. The sandbox is off here: a machine that runs the tests may have none, and it changes no environment. */
  const handed = async (options) => {
    const browser = await chromium.launch({ ...options, executablePath, chromiumSandbox: false });
    try {
      await (await browser.newPage()).setContent("<p>hello</p>");
      return fs.readFileSync(given, "utf8");
    } finally {
      await browser.close();
    }
  };
  try {
    assert.match(await handed({ headless: true }), /TURSO_AUTH_TOKEN=canary-token/, "Playwright's own way hands them over, and this test sees it");
    const env = await handed(captureLaunch(PROXY));
    assert.match(env, /^PATH=/m);
    assert.doesNotMatch(env, /canary|TURSO_|R2_/);
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the workflow gives its keys to the capture step alone, and the storage key is the private bucket's own", () => {
  const text = fs.readFileSync(".github/workflows/presence-capture.yml", "utf8").replace(/^\s*#.*$/gm, "");
  const job = text.slice(text.indexOf("  capture:"), text.indexOf("  notify-failure:"));
  const [head, ...steps] = job.split(/^ {6}- /m);
  assert.doesNotMatch(text.slice(0, text.indexOf("  capture:")) + head, /secrets\./, "none for the whole workflow or job");
  /** The secrets a step gets the value of, not only whether they are set. */
  const values = (step) => [...step.matchAll(/(\w+): \$\{\{ secrets\.(\w+) \}\}/g)].map((m) => [m[1], m[2]]);
  const given = steps.filter((step) => values(step).length);
  assert.equal(given.length, 1);
  assert.match(given[0], /run: node scripts\/presence-capture\.mjs/);
  assert.match(steps[steps.indexOf(given[0]) - 1], /run: sudo sysctl -w kernel\.apparmor_restrict_unprivileged_userns=0/, "without it the runner has no sandbox for Chromium, which then does not start");
  assert.deepEqual(values(given[0]), [
    ["TURSO_DATABASE_URL", "TURSO_DATABASE_URL"],
    ["TURSO_AUTH_TOKEN", "TURSO_AUTH_TOKEN"],
    ["R2_ACCOUNT_ID", "R2_ACCOUNT_ID"],
    ["R2_ACCESS_KEY_ID", "R2_PRIVATE_ACCESS_KEY_ID"],
    ["R2_SECRET_ACCESS_KEY", "R2_PRIVATE_SECRET_ACCESS_KEY"],
    ["R2_PRIVATE_BUCKET", "R2_PRIVATE_BUCKET"],
  ]);
  assert.doesNotMatch(text, /secrets\.R2_(ACCESS_KEY_ID|SECRET_ACCESS_KEY)\b/, "the key the other jobs share is not named, not even as a fallback");
  // Each of them is checked before anything runs, by the name it has on GitHub.
  const check = steps.find((step) => step.startsWith("name: Check the settings"));
  const names = check.match(/for name in ([\w ]+); do/)[1].split(" ");
  assert.deepEqual([...names].sort(), values(given[0]).map(([, secret]) => secret).sort());
  for (const name of names) assert.ok(check.includes(`${name}: \${{ secrets.${name} != '' }}`), name);
});
