// The pictures of a site that stays hidden (the owner's rule, 2026-12-23): a
// site in the temporary pool (./not-working.mjs, stage 3) keeps its pictures
// for KEEP_HIDDEN_DAYS after the day it was hidden, then all of them are
// deleted. Its row, address, name, reason, dates, grade, votes and ratings
// stay, its checks go on to day 90, and if it comes back it is captured again.
//
// Deleting is on since the owner approved the first printed list (2026-12-30,
// DELETE_HIDDEN_PICTURES below). While it is off, and in a --dry-run, a run
// only reads: it lists the sites that are due and how many files each has. The
// switch is code on purpose, so changing it is a reviewed pull request, not a
// setting.
//
// How one site is done, so that a stop at any point is safe:
//   1. Claim: in one transaction, and only if the site is still hidden and
//      still due at that moment, a picture_deletes row is written and the
//      portfolios row stops naming its pictures (shot_key, meta.fullPage, the
//      first five seconds' files), with status 'live' set to 'pending'. A site
//      that has just passed a check does not match, so it is left alone.
//      From here no page, share image or list can name a deleted picture, and
//      a site that comes back is captured like a new one (./roster.mjs
//      dueForCapture takes a 'pending' row as soon as it is off the ladder).
//   2. Delete the files in every bucket, only those uploaded up to the claim:
//      a recapture reuses the same shot key, so a late retry must never touch
//      its new pictures.
//   3. Mark the picture_deletes row done.
// A claim that is not marked done is finished first by the next run, whatever
// became of the site since (back, archived, purged).
//
// Blog posts copy nothing: they name a site's picture by its key. The blog
// stops showing it at the claim (lib/deleted-pictures.mjs), and because blog
// pages are cached, the files of a site a post names wait RETAIN_DAYS after
// the claim, as replaced pictures do (./old-images.mjs).
//
// Left as before: duplicates and sites with a row waiting on the owner's
// review page, and rows off the list (./roster.mjs purgeDelisted).
import { ensureRosterSchema } from "./roster.mjs";
import { NOT_WORKING, VALID_MARKS } from "./not-working.mjs";
import { picturesNotStored } from "./first-five.mjs";
import { RETAIN_DAYS } from "./old-images.mjs";

/** The switch. On since the owner approved the first list the job printed (2026-12-30). */
export const DELETE_HIDDEN_PICTURES = true;

/** Days a site keeps its pictures, counted from the day it was hidden (health_marks.pool_since). */
export const KEEP_HIDDEN_DAYS = 30;
/** Sites a run may do, retries included: as many as the ladder hides in a day (HIDE_PER_DAY). */
export const HIDDEN_PER_RUN = 20;
/** Refuse the whole run when more than this share of the listed sites is due: a fault is likelier than that many dead sites. */
export const HIDDEN_MAX_SHARE = 0.05;

const DAY = 86400000;
const hasTable = async (db, name) => (await db.execute({ sql: "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", args: [name] })).rows.length > 0;

/**
 * SQL condition on portfolios `p` and health_marks `m`: hidden and not
 * recorded as a duplicate, with one argument, the cutoff the site must have
 * been hidden by. The last capture must be as old, so pictures taken while a
 * site was hidden get their own 30 days.
 */
const HIDDEN_LONG = `p.delisted_at IS NULL AND p.health = 'down' AND p.shot_key IS NOT NULL
  AND ${VALID_MARKS()} AND m.pool_stage = ${NOT_WORKING}
  AND julianday(m.pool_since) <= julianday(?1)
  AND (p.captured_at IS NULL OR julianday(p.captured_at) <= julianday(?1))
  AND COALESCE(p.health_reason, '') NOT LIKE 'duplicate of %'
  AND NOT EXISTS (SELECT 1 FROM portfolios o WHERE o.shot_key = p.shot_key AND o.url != p.url)`;
const WAITING = "EXISTS (SELECT 1 FROM status_reviews r WHERE r.url = p.url AND r.status = 'pending')";

/** The row's meta and facts without any stored picture in them; text that is not JSON is left as it is. */
export function withoutPictures({ meta, facts }) {
  const edit = (text, change) => {
    if (text == null) return null;
    let value;
    try {
      value = JSON.parse(String(text));
    } catch {
      return String(text);
    }
    return value && typeof value === "object" && change(value) ? JSON.stringify(value) : String(text);
  };
  return {
    // Without the old signature the next capture cannot take the page as unchanged and upload nothing (./capture.mjs nextFullPage).
    meta: edit(meta, (m) => "fullPage" in m && delete m.fullPage),
    facts: edit(facts, (f) => {
      if (!f.first_five) return false;
      f.first_five = picturesNotStored(f.first_five, "deleted: hidden for 30 days");
      return true;
    }),
  };
}

/** Claims one site (step 1 above). False when it is no longer hidden and due, or its row changed since it was read. */
async function claim(db, row, { cutoff, now, notWaiting }) {
  const at = now.toISOString();
  const due = `p.url = ?2 AND ${HIDDEN_LONG} AND ${notWaiting}`;
  const bare = withoutPictures(row);
  const done = await db.batch(
    [
      {
        sql: `INSERT INTO picture_deletes (url, shot_key, hidden_since, claimed_at)
              SELECT p.url, p.shot_key, m.pool_since, ?3 FROM portfolios p JOIN health_marks m ON m.url = p.url
              WHERE ${due} AND p.meta IS ?4 AND p.facts IS ?5
              ON CONFLICT(url) DO UPDATE SET shot_key = excluded.shot_key, hidden_since = excluded.hidden_since,
                claimed_at = excluded.claimed_at, deleted_at = NULL, files = 0, error = NULL`,
        args: [cutoff, row.url, at, row.meta, row.facts],
      },
      {
        sql: `UPDATE portfolios SET shot_key = NULL, meta = ?3, facts = ?4, status = CASE WHEN status = 'live' THEN 'pending' ELSE status END
              WHERE url = ?2 AND meta IS ?5 AND facts IS ?6
                AND EXISTS (SELECT 1 FROM portfolios p JOIN health_marks m ON m.url = p.url WHERE ${due})`,
        args: [cutoff, row.url, bare.meta, bare.facts, row.meta, row.facts],
      },
    ],
    "write"
  );
  return Number(done[1].rowsAffected) > 0;
}

/**
 * One run. `deleteShots(shotKey, { before })` deletes a site's files uploaded
 * up to `before` (a Date) in every bucket and returns how many; it throws when
 * any could not be deleted. `countShots(shotKey)` only counts them, for the
 * report. `enabled` is the switch above: with it off, or with `dryRun`,
 * nothing is changed or deleted.
 *
 * Returns { enabled, due: [{ url, hiddenSince, files }], unfinished, listed,
 * refused, deleted: [{ url, files }], failed: [{ url, error }], back, left,
 * waitingForCache }: `files` is null when not counted, `back` the sites that
 * stopped being due between the list and the delete, `left` those over the cap.
 */
export async function cleanHiddenPictures(
  db,
  { now = new Date(), enabled = DELETE_HIDDEN_PICTURES, dryRun = false, days = KEEP_HIDDEN_DAYS, limit = HIDDEN_PER_RUN, maxShare = HIDDEN_MAX_SHARE, deleteShots, countShots, log = console.log } = {}
) {
  await ensureRosterSchema(db);
  const on = enabled === true && !dryRun;
  const cutoff = new Date(now.getTime() - days * DAY).toISOString();
  const notWaiting = (await hasTable(db, "status_reviews")) ? `NOT ${WAITING}` : "1";
  const rows = (
    await db.execute({
      sql: `SELECT p.url, p.shot_key, p.meta, p.facts, m.pool_since FROM portfolios p JOIN health_marks m ON m.url = p.url
            WHERE ${HIDDEN_LONG} AND ${notWaiting} ORDER BY julianday(m.pool_since), p.url`,
      args: [cutoff],
    })
  ).rows.map((r) => ({ url: String(r.url), shotKey: String(r.shot_key), hiddenSince: String(r.pool_since), meta: r.meta ?? null, facts: r.facts ?? null }));

  // Claims an earlier run did not finish. Those of a site a post names wait for the cached blog pages to go.
  const named = (await hasTable(db, "posts")) ? "EXISTS (SELECT 1 FROM posts b WHERE instr(b.images, d.shot_key || '/') > 0)" : "0";
  const open = (await db.execute(`SELECT d.url, d.shot_key, d.claimed_at, ${named} AS named FROM picture_deletes d WHERE d.deleted_at IS NULL ORDER BY d.claimed_at, d.url`)).rows.map((r) => ({
    url: String(r.url),
    shotKey: String(r.shot_key),
    claimedAt: String(r.claimed_at),
    named: Number(r.named) === 1,
  }));
  const cached = (c) => c.named && now.getTime() - Date.parse(c.claimedAt) < RETAIN_DAYS * DAY;
  const unfinished = open.filter((c) => !cached(c));

  const listed = Number((await db.execute("SELECT COUNT(*) AS n FROM portfolios WHERE delisted_at IS NULL")).rows[0].n);
  const out = {
    enabled: on,
    due: rows.map((r) => ({ url: r.url, hiddenSince: r.hiddenSince, files: null })),
    unfinished: unfinished.length,
    listed,
    refused: rows.length > listed * maxShare,
    deleted: [],
    failed: [],
    back: 0,
    left: 0,
    waitingForCache: open.length - unfinished.length,
  };

  if (!on) {
    for (const [i, r] of rows.entries()) {
      try {
        if (countShots) out.due[i].files = Number(await countShots(r.shotKey));
      } catch (e) {
        log(`could not count the pictures of ${r.url}: ${String(e?.message ?? e).slice(0, 120)}`);
      }
      log(`would delete the pictures of ${r.url} (hidden since ${r.hiddenSince.slice(0, 10)}, ${out.due[i].files ?? "unknown"} files)`);
    }
    return out;
  }
  if (out.refused) {
    log(`refusing: the pictures of ${rows.length} of ${listed} listed sites are due, more than ${maxShare * 100}%; nothing deleted (check the health check first)`);
    return out;
  }
  if (typeof deleteShots !== "function") throw new Error("cleanHiddenPictures: needs deleteShots");

  const finish = async (c) => {
    try {
      const files = Number(await deleteShots(c.shotKey, { before: new Date(c.claimedAt) })) || 0;
      // claimed_at too: only this claim, never a later one of the same site.
      await db.execute({ sql: "UPDATE picture_deletes SET deleted_at = ?, files = ?, error = NULL WHERE url = ? AND claimed_at = ?", args: [now.toISOString(), files, c.url, c.claimedAt] });
      out.deleted.push({ url: c.url, files });
    } catch (e) {
      const error = String(e?.message ?? e).slice(0, 200);
      out.failed.push({ url: c.url, error });
      log(`deleting the pictures of ${c.url} failed, the next run tries again: ${error}`);
      await db.execute({ sql: "UPDATE picture_deletes SET error = ? WHERE url = ? AND claimed_at = ?", args: [error, c.url, c.claimedAt] }).catch(() => {});
    }
  };

  let room = limit;
  for (const c of unfinished.slice(0, room)) {
    await finish(c);
    room--;
  }
  for (const [i, r] of rows.entries()) {
    if (room <= 0) {
      out.left = rows.length - i;
      break;
    }
    if (!(await claim(db, r, { cutoff, now, notWaiting }))) {
      out.back++;
      log(`left alone: ${r.url} is no longer hidden, or its row changed since it was listed`);
      continue;
    }
    room--;
    const c = (await db.execute({ sql: `SELECT ${named} AS named FROM picture_deletes d WHERE d.url = ?`, args: [r.url] })).rows[0];
    if (Number(c?.named) === 1) out.waitingForCache++;
    else await finish({ url: r.url, shotKey: r.shotKey, claimedAt: now.toISOString() });
  }
  return out;
}

/** The run's section of the job summary. */
export function hiddenPicturesReport(r) {
  const n = (x) => x.toLocaleString("en-US");
  const lines = [`### Pictures of sites hidden for ${KEEP_HIDDEN_DAYS}+ days`, ""];
  if (r.enabled) {
    lines.push(
      r.refused
        ? `Refused: ${n(r.due.length)} of ${n(r.listed)} listed sites are due, more than ${HIDDEN_MAX_SHARE * 100}%. Nothing was deleted.`
        : `${n(r.deleted.length)} site(s) done (${n(r.deleted.reduce((a, d) => a + d.files, 0))} files), ${n(r.failed.length)} failed and tried again next run, ${n(r.back)} left alone because they changed, ${n(r.left)} left for the next run (at most ${HIDDEN_PER_RUN} a run).`
    );
    for (const d of r.deleted) lines.push(`- ${d.url}: ${n(d.files)} file(s) deleted`);
    for (const f of r.failed) lines.push(`- ${f.url}: failed`);
  } else {
    const counted = r.due.filter((d) => d.files != null);
    lines.push(`Deleting is off: nothing was deleted. It would delete the pictures of ${n(r.due.length)} site(s) (${n(counted.reduce((a, d) => a + d.files, 0))} files counted), at most ${HIDDEN_PER_RUN} sites a run.`);
    if (r.refused) lines.push("", `With deleting on, this run would refuse: that is more than ${HIDDEN_MAX_SHARE * 100}% of the ${n(r.listed)} listed sites.`);
    if (r.due.length) lines.push("");
    for (const d of r.due) lines.push(`- ${d.url}: hidden since ${d.hiddenSince.slice(0, 10)}, ${d.files == null ? "files not counted" : `${n(d.files)} file(s)`}`);
    if (r.unfinished) lines.push("", `${n(r.unfinished)} earlier delete(s) are not finished.`);
  }
  if (r.waitingForCache) lines.push("", `${n(r.waitingForCache)} site(s) named in a blog post wait ${RETAIN_DAYS} days for cached pages to go before their files are deleted.`);
  return `${lines.join("\n")}\n`;
}
