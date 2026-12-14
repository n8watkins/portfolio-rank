// The grade_caps table's housekeeping and the network keys the API routes
// rate-limit by. The old visitor grader's own daily caps (GRADER_CAPS) are
// retired with it (owner, 2026-12-13); the table now holds the free tools'
// counters (lib/tools/caps.mjs), pruned nightly (pipeline/retention.mjs).

/** Deletes counters of days before `day` (housekeeping). */
export async function pruneCaps(db, { day }) {
  const r = await db.execute({ sql: "DELETE FROM grade_caps WHERE day < ?", args: [day] });
  return r.rowsAffected;
}

/**
 * The network a client is on, for the per-network cap: the IPv4 address
 * itself, or the /64 prefix of an IPv6 address (one home or phone usually
 * gets a whole /64). "" when unknown.
 */
export function networkOf(ip) {
  const a = String(ip ?? "").trim().toLowerCase();
  if (!a) return "";
  if (/^\d+\.\d+\.\d+\.\d+$/.test(a)) return a;
  const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1];
  if (!a.includes(":")) return "";
  // Expand "::" to find the first four groups.
  const [head, tail = ""] = a.split("::");
  const h = head ? head.split(":") : [];
  const t = a.includes("::") ? (tail ? tail.split(":") : []) : [];
  const groups = a.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** The IPv6 /48 a client is on (from networkOf's /64), for the per-/48 cap; "" for IPv4 or unknown. */
export function network48Of(ip) {
  const n = networkOf(ip);
  if (!n.endsWith("::/64")) return "";
  return `${n.split(":").slice(0, 3).join(":")}::/48`;
}
