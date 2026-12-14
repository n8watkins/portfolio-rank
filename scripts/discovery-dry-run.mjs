#!/usr/bin/env node
// A dry run of the discovery pipeline on a sample of the pilot's sites,
// against a local SQLite file, never production (docs/DISCOVERY.md "A dry
// run on a local database").
//
//   node scripts/discovery-dry-run.mjs <pilot folder> --db <file.db> [--sample 60] [--offset 0.5] [--dropped] [--caps <json>] [--no-browser] [--summary <file.json>]
//
// It takes an evenly spread sample of the pilot's checked sites
// (candidates.jsonl), hands them to runDiscovery as one stand-in source, and
// lets the real stages do the rest: the list and seen-set checks, one
// guarded fetch per page (robots.txt first), the code checks and the
// filter, the route (clear -> approved, unsure -> a local review row), and
// the writes to the local file. Nothing is listed: that is list.mjs.
// Run it again on the same file and the seen-set skips every address the
// first run checked.
//
// Refuses to start when TURSO_DATABASE_URL is set, so it can't reach a
// shared database by accident.
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@libsql/client";
import { guardedFetch } from "../pipeline/net-guard-node.mjs";
import { normalizeCandidate } from "../pipeline/discovery/normalize.mjs";
import { cappedRenderer, discoveryCaps, listedKeys, markdownSummary, runDiscovery } from "../pipeline/discovery/run.mjs";
import { pilotVerdict, sourceOf } from "./discovery-import.mjs";

/** A pilot verdict the import wrote as a not_portfolio drop. */
const isPilotDrop = (v) => v.status === "dropped" && v.reason === "not_portfolio";

/**
 * An evenly spread sample of `n` rows (the same rows every time). `offset` (0 to 1) moves every pick
 * that share of the way to the next one: 0.5 gives a second sample with none of the first's rows.
 */
export function spreadSample(rows, n, offset = 0) {
  if (n >= rows.length) return rows.slice();
  const step = rows.length / n;
  return Array.from({ length: n }, (_, i) => rows[Math.floor((i + offset) * step)]);
}

/** The pilot's candidates as source items: normalized addresses with a seen-set source. */
export function pilotItems(candidates) {
  const items = [];
  for (const c of candidates) {
    const n = normalizeCandidate(c.url);
    const source = sourceOf(c.source);
    if (n.ok && source) items.push({ url: n.url, source, ...(c.repo ? { context: { repo: c.repo } } : {}) });
  }
  return items;
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const dir = process.argv[2];
  const file = arg("db");
  if (!dir || !file) throw new Error("usage: node scripts/discovery-dry-run.mjs <pilot folder> --db <file.db> [--sample 60] [--offset 0.5] [--dropped] [--caps <json>] [--no-browser] [--summary <file.json>]");
  if (process.env.TURSO_DATABASE_URL) throw new Error("TURSO_DATABASE_URL is set: a dry run only writes to a local file. Unset it first.");
  const n = Math.max(1, Number(arg("sample") ?? 60));
  const candidates = fs
    .readFileSync(path.join(dir, "candidates.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  // --dropped: only the sites the pilot import dropped as not a portfolio (the ones
  // scripts/discovery-recheck-pilot.mjs reopens), all of them unless --sample is given.
  const dropped = process.argv.includes("--dropped");
  const pool = dropped ? candidates.filter((c) => isPilotDrop(pilotVerdict(c))) : candidates;
  const items = pilotItems(dropped && !arg("sample") ? pool : spreadSample(pool, n, Number(arg("offset") ?? 0)));
  const db = createClient({ url: `file:${path.resolve(file)}` });
  const fetchPage = guardedFetch();
  // --caps '{"render":900}' changes a cap for this run, as DISCOVERY_CAPS does in production.
  const caps = discoveryCaps(JSON.stringify({ found: items.length, ...JSON.parse(arg("caps") ?? "{}") }));
  // The real browser for pages a plain fetch can't read, as in production (--no-browser leaves it out).
  const browser = cappedRenderer(process.argv.includes("--no-browser") ? 0 : caps.render);
  const io = {
    fetchPage,
    renderPage: browser.renderPage,
    // The README of a GitHub repo, for the template note; public, so a plain fetch.
    fetchText: async (url) => {
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
      return res.ok ? (await res.text()).slice(0, 300_000) : null;
    },
  };
  // One stand-in source, due on every run, that gives the sample.
  const sources = [{ key: "pilot-sample", every: 0, read: async (_ctx, cursor) => ({ items, cursor: { runs: (cursor?.runs ?? 0) + 1 } }) }];
  const summary = await runDiscovery({
    db,
    io,
    caps,
    sources,
    // Route too, so the run shows which kept sites the code finds clearly portfolios and which would wait
    // for the owner (in this local file only; nothing is listed: that is list.mjs, in the daily sync).
    routeOn: true,
    listed: listedKeys(path.join(process.cwd(), "data")),
    log: () => {},
  });
  await browser.close();
  summary.rendered = browser.count();
  console.log(markdownSummary(summary));
  const out = arg("summary");
  if (out) fs.writeFileSync(out, JSON.stringify(summary, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
