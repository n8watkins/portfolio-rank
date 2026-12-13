// The ELO board (the ratings table) rebuilt from the vote log: every counted
// vote replayed in the order it was cast, from BASE_ELO, with the same step
// the app takes when a person votes (app/api/rank, lib/elo-core.mjs).
//
// Only people's votes count (lib/ranking/vote-log.mjs COUNTED_RATER): a
// practice vote and a vote of the retired AI judge move nothing here, whether
// or not their rows are still in the log. A site is on the board once it has
// a counted vote, so a site only the AI judge voted on leaves it.
//
// Used by scripts/retire-ai-ranking.mjs (owner, 2026-12-13). Nothing runs it
// day to day: a vote and an Undo update the two rows they touch.
import { BASE_ELO, K, K_STARRED, eloUpdate } from "./elo-core.mjs";
import { COUNTED_RATER } from "./ranking/vote-log.mjs";

/**
 * The board the vote log gives, without writing: url -> { elo, votes }, and
 * what each counted vote moved (vote id -> delta), which Undo reads back.
 */
export async function eloFromVotes(db) {
  const rows = (
    await db.execute({
      sql: "SELECT id, winner, loser, starred FROM votes WHERE rater_type = ? ORDER BY id",
      args: [COUNTED_RATER],
    })
  ).rows;
  const board = new Map();
  const deltas = new Map();
  const of = (url) => board.get(url) ?? { elo: BASE_ELO, votes: 0 };
  for (const r of rows) {
    const [winner, loser] = [String(r.winner), String(r.loser)];
    if (winner === loser) continue;
    const [w, l] = [of(winner), of(loser)];
    const step = eloUpdate(w.elo, l.elo, Number(r.starred) ? K_STARRED : K);
    board.set(winner, { elo: step.winner, votes: w.votes + 1 });
    board.set(loser, { elo: step.loser, votes: l.votes + 1 });
    deltas.set(Number(r.id), step.delta);
  }
  return { board, deltas, counted: rows.length };
}

/**
 * What a rebuild would change: rows that leave the board (no counted vote),
 * rows whose ELO or vote count differs or that are new, and counted votes
 * whose stored delta differs from the replay.
 */
export async function planEloRebuild(db) {
  const { board, deltas, counted } = await eloFromVotes(db);
  const stored = new Map((await db.execute("SELECT url, elo, votes FROM ratings")).rows.map((r) => [String(r.url), { elo: Number(r.elo), votes: Number(r.votes) }]));
  const remove = [...stored.keys()].filter((u) => !board.has(u));
  const write = [...board].filter(([u, r]) => stored.get(u)?.elo !== r.elo || stored.get(u)?.votes !== r.votes).map(([url, r]) => ({ url, ...r }));
  const storedDeltas = new Map(
    (await db.execute({ sql: "SELECT id, delta FROM votes WHERE rater_type = ?", args: [COUNTED_RATER] })).rows.map((r) => [Number(r.id), r.delta == null ? null : Number(r.delta)])
  );
  const fix = [...deltas].filter(([id, d]) => storedDeltas.get(id) !== d).map(([id, delta]) => ({ id, delta }));
  return { counted, board: board.size, stored: stored.size, remove, write, deltas: fix };
}

/**
 * Rebuilds the board in one transaction. Returns the plan it applied; a
 * second run finds nothing to change.
 */
export async function rebuildElo(db, { now = new Date() } = {}) {
  const plan = await planEloRebuild(db);
  const at = now.toISOString().slice(0, 19).replace("T", " ");
  const stmts = [
    ...plan.remove.map((url) => ({ sql: "DELETE FROM ratings WHERE url = ?", args: [url] })),
    ...plan.write.map((r) => ({
      sql: `INSERT INTO ratings (url, elo, votes, updated_at) VALUES (?, ?, ?, ?)
            ON CONFLICT(url) DO UPDATE SET elo = excluded.elo, votes = excluded.votes, updated_at = excluded.updated_at`,
      args: [r.url, r.elo, r.votes, at],
    })),
    ...plan.deltas.map((d) => ({ sql: "UPDATE votes SET delta = ? WHERE id = ?", args: [d.delta, d.id] })),
  ];
  if (stmts.length) await db.batch(stmts, "write");
  return plan;
}
