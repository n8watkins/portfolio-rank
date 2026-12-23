// The second network for a site GitHub's machine cannot connect to (owner,
// 2026-12-22). A connect timeout says as much about the path between two
// networks as about the site: on 2026-12-17 and 2026-12-21 the nightly check
// could not connect to about 30 sites on the same hosts, bruno-simon.com among
// them, and all but two of them opened from a home connection. So a timeout
// alone is "could not tell", never a failed check.
//
// The two sides meet in the database (second_looks), so there is no address
// to protect and no key to share:
//
//   the health check (./health.mjs, on GitHub) cannot connect -> asks (asked_at)
//   the Worker's hourly cron (worker/second-look.ts, on Cloudflare) tries the
//     site from there and writes what it saw (answer, looked_at)
//   the next check cannot connect either -> reads the answer: the site is
//     failing only when Cloudflare got nothing from it too, within ANSWER_MAX_AGE_MS
//
// No imports: the Worker loads this file.

const HOUR = 3600000;

/** An answer older than this says nothing about today: a day between two nightly checks, and some slack. */
export const ANSWER_MAX_AGE_MS = 30 * HOUR;
/** Questions one hourly tick answers, and how many at once (a Worker holds six open connections at most). */
export const LOOKS_PER_HOUR = 60;
const LOOKS_AT_ONCE = 5;
/** Cloudflare itself gives up on a host that never answers after about 19 s (a 522), so this is longer. */
export const LOOK_TIMEOUT_MS = 25000;
/** Rows nobody asked about for this long go. */
const KEEP_MS = 60 * 24 * HOUR;

export const REACHED = "reached";
export const UNREACHABLE = "unreachable";

/** Cloudflare's own answers for a host it could not connect to: refused, timed out, unreachable, no address. Anything else came from the site. */
const NO_CONNECTION = new Set([521, 522, 523, 530]);

/** Which of `urls` Cloudflare could not reach either (a fresh answer), and which it did reach: { unreachable, reached }, two Sets. */
export async function secondLooks(db, urls, now = new Date()) {
  const unreachable = new Set();
  const reached = new Set();
  const since = new Date(now.getTime() - ANSWER_MAX_AGE_MS).toISOString();
  for (let i = 0; i < urls.length; i += 400) {
    const part = urls.slice(i, i + 400);
    const { rows } = await db.execute({ sql: `SELECT url, answer FROM second_looks WHERE looked_at >= ? AND url IN (${part.map(() => "?").join(",")})`, args: [since, ...part] });
    for (const r of rows) (r.answer === UNREACHABLE ? unreachable : reached).add(String(r.url));
  }
  return { unreachable, reached };
}

/** Asks Cloudflare to try each of `urls` in its next hourly tick; the last answer stays until then. */
export async function askSecondLook(db, urls, now = new Date()) {
  if (!urls.length) return;
  const at = now.toISOString();
  await db.batch(
    [
      ...urls.map((url) => ({ sql: "INSERT INTO second_looks (url, asked_at) VALUES (?, ?) ON CONFLICT(url) DO UPDATE SET asked_at = excluded.asked_at", args: [url, at] })),
      { sql: "DELETE FROM second_looks WHERE asked_at < ?", args: [new Date(now.getTime() - KEEP_MS).toISOString()] },
    ],
    "write"
  );
}

/** One try from here: any answer from the site, an error page included, is reached; nothing at all is unreachable. */
export async function look(url, { fetchImpl = globalThis.fetch, timeoutMs = LOOK_TIMEOUT_MS } = {}) {
  try {
    const res = await fetchImpl(url, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { accept: "text/html" } });
    await res.body?.cancel().catch(() => {});
    return NO_CONNECTION.has(res.status) ? UNREACHABLE : REACHED;
  } catch {
    return UNREACHABLE;
  }
}

/**
 * Answers the open questions, oldest first. When not one of several sites
 * could be reached, a known good address is tried too: if that fails as well
 * the fault is on this side, so nothing is written and the next hour tries again.
 */
export async function answerSecondLooks(db, { now = new Date(), fetchImpl = globalThis.fetch, control = "https://example.com/", timeoutMs = LOOK_TIMEOUT_MS } = {}) {
  const { rows } = await db.execute({ sql: "SELECT url FROM second_looks WHERE looked_at IS NULL OR looked_at < asked_at ORDER BY asked_at LIMIT ?", args: [LOOKS_PER_HOUR] });
  const urls = rows.map((r) => String(r.url));
  if (!urls.length) return { asked: 0, reached: 0, unreachable: 0 };
  const answers = new Map();
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(LOOKS_AT_ONCE, urls.length) }, async () => {
      while (next < urls.length) {
        const url = urls[next++];
        answers.set(url, await look(url, { fetchImpl, timeoutMs }));
      }
    })
  );
  const reached = [...answers.values()].filter((a) => a === REACHED).length;
  if (!reached && (await look(control, { fetchImpl, timeoutMs })) !== REACHED) return { asked: urls.length, reached: 0, unreachable: 0, offline: true };
  const at = now.toISOString();
  await db.batch(
    [...answers].map(([url, answer]) => ({ sql: "UPDATE second_looks SET answer = ?, looked_at = ? WHERE url = ?", args: [answer, at, url] })),
    "write"
  );
  return { asked: urls.length, reached, unreachable: urls.length - reached };
}
