// Tiers by ELO (lib/tiers.mjs) on the hourly Cron Trigger ("15 * * * *",
// worker/index.ts), incremental (owner decision 2026-11-13): votes move their
// two portfolios at once (lib/tiers-db.mjs applyFaceoff); here, once a day,
// sites measured by code that have no Starting rank yet get one, then the
// cutoffs are found and only the letters that changed are rewritten
// (lib/tiers-store.mjs dailyRun: seedNewcomers, one pass over the list for
// the sites still to rank, then dailyTiers, a few thousand rows read at most).
// Between the two, sites with new measurements move (lib/ranking/reseed-run.mjs):
// switched off (RESEED_ON), and then that step returns before it reads
// anything. When more sites wait than one run takes (the first day after the
// switch goes on), every hour does a part until none is left.
// The very first run, with no tier data yet, is the full rebuild
// (lib/tiers-store.mjs refreshTiers). No AI request.
//
// Profiles stay in the edge cache for a day (./edge-cache.ts), so the profiles
// whose letter changed are purged by their tag (profileTag), and every profile
// after a full rebuild.
import { db as database } from "../lib/db";
import { RESEED_ON } from "../lib/ranking/config.mjs";
import { reseedRun, reseedState } from "../lib/ranking/reseed-run.mjs";
import { dailyDue, readTierMeta } from "../lib/tiers-db.mjs";
import { dailyRun, refreshTiers } from "../lib/tiers-store.mjs";
import { PROFILES_TAG, profileTag } from "./edge-cache";
import { type PurgeTags, purgeProfilesOf } from "./tier-purge";

const log = (event: string, data: Record<string, unknown> = {}) => console.log(JSON.stringify({ event, ...data }));

export async function tiersTick(scheduledTime: number, { purgeTags }: { purgeTags?: PurgeTags } = {}) {
  try {
    const db = database();
    const meta = await readTierMeta(db);
    if (!meta) {
      const r = await refreshTiers(db, { now: scheduledTime });
      if (purgeTags) await purgeTags([PROFILES_TAG]).catch(() => false);
      log("tiers.rebuild", { ...r });
      return r;
    }
    // Asked only while the step is on: switched off half way, it would never bring the number down.
    const more = RESEED_ON && ((await reseedState(db))?.left ?? 0) > 0;
    if (!more && !dailyDue(meta, scheduledTime)) return { skipped: "not_due" };
    let purged = 0;
    const r = await dailyRun(db, {
      now: scheduledTime,
      purge: async (urls: string[]) => void (purged += await purgeProfilesOf(urls, purgeTags, profileTag)),
      reseed: reseedRun,
    });
    log("tiers.daily", { ...r, purged });
    return { ...r, purged };
  } catch (e) {
    // Housekeeping: never fails the cron's other work; the next hour tries again.
    log("tiers.tick.failed", { error: String((e as Error)?.message ?? e).slice(0, 200) });
    return { error: "failed" };
  }
}
