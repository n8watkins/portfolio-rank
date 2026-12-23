// The Turso account's use and its plan's limits, from the Platform API, for the
// daily snapshot (scripts/limits-snapshot.mjs).
//
//   GET /v1/organizations/{org}/usage         this billing cycle's use
//   GET /v1/organizations/{org}/subscription  the plan's name
//   GET /v1/organizations/{org}/plans         every plan's quotas
//   (https://docs.turso.tech/api-reference/organizations/usage, .../subscription, .../plans)
//
// They need a platform API token, not a database token, with the scopes `read`
// (usage) and `org:read` (the plan), and nothing that can change anything:
//   https://docs.turso.tech/cli/auth/api-tokens/mint
//
// An answer without the numbers is an error, never a zero: a zero would read as
// "all is well" on the one limit that can take the site down.

const API = "https://api.turso.tech/v1/organizations";

const METRICS = [
  { key: "turso.read", usage: "rows_read", quota: "rowsRead" },
  { key: "turso.write", usage: "rows_written", quota: "rowsWritten" },
  { key: "turso.storage", usage: "storage_bytes", quota: "storage" },
];
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The current plan's quotas, or null when the answers do not say. */
export function planQuotas(subscription, plans) {
  const name = subscription?.subscription?.plan ?? subscription?.subscription?.name;
  const plan = (plans?.plans ?? []).find((p) => p.name === name);
  return plan?.quotas ? { name, quotas: plan.quotas } : null;
}

/**
 * The snapshot's values from the API's answers. Turso's reference calls the
 * organization's figures "total usage" and, field by field, what the plan
 * "allows"; the databases' totals are use without doubt. So the larger of the
 * two counts, except an organization figure that is exactly the plan's quota.
 */
export function tursoValues(usage, plan = null) {
  const org = usage?.organization;
  const databases = Array.isArray(org?.databases) ? org.databases : [];
  const values = {};
  for (const m of METRICS) {
    const quota = num(plan?.quotas?.[m.quota]);
    const total = num(org?.usage?.[m.usage]);
    const perDb = databases.map((d) => num(d?.total?.[m.usage])).filter((n) => n != null);
    const sum = perDb.length ? perDb.reduce((a, b) => a + b, 0) : null;
    const candidates = [sum, total != null && total !== quota ? total : null].filter((n) => n != null);
    if (!candidates.length) throw new Error(`the usage answer has no ${m.usage}`);
    values[m.key] = { used: Math.max(...candidates), ...(quota ? { cap: quota } : {}), detail: { via: "platform-api", plan: plan?.name ?? null, databases: databases.length } };
  }
  // An account with databases always stores something.
  if (!(values["turso.storage"].used > 0)) throw new Error("the usage answer says nothing is stored, which can't be right");
  return values;
}

/**
 * Measures the account. Throws when its use can't be read; a plan that can't be
 * read only leaves the caps to the free plan's (./limits.mjs) and adds a note.
 * @param {{ token: string, org: string, fetchImpl?: typeof fetch }} options
 */
export async function measureTurso({ token, org, fetchImpl = fetch }) {
  const get = async (what) => {
    const res = await fetchImpl(`${API}/${encodeURIComponent(org)}/${what}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`the Platform API answered ${res.status} for ${what}`);
    return res.json();
  };
  const usage = await get("usage");
  let plan = null;
  let note = null;
  try {
    plan = planQuotas(...(await Promise.all([get("subscription"), get("plans")])));
    if (!plan) note = "the plan's limits were not in the answer; the free plan's are used";
  } catch (e) {
    note = `the plan's limits could not be read (${e.message}); the free plan's are used`;
  }
  return { values: tursoValues(usage, plan), note };
}
