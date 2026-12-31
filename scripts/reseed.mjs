#!/usr/bin/env node
// By hand, for the daily step that lets a fixed site climb
// (lib/ranking/reseed-run.mjs, switched off by RESEED_ON in
// lib/ranking/config.mjs). It never runs the step itself: that is the daily
// tiers run's job, and only while the switch is on. No AI request.
//
//   node scripts/reseed.mjs                        what the last run did, and the sites whose new score waits for a look
//   node scripts/reseed.mjs --approve URL          what approving that site would do; with --apply the next run applies its score
//   node scripts/reseed.mjs --undo                 how many sites the step has moved; with --apply each goes back to the
//                                                  score its place came from before, with every vote it has now
//
// Switch RESEED_ON off and deploy before an undo: while it is on, the next run
// would do it all again, so --undo --apply refuses. The letters follow with
// the next daily run (or `node scripts/refresh-tiers.mjs --daily`).
//
// Database: Turso when TURSO_DATABASE_URL is set (with TURSO_AUTH_TOKEN), else
// the local file LOCAL_DB_FILE or data/portfoliorank.db.
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@libsql/client";
import { RESEED_ON } from "../lib/ranking/config.mjs";
import { approveReseed, reseedState, undoReseeds, waitingForLook } from "../lib/ranking/reseed-run.mjs";

const stop = (message) => {
  console.error(`reseed: ${message}`);
  process.exit(1);
};
const apply = process.argv.includes("--apply");
const at = process.argv.indexOf("--approve");
const approve = at < 0 ? null : (process.argv[at + 1] ?? "");
if (approve !== null && !/^https?:\/\//.test(approve)) stop("--approve needs the site's address, as the list shows it");
const undo = process.argv.includes("--undo");
if (undo && approve !== null) stop("--approve and --undo are two separate runs");
if (undo && apply && RESEED_ON) stop("switch RESEED_ON off first (lib/ranking/config.mjs): the next daily run would move the sites again");

const url = process.env.TURSO_DATABASE_URL;
const file = process.env.LOCAL_DB_FILE ?? path.join(process.cwd(), "data", "portfoliorank.db");
// Opening a missing file would create an empty one.
if (!url && !fs.existsSync(file)) stop(`no database: set TURSO_DATABASE_URL, or LOCAL_DB_FILE to an existing file (looked for ${file})`);
const db = createClient(url ? { url, authToken: process.env.TURSO_AUTH_TOKEN } : { url: `file:${file}` });

try {
  if (undo) {
    const r = await undoReseeds(db, { apply });
    if (!apply) console.log(`${r.sites} site(s) were moved by the step. Add --apply to put them back.`);
    else console.log(`${r.undone} of ${r.sites} site(s) put back.${r.skipped ? ` ${r.skipped} got a vote in between: run it again.` : ""} The letters follow with the next daily run.`);
  } else if (approve !== null) {
    const w = (await waitingForLook(db, { limit: 1000 })).find((x) => x.url === approve);
    if (!w) stop(`${approve} is not waiting for a look`);
    if (!apply) console.log(`${w.url}: code score ${w.from} to ${w.to}. Add --apply to approve it.`);
    else console.log((await approveReseed(db, approve)) ? `${w.url}: approved, the next daily run applies ${w.to}.` : `${w.url}: it changed in between, look again.`);
  } else {
    const s = await reseedState(db);
    console.log(`The step is ${RESEED_ON ? "on" : "off"}.`);
    if (!s) console.log("It has never run.");
    else console.log(`Last run ${s.at}: ${s.looked} looked at (${s.left} left), ${s.corrected} got a first result, ${s.up} up, ${s.down} down, ${s.confirm} wait for a second measurement, ${s.look} for a look, ${s.skipped} skipped for a vote.`);
    for (const w of s?.look ? await waitingForLook(db) : []) console.log(`  ${w.url}: code score ${w.from} to ${w.to}, since ${w.since.slice(0, 10)}`);
  }
} catch (e) {
  stop(String(e?.message ?? e));
} finally {
  db.close();
}
