// The decisions discovery made on its own (lib/discovery/decisions.mjs): the sites a rule
// cleared for the list, dropped, or sent to the owner's review, with their addresses, so the
// owner can check them after the trial week (owner, 2026-12-14). Reads only.
//   pass-env run -e TURSO_DATABASE_URL=portfolio-rank/TURSO_DATABASE_URL \
//     -e TURSO_AUTH_TOKEN=portfolio-rank/TURSO_AUTH_TOKEN -- node scripts/discovery-decisions.mjs
//     [--since 2026-12-14] [--until 2026-12-22] [--json FILE]
import { createClient } from "@libsql/client";
import { writeFileSync } from "node:fs";
import { ensureDiscoveryTables } from "../lib/discovery/sites.mjs";
import { decisionsIn } from "../lib/discovery/decisions.mjs";
import { ensureReviewSchema } from "../lib/reviews/store.mjs";

export { decisionsIn };

const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!process.env.TURSO_DATABASE_URL) {
    console.error("TURSO_DATABASE_URL is required");
    process.exit(1);
  }
  const db = createClient({ url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN });
  await ensureDiscoveryTables(db);
  await ensureReviewSchema(db);
  const out = await decisionsIn(db, { since: arg("--since", "2026-12-14"), until: arg("--until") });
  const file = arg("--json");
  if (file) writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`listed by the rule: ${out.listed.length}`);
  console.log(`dropped: ${out.dropped.length} (${Object.entries(out.byReason).map(([k, n]) => `${k} ${n}`).join(", ") || "none"})`);
  console.log(`sent to review: ${out.review.length}`);
  if (!file) for (const r of [...out.listed, ...out.dropped, ...out.review]) console.log(`${r.outcome}\t${r.reason ?? ""}\t${r.owner ?? ""}\t${r.url}`);
}
