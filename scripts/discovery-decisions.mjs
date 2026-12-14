// The decisions discovery made on its own (lib/discovery/sites.mjs decisionLog): the sites a
// rule cleared for the list and the ones it dropped, with their addresses, so the owner can
// check them after the trial week (owner, 2026-12-14). Reads only; nothing is changed.
//   pass-env run -e TURSO_DATABASE_URL=portfolio-rank/TURSO_DATABASE_URL \
//     -e TURSO_AUTH_TOKEN=portfolio-rank/TURSO_AUTH_TOKEN -- node scripts/discovery-decisions.mjs
//     [--since 2026-12-14] [--until 2026-12-22] [--json FILE]
import { createClient } from "@libsql/client";
import { writeFileSync } from "node:fs";
import { ensureDiscoveryTables } from "../lib/discovery/sites.mjs";

const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};

/**
 * The logged decisions in a window, the latest per site (a site rechecked twice shows once),
 * grouped as { listed, dropped } with the drops counted by reason.
 * @param {any} db
 * @param {{ since: string, until?: string | null }} o
 */
export async function decisionsIn(db, { since, until = null }) {
  const rows = (
    await db.execute({
      sql: `SELECT d.url, d.outcome, d.reason, d.decided_by, d.at, d.confirmed FROM discovery_decisions d
            WHERE d.at >= ? AND (? IS NULL OR d.at < ?)
              AND d.id = (SELECT MAX(x.id) FROM discovery_decisions x WHERE x.site_key = d.site_key AND x.at >= ? AND (? IS NULL OR x.at < ?))
            ORDER BY d.outcome, d.reason, d.url`,
      args: [since, until, until, since, until, until],
    })
  ).rows.map((r) => ({ url: String(r.url), outcome: String(r.outcome), reason: r.reason == null ? null : String(r.reason), by: String(r.decided_by), at: String(r.at), confirmed: r.confirmed == null ? null : String(r.confirmed) }));
  const listed = rows.filter((r) => r.outcome === "listed");
  const dropped = rows.filter((r) => r.outcome === "dropped");
  const byReason = {};
  for (const r of dropped) byReason[r.reason ?? "unknown"] = (byReason[r.reason ?? "unknown"] ?? 0) + 1;
  return { since, until, listed, dropped, byReason };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!process.env.TURSO_DATABASE_URL) {
    console.error("TURSO_DATABASE_URL is required");
    process.exit(1);
  }
  const db = createClient({ url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN });
  await ensureDiscoveryTables(db);
  const out = await decisionsIn(db, { since: arg("--since", "2026-12-14"), until: arg("--until") });
  const file = arg("--json");
  if (file) writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`listed by the rule: ${out.listed.length}`);
  console.log(`dropped: ${out.dropped.length} (${Object.entries(out.byReason).map(([k, n]) => `${k} ${n}`).join(", ") || "none"})`);
  if (!file) for (const r of [...out.listed, ...out.dropped]) console.log(`${r.outcome}\t${r.reason ?? ""}\t${r.url}`);
}
