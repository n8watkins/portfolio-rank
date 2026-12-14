#!/usr/bin/env node
// Puts the pilot's "not a portfolio" drops back through discovery's checks
// (owner, 2026-12-13: "recheck the 3,277"). The import of 2026-12-13
// stored them as final drops, judged by the pilot's older rules; the rules
// have since been fixed (docs/DISCOVERY.md "What counts"), so each one goes
// back to `found` with its address, and the next runs fetch it once and judge
// it like any new site. Nothing is deleted.
//
//   node scripts/discovery-recheck-pilot.mjs <pilot folder>           # dry run: counts only
//   node scripts/discovery-recheck-pilot.mjs <pilot folder> --write   # does it
//
// Only rows the pilot import wrote touch: a pilot address whose row is
// `dropped` as `not_portfolio`. A site a run has judged since, or that its
// owner removed, is left alone.
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@libsql/client";
import { normalizeCandidate } from "../pipeline/discovery/normalize.mjs";
import { seenId } from "../lib/discovery/sites.mjs";

const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

/** Every pilot address, by its seen-set id. */
export function pilotAddresses(dir) {
  const out = new Map();
  for (const file of ["candidates.jsonl", "collected.jsonl"]) {
    for (const c of readJsonl(path.join(dir, file))) {
      const n = normalizeCandidate(c.url);
      if (n.ok) out.set(seenId(n.url).toString(), n.url);
    }
  }
  return out;
}

/** The pilot's not-portfolio drops in the database: [{ id, url }]. */
export async function pilotDrops(db, addresses) {
  const ids = [...addresses.keys()];
  const out = [];
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400);
    const res = await db.execute({
      sql: `SELECT CAST(id AS TEXT) AS id FROM discovery_sites WHERE status = 'dropped' AND reason = 'not_portfolio' AND id IN (${chunk.map(() => "?").join(",")})`,
      args: chunk.map((id) => BigInt(id)),
    });
    for (const r of res.rows) out.push({ id: String(r.id), url: addresses.get(String(r.id)) });
  }
  return out;
}

/** Sends the drops back to `found` with their address. Returns how many rows changed. */
export async function reopen(db, drops) {
  let n = 0;
  for (let i = 0; i < drops.length; i += 200) {
    const res = await db.batch(
      drops.slice(i, i + 200).map((d) => ({
        sql: "UPDATE discovery_sites SET status = 'found', reason = NULL, url = ?, tries = 0, recheck_at = NULL WHERE id = ? AND status = 'dropped' AND reason = 'not_portfolio'",
        args: [d.url, BigInt(d.id)],
      })),
      "write"
    );
    for (const r of res) n += r.rowsAffected;
  }
  return n;
}

async function main() {
  const dir = process.argv[2];
  if (!dir) throw new Error("usage: node scripts/discovery-recheck-pilot.mjs <pilot folder> [--write]");
  const env = process.env;
  const db = env.TURSO_DATABASE_URL
    ? createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN })
    : createClient({ url: `file:${env.LOCAL_DB_FILE ?? path.join(process.cwd(), "data", "portfoliorank.db")}` });
  const addresses = pilotAddresses(dir);
  const drops = await pilotDrops(db, addresses);
  console.log(`${addresses.size} pilot addresses; ${drops.length} dropped as not a portfolio`);
  if (!process.argv.includes("--write")) return console.log("dry run: nothing written (add --write)");
  console.log(`reopened ${await reopen(db, drops)} row(s) as found`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
