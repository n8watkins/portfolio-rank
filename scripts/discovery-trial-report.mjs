#!/usr/bin/env node
// The discovery trial against the regular sites (docs/DISCOVERY.md "The
// trial"): for each field, how many listed sites, their code scores, tiers,
// people's votes and win rate, and how many went dead or were taken off.
// Reads only; private (the trial tag never leaves the database and this).
//
//   node scripts/discovery-trial-report.mjs [--json]
//
// "Regular" is every other site discovery listed (the same sources and the
// same day's pace, kept by the old rules), so the comparison is like with
// like. The whole list's numbers are a last row, for scale.
// With TURSO_DATABASE_URL and TURSO_AUTH_TOKEN, or LOCAL_DB_FILE.
import path from "node:path";
import { pathToFileURL } from "node:url";
import { TRIAL } from "../lib/discovery/sites.mjs";
import { trialField } from "../lib/discovery/trial.mjs";

const num = (v) => (v == null ? null : Number(v));

/** The middle value and the quartiles of a list of numbers (null when empty). */
export function spread(values) {
  const v = values.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const at = (q) => v[Math.min(v.length - 1, Math.floor(q * (v.length - 1) + 0.5))];
  return { min: v[0], p25: at(0.25), median: at(0.5), p75: at(0.75), max: v[v.length - 1] };
}

/** Whether a listed site went dead or was taken off. */
export const isGone = (s) => s.delisted || s.health === "down" || ["dead", "parked", "error"].includes(s.status ?? "");

/**
 * Pure: groups sites ({ group, field, points, tier, votes, wins, faceoffs,
 * health, status, delisted }) by group and field.
 */
export function compare(sites) {
  const out = new Map();
  for (const s of sites) {
    const k = `${s.group}\t${s.field}`;
    if (!out.has(k)) out.set(k, { group: s.group, field: s.field, sites: [] });
    out.get(k).sites.push(s);
  }
  return [...out.values()]
    .map(({ group, field, sites: list }) => {
      const tiers = {};
      for (const s of list) if (s.tier) tiers[s.tier] = (tiers[s.tier] ?? 0) + 1;
      const votes = list.reduce((n, s) => n + (s.votes ?? 0), 0);
      const wins = list.reduce((n, s) => n + (s.wins ?? 0), 0);
      const faceoffs = list.reduce((n, s) => n + (s.faceoffs ?? 0), 0);
      const gone = list.filter(isGone).length;
      return {
        group,
        field,
        count: list.length,
        score: spread(list.map((s) => s.points)),
        tiers,
        votes,
        winRate: faceoffs ? wins / faceoffs : null,
        gone,
        goneRate: list.length ? gone / list.length : 0,
      };
    })
    .sort((a, b) => a.group.localeCompare(b.group) || b.count - a.count);
}

/** Every site discovery listed, with what the site knows about it now. */
export async function listedSites(db) {
  const rows = (
    await db.execute({
      sql: `SELECT s.url, s.trial, s.trial_rules, p.health, p.status, p.delisted_at,
                   t.points, t.tier, t.votes, t.wins, t.faceoffs
            FROM discovery_sites s
            LEFT JOIN portfolios p ON p.url = s.url
            LEFT JOIN tier_ratings t ON t.url = s.url
            WHERE s.status = 'listed' AND s.url IS NOT NULL`,
    })
  ).rows;
  return rows.map((r) => {
    const trial = String(r.trial ?? "") === TRIAL;
    return {
      group: trial ? "trial" : "regular",
      field: trial ? trialField(JSON.parse(String(r.trial_rules ?? "[]"))) : "software",
      url: String(r.url),
      points: num(r.points),
      tier: r.tier == null ? null : String(r.tier),
      votes: num(r.votes) ?? 0,
      wins: num(r.wins) ?? 0,
      faceoffs: num(r.faceoffs) ?? 0,
      health: r.health == null ? null : String(r.health),
      status: r.status == null ? null : String(r.status),
      delisted: r.delisted_at != null,
    };
  });
}

/** The whole list, for scale: one row. */
export async function wholeList(db) {
  const r = await db.execute(
    `SELECT t.points, t.tier, t.votes, t.wins, t.faceoffs, p.health, p.status, p.delisted_at
     FROM portfolios p LEFT JOIN tier_ratings t ON t.url = p.url`
  );
  return compare(
    r.rows.map((x) => ({
      group: "whole list",
      field: "all",
      points: num(x.points),
      tier: x.tier == null ? null : String(x.tier),
      votes: num(x.votes) ?? 0,
      wins: num(x.wins) ?? 0,
      faceoffs: num(x.faceoffs) ?? 0,
      health: x.health == null ? null : String(x.health),
      status: x.status == null ? null : String(x.status),
      delisted: x.delisted_at != null,
    }))
  );
}

const pct = (x) => (x == null ? "-" : `${Math.round(x * 100)}%`);

/** The report as a Markdown table. */
export function markdown(rows) {
  const lines = ["| Group | Field | Sites | Code score (25th / median / 75th) | Tiers | Votes | Win rate | Dead or taken off |", "|---|---|---:|---|---|---:|---:|---:|"];
  for (const r of rows) {
    const score = r.score ? `${r.score.p25} / ${r.score.median} / ${r.score.p75}` : "-";
    const tiers = Object.entries(r.tiers).sort().map(([t, n]) => `${t} ${n}`).join(", ") || "-";
    lines.push(`| ${r.group} | ${r.field} | ${r.count} | ${score} | ${tiers} | ${r.votes} | ${pct(r.winRate)} | ${r.gone} (${pct(r.goneRate)}) |`);
  }
  return lines.join("\n");
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { pipelineDb } = await import("../pipeline/roster.mjs");
  const db = pipelineDb(path.join(import.meta.dirname, ".."));
  const rows = [...compare(await listedSites(db)), ...(await wholeList(db))];
  console.log(process.argv.includes("--json") ? JSON.stringify(rows, null, 2) : markdown(rows));
}
