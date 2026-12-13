// The owner's one-time cleanup after the AI comparison job was retired
// (2026-12-13, docs/DECISIONS.md), as functions the script
// (scripts/retire-ai-ranking.mjs) and its test (tests/retire-ai-ranking.test.mjs)
// share:
//
//   planRetire    read-only: what is there to delete, rebuild and drop
//   checkBackup   a snapshot from scripts/backup-db.mjs --out, fresh and of
//                 this database, before anything is written
//   applyRetire   deletes the AI judge's rows from votes, rebuilds the ELO
//                 board and the tier ranking from people's votes, drops the
//                 six old tables
//
// Every step is safe to repeat: a second run finds no AI vote, an ELO board
// and a tier ranking that already match the vote log, and no table to drop.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { planEloRebuild, rebuildElo } from "../../lib/elo-rebuild.mjs";
import { COUNTED_RATER } from "../../lib/ranking/vote-log.mjs";
import { refreshTiers } from "../../lib/tiers-store.mjs";
import { SNAPSHOT_FORMAT } from "./snapshot.mjs";

/** The tables of the retired comparison boards and the removed change detection. Never votes, ratings or a tier table. */
export const OLD_TABLES = ["site_ratings", "rank_history", "ranking_runs", "comparisons", "rating_resets", "site_fingerprints"];

/** The rater_type of the retired AI judge's rows in votes. */
export const AI_RATER = "ai";

/** A backup older than this is refused. */
export const BACKUP_MAX_AGE_MINUTES = 60;

const count = async (db, sql, args = []) => Number((await db.execute({ sql, args })).rows[0]?.n ?? 0);

async function tableNames(db) {
  return new Set((await db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")).rows.map((r) => String(r.name)));
}

/**
 * What the cleanup would do, without writing:
 * { votes: { total, ai, people, practice, aiByRater }, elo (lib/elo-rebuild.mjs
 *   planEloRebuild), tiers: { rows, voted }, tables: [{ name, exists, rows }] }.
 */
export async function planRetire(db) {
  const have = await tableNames(db);
  for (const t of ["votes", "ratings"]) if (!have.has(t)) throw new Error(`this database has no ${t} table: is it the right database?`);
  const byType = new Map((await db.execute("SELECT rater_type, COUNT(*) AS n FROM votes GROUP BY rater_type")).rows.map((r) => [String(r.rater_type), Number(r.n)]));
  const aiByRater = (await db.execute({ sql: "SELECT rater_id, COUNT(*) AS n FROM votes WHERE rater_type = ? GROUP BY rater_id ORDER BY rater_id", args: [AI_RATER] })).rows.map((r) => ({
    rater: String(r.rater_id),
    n: Number(r.n),
  }));
  const tables = [];
  for (const name of OLD_TABLES) {
    const exists = have.has(name);
    tables.push({ name, exists, rows: exists ? await count(db, `SELECT COUNT(*) AS n FROM "${name}"`) : 0 });
  }
  const hasTiers = have.has("tier_ratings");
  return {
    votes: {
      total: [...byType.values()].reduce((s, n) => s + n, 0),
      ai: byType.get(AI_RATER) ?? 0,
      people: byType.get(COUNTED_RATER) ?? 0,
      practice: byType.get("anon") ?? 0,
      aiByRater,
    },
    elo: await planEloRebuild(db),
    tiers: {
      rows: hasTiers ? await count(db, "SELECT COUNT(*) AS n FROM tier_ratings") : 0,
      voted: hasTiers ? await count(db, "SELECT COUNT(*) AS n FROM tier_ratings WHERE votes > 0") : 0,
    },
    tables,
  };
}

/** True when the plan leaves nothing to delete, rebuild in the ELO board, or drop. */
export const nothingLeft = (plan) => plan.votes.ai === 0 && !plan.elo.remove.length && !plan.elo.write.length && !plan.elo.deltas.length && plan.tables.every((t) => !t.exists);

/**
 * Reads a snapshot written by `scripts/backup-db.mjs --out FILE` and checks it
 * against the plan. Returns { ok: true, at, ageMinutes, aiVotes } or
 * { ok: false, reason }. A good backup is at most BACKUP_MAX_AGE_MINUTES
 * old and holds everything the cleanup removes: every AI vote row and every
 * row of every old table that is there.
 */
export function checkBackup(file, plan, { now = new Date() } = {}) {
  const fail = (reason) => ({ ok: false, reason });
  let snap;
  try {
    const raw = readFileSync(file);
    const text = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw).toString("utf8") : raw.toString("utf8");
    snap = JSON.parse(text);
  } catch (e) {
    return fail(`cannot read ${file} as a snapshot (${String(e?.message ?? e).slice(0, 120)})`);
  }
  if (snap?.format !== SNAPSHOT_FORMAT || !snap.tables || typeof snap.exported_at !== "string") return fail(`${file} is not a format ${SNAPSHOT_FORMAT} snapshot from scripts/backup-db.mjs`);
  const taken = Date.parse(snap.exported_at);
  if (!Number.isFinite(taken)) return fail(`${file} has no readable export time`);
  const ageMinutes = Math.round((now.getTime() - taken) / 60000);
  if (ageMinutes > BACKUP_MAX_AGE_MINUTES) return fail(`the backup is ${ageMinutes} minutes old; take a new one (at most ${BACKUP_MAX_AGE_MINUTES} minutes)`);
  if (ageMinutes < -5) return fail("the backup's export time is in the future");
  const votes = snap.tables.votes;
  if (!votes) return fail("the backup has no votes table");
  const typeAt = votes.columns.indexOf("rater_type");
  const aiVotes = typeAt < 0 ? 0 : votes.rows.filter((r) => r[typeAt] === AI_RATER).length;
  if (aiVotes < plan.votes.ai) return fail(`the backup holds ${aiVotes} AI vote row(s) but the database has ${plan.votes.ai}: it is not a backup of this database as it is now`);
  if (votes.rows.length < plan.votes.total) return fail(`the backup holds ${votes.rows.length} vote row(s) but the database has ${plan.votes.total}`);
  for (const name of ["ratings", "tier_ratings"]) if (!snap.tables[name]) return fail(`the backup has no ${name} table`);
  for (const t of plan.tables) {
    if (!t.exists) continue;
    const saved = snap.tables[t.name];
    if (!saved) return fail(`the backup has no ${t.name} table, which is about to be dropped`);
    if (saved.rows.length < t.rows) return fail(`the backup holds ${saved.rows.length} row(s) of ${t.name} but the database has ${t.rows}`);
  }
  return { ok: true, at: snap.exported_at, ageMinutes, aiVotes };
}

/**
 * The cleanup, in order. Returns { deleted, elo, tiers, dropped }.
 * @param {any} db
 * @param {{ now?: Date, log?: (line: string) => void }} [opts]
 */
export async function applyRetire(db, { now = new Date(), log = () => {} } = {}) {
  // 1. The AI judge's rows leave the vote log; the vote counters follow by their triggers (lib/schema.mjs COUNTERS).
  const deleted = (await db.execute({ sql: "DELETE FROM votes WHERE rater_type = ?", args: [AI_RATER] })).rowsAffected;
  log(`votes: deleted ${deleted} AI judge row(s)`);
  // 2. The ELO board from people's votes only.
  const elo = await rebuildElo(db, { now });
  log(`ELO board: ${elo.remove.length} site(s) left the board, ${elo.write.length} row(s) written, ${elo.deltas.length} stored vote delta(s) corrected; ${elo.board} site(s) on it from ${elo.counted} people's vote(s)`);
  // 3. The tier ranking: the full rebuild, which replays people's votes only (lib/tiers-store.mjs).
  const tiers = await refreshTiers(db, { now: now.getTime() });
  log(`tier ranking: library ${tiers.library}, ${tiers.ranked} ranked, ${tiers.rows} rating row(s) written, ${tiers.updated} rank(s) written, ${tiers.cleared} cleared`);
  // 4. The old tables.
  const dropped = [];
  const have = await tableNames(db);
  for (const name of OLD_TABLES) {
    await db.execute(`DROP TABLE IF EXISTS "${name}"`);
    if (have.has(name)) dropped.push(name);
  }
  log(`old tables: dropped ${dropped.length ? dropped.join(", ") : "none (already gone)"}`);
  return { deleted, elo, tiers, dropped };
}

const s = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** The plan as the lines the script prints. */
export function planLines(plan) {
  const v = plan.votes;
  const lines = [];
  const raters = v.aiByRater.length ? ` (${v.aiByRater.map((r) => `${r.rater} ${r.n}`).join(", ")})` : "";
  lines.push(`votes: ${s(v.total, "row")}. Delete: ${s(v.ai, "AI judge row")}${raters}. Stay: ${s(v.people, "people's vote")} and ${s(v.practice, "practice vote")}.`);
  lines.push(
    `ELO board (ratings): ${s(plan.elo.stored, "row")} now. Rebuilt from ${s(plan.elo.counted, "people's vote")}: ${s(plan.elo.board, "site")} on the board, ` +
      `${s(plan.elo.remove.length, "site")} to leave it, ${s(plan.elo.write.length, "row")} to write, ${s(plan.elo.deltas.length, "stored vote delta")} to correct.`
  );
  lines.push(`tier ranking (tier_ratings): ${s(plan.tiers.rows, "row")}, ${plan.tiers.voted.toLocaleString("en-US")} of them with votes in them now. The full rebuild replays ${s(v.people, "people's vote")} and no AI vote.`);
  lines.push("old tables to drop:");
  const width = Math.max(...plan.tables.map((t) => t.name.length));
  for (const t of plan.tables) lines.push(`  ${t.name.padEnd(width)}  ${t.exists ? s(t.rows, "row") : "not there"}`);
  return lines;
}
