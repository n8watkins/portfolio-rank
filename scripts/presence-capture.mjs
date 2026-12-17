#!/usr/bin/env node
// The browser capture of one account's presence audit
// (docs/PRESENCE-AUDIT.md "The browser capture"). The Worker has no browser,
// so the audit's job (lib/presence/audit/job.mjs) asks for this and goes on
// with the stages that need no capture while it runs:
//
//   production   .github/workflows/presence-capture.yml, started by the
//                audit's Workflow with a workflow_dispatch (worker/presence-audit.ts)
//   locally      started as a child process by the local runner
//                (lib/presence/audit/service.ts)
//
//   node scripts/presence-capture.mjs --audit <audit id>
//
// It reads the audit's row for the addresses to open (the audit froze them
// when it started), opens them in headless Chromium through the filtering
// proxy (pipeline/net-guard-node.mjs: the page chooses what it loads, and
// none of it may reach the runner's own network), stores the screenshots,
// the rendered pages and the pictures of a person it found in the private
// bucket, and writes the manifest into the row. The audit sees it there.
//
// The repository is public and so are its Actions logs: this prints no
// address, no name and nothing it read, only what step it is on. The id it
// is given names an audit and grants nothing.
//
// Environment: TURSO_DATABASE_URL and TURSO_AUTH_TOKEN (or LOCAL_DB_FILE
// locally); the bucket as R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
// R2_SECRET_ACCESS_KEY and R2_PRIVATE_BUCKET (or PRESENCE_TEST_FILES_DIR, a
// local folder, locally).
import { createClient } from "@libsql/client";
import { isPublicHttpUrl } from "../lib/net-guard.mjs";
import { folderStore, s3Store, saveCapture } from "../lib/presence/audit/artifacts.mjs";
import { captureSite, captureTop } from "../lib/presence/audit/capture.mjs";
import { AUDIT_ID } from "../lib/presence/keys.mjs";
import { UA } from "../pipeline/gate.mjs";
import { createFilteringProxy } from "../pipeline/net-guard-node.mjs";

const args = process.argv.slice(2);
const one = (/** @type {string} */ flag) => args.flatMap((a, i) => (a === flag && args[i + 1] ? [args[i + 1]] : []))[0];
const STARTED = Date.now();
/** A line for the run's log, with the seconds since the job started (the audit waits a fixed time for this job). */
const say = (/** @type {string} */ line) => console.log(`presence-capture: ${line} (${Math.round((Date.now() - STARTED) / 1000)}s)`);

function database() {
  if (process.env.TURSO_DATABASE_URL) return createClient({ url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN });
  if (process.env.LOCAL_DB_FILE) return createClient({ url: `file:${process.env.LOCAL_DB_FILE}`, timeout: 10_000 });
  throw new Error("no database: set TURSO_DATABASE_URL, or LOCAL_DB_FILE locally");
}

async function fileStore() {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_PRIVATE_BUCKET } = process.env;
  if (R2_ACCOUNT_ID && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_PRIVATE_BUCKET) {
    const commands = await import("@aws-sdk/client-s3");
    const s3 = new commands.S3Client({ region: "auto", endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY } });
    return s3Store({ send: (command) => s3.send(command), commands, bucket: R2_PRIVATE_BUCKET });
  }
  if (process.env.PRESENCE_TEST_FILES_DIR) return folderStore(process.env.PRESENCE_TEST_FILES_DIR);
  throw new Error("nowhere to store the capture: set the R2_* variables and R2_PRIVATE_BUCKET, or PRESENCE_TEST_FILES_DIR locally");
}

/** The capture column of a row that is still waiting for this job, or null. */
async function waitingCapture(/** @type {import("@libsql/client").Client} */ db, /** @type {string} */ id) {
  const row = (await db.execute({ sql: "SELECT capture FROM presence_audits WHERE id = ? AND status IN ('queued', 'running')", args: [id] })).rows[0];
  if (!row?.capture) return null;
  const capture = JSON.parse(String(row.capture));
  return capture?.status === "waiting" ? capture : null;
}

/** Writes the capture column, only while the audit still waits for it. Returns whether it did. */
async function answer(/** @type {import("@libsql/client").Client} */ db, /** @type {string} */ id, /** @type {unknown} */ capture) {
  const r = await db.execute({
    sql: "UPDATE presence_audits SET capture = ?, heartbeat_at = ? WHERE id = ? AND status IN ('queued', 'running') AND json_extract(capture, '$.status') = 'waiting'",
    args: [JSON.stringify(capture), new Date().toISOString(), id],
  });
  return r.rowsAffected > 0;
}

async function main() {
  const id = one("--audit") ?? "";
  if (!AUDIT_ID.test(id)) {
    console.error("presence-capture: give --audit <audit id>");
    process.exit(2);
  }
  const db = database();
  const waiting = await waitingCapture(db, id);
  if (!waiting) {
    say("this audit is not waiting for a capture; nothing to do");
    return;
  }
  const site = String(waiting.site ?? "");
  const also = (Array.isArray(waiting.also) ? waiting.also : []).map(String).filter(isPublicHttpUrl).slice(0, 3);
  let step = "starting";
  try {
    if (!isPublicHttpUrl(site)) throw new Error("the address is not a public web address");
    const store = await fileStore();
    const { chromium } = await import("playwright");
    // Two full loads of the site (desktop, phone) and its other sites go through one proxy.
    const proxy = await createFilteringProxy({ maxBytes: 300 * 1024 * 1024 });
    const browser = await chromium.launch({ headless: true, proxy: { server: proxy.url }, args: ["--mute-audio", "--proxy-bypass-list=<-loopback>"] });
    /** @type {Awaited<ReturnType<typeof captureSite>>} */
    let capture;
    /** @type {import("../lib/presence/audit/types").ExtraSite[]} */
    const extras = [];
    try {
      step = "opening the site";
      say(step);
      capture = await captureSite(browser, site, String(waiting.name ?? ""), { userAgent: UA });
      for (const [i, url] of also.entries()) {
        step = `opening another site (${i + 1} of ${also.length})`;
        say(step);
        /** @type {{ html?: string }} */
        const page = {};
        const host = new URL(url).host;
        const desktopTop = await captureTop(browser, url, `also-${i + 1}`, `${host}, another site of the same person: first screen on desktop`, page, { userAgent: UA });
        extras.push({ url, capture: { desktopTop, renderedHtml: page.html } });
      }
    } finally {
      await browser.close().catch(() => {});
      await proxy.close().catch(() => {});
    }
    step = "storing the capture";
    say(step);
    const manifest = await saveCapture(store, { env: String(waiting.env ?? "local"), auditId: id }, { url: site, capture, also: extras });
    const taken = await answer(db, id, { ...waiting, status: "ready", manifest });
    if (!taken) {
      // The audit stopped waiting (it timed out, or was ended): nothing points at these files.
      await store.delete(manifest.keys).catch(() => {});
      say("the audit no longer waits for this capture; its files were removed");
      return;
    }
    say(`done: ${manifest.keys.length} files, ${manifest.site?.portraits.length ?? 0} pictures of a person found`);
  } catch (e) {
    // What went wrong goes in the row, for the audit to tell its owner. The log says only where it stopped.
    await answer(db, id, { ...waiting, status: "failed", error: `while ${step}: ${String(/** @type {any} */ (e)?.message ?? e).split("\n")[0].slice(0, 200)}` }).catch(() => {});
    say(`failed while ${step}`);
    // A site that would not open is the site's trouble, and the audit says so to its owner: the job did its
    // work. Anything else (the browser, the bucket, the database) is ours, and fails the run so it is seen.
    process.exitCode = step.startsWith("opening") ? 0 : 1;
  }
}

await main();
