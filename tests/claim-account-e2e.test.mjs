// Claiming and the signed-in pages in a real browser, against the production
// build (scripts/test-e2e.sh): /claim on a phone for a GitHub account and for
// an email account, "Your sites" on /profile, deleting an account and signing
// out everywhere. No request leaves the machine.
// CLAIM_ACCOUNT_SHOTS_DIR saves a screenshot of each page it looks at.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@libsql/client";
import { encode } from "@auth/core/jwt";
import { chromium } from "playwright";
import { listedSites } from "./helpers/sites.mjs";
import { sessionCookie } from "./helpers/session.mjs";
import { SESSION_VERSION } from "../lib/session-version.mjs";
import { getClaim, openClaim, setClaimStatus } from "../lib/games/claims.mjs";
import { REVOCATION_TTL_MS } from "../lib/session-revocation.mjs";

const BASE = process.env.E2E_BASE_URL;
const DB_URL = process.env.E2E_DB_URL;
const skip = !BASE || !DB_URL;
const SHOTS = process.env.CLAIM_ACCOUNT_SHOTS_DIR;
const db = skip ? null : createClient({ url: DB_URL, timeout: 10000 });
const [CLAIM, YOURS, REVIEW, UNPROVEN] = listedSites("claim-account-e2e").map((p) => p.url);
const hostOf = (url) => new URL(url).hostname.replace(/^www\./, "");
const claimPath = (url) => `/claim?url=${encodeURIComponent(url)}`;

const PHONES = [320, 360, 390];
const WIDE = [1280, 1440];

let browser;
before(async () => {
  if (skip) return;
  // Some tests write their rows first: a page that reads the database creates the tables.
  await fetch(`${BASE}/api/rank`);
  browser = await chromium.launch({ args: ["--mute-audio"] });
});
after(() => browser?.close());

/** An email account's session (lib/signin), which claims don't take. */
async function emailCookie() {
  const token = { raterId: "em:Qrstuvwxyzabcdef", login: "someone.with.a.very.long.address.indeed@an-example-mail-provider.com", provider: "email", sub: "em:Qrstuvwxyzabcdef", sv: SESSION_VERSION };
  return `authjs.session-token=${await encode({ token, secret: process.env.AUTH_SECRET, salt: "authjs.session-token", maxAge: 3600 })}`;
}

/** A browser window signed in with `cookie`, and a page in it. */
async function windowOf(width, cookie) {
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, isMobile: phone, reducedMotion: "reduce" });
  await context.route((u) => u.origin !== new URL(BASE).origin, (route) => route.abort());
  const [name, value] = cookie.split(/=(.*)/s);
  await context.addCookies([{ name, value, url: BASE }]);
  return { context, page: await context.newPage() };
}

/** The page is exactly as wide as the screen. On a phone a page that is too wide grows the window itself, so both are read. */
async function fits(page, width, name) {
  const [scroll, inner] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  assert.deepEqual([scroll, inner], [width, width], `no sideways scroll (${name} at ${width})`);
  if (SHOTS && (width === 390 || width === 1280)) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: true, animations: "disabled" });
  }
}

test("/claim on a phone, signed in with GitHub: the code and its addresses stay on the screen", { skip }, async () => {
  for (const width of [...PHONES, ...WIDE]) {
    const { context, page } = await windowOf(width, await sessionCookie({ id: 8811, login: "claim-on-a-phone" }));
    await page.goto(`${BASE}${claimPath(CLAIM)}`, { waitUntil: "load" });
    await page.locator("pre").nth(1).waitFor({ timeout: 20000 });
    await fits(page, width, "claim-github");
    // The whole tag is on screen: inside its box, and the box inside the window.
    for (const box of await page.locator("main pre, pre").all()) {
      const b = await box.boundingBox();
      assert.ok(b.x >= 0 && b.x + b.width <= width, `the code box is inside the window at ${width}`);
    }
    await context.close();
  }
});

test("/claim signed in by email: says claiming needs GitHub, asks nothing, and the button comes back to the same page", { skip }, async () => {
  for (const width of [...PHONES, ...WIDE]) {
    const { context, page } = await windowOf(width, await emailCookie());
    const asked = [];
    page.on("request", (r) => new URL(r.url()).pathname === "/api/owner/verify" && asked.push(r.method()));
    await page.goto(`${BASE}${claimPath(CLAIM)}`, { waitUntil: "load" });
    await page.getByRole("note").filter({ hasText: "claiming a site needs a GitHub account" }).waitFor({ timeout: 20000 });
    await fits(page, width, "claim-email");
    assert.equal(await page.getByText("That didn't work").count(), 0);
    assert.deepEqual(asked, [], "nothing is asked of the claim API for an email account");
    if (width === 390) {
      const sent = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/auth/signin/github");
      await page.getByRole("button", { name: "Continue with GitHub" }).click();
      assert.equal(new URLSearchParams((await sent).postData()).get("callbackUrl"), `${BASE}${claimPath(CLAIM)}`);
    }
    await context.close();
  }
});

test("the claim panel on a profile says the same to an email account", { skip }, async () => {
  const { context, page } = await windowOf(390, await emailCookie());
  await page.goto(`${BASE}/p/${encodeURIComponent(CLAIM)}`, { waitUntil: "load" });
  await page.locator('#pn-claim[data-claim="email"]').waitFor({ timeout: 20000 });
  assert.match(await page.locator("#pn-claim [role=note]").textContent(), /claiming a site needs a GitHub account\. If your GitHub account has this email address verified/);
  await fits(page, 390, "panel-email");
  await context.close();
});

test("/profile lists the sites this account claimed, each with where it stands, and nobody else's", { skip }, async () => {
  const owner = "gh:8821";
  const now = new Date();
  for (const [url, status] of [[YOURS, "verified"], [REVIEW, "review"], [UNPROVEN, "pending"]]) {
    const claim = await openClaim(db, { url, owner, login: "has-sites", token: `tok_sites_${status}_aaaaaaaa`, now });
    if (status !== "pending") await setClaimStatus(db, { claim, status, method: "file", actor: owner, now });
  }
  const cookie = await sessionCookie({ id: 8821, login: "has-sites" });
  for (const width of [...PHONES, ...WIDE]) {
    const { context, page } = await windowOf(width, cookie);
    await page.goto(`${BASE}/profile`, { waitUntil: "load" });
    const section = page.locator("section[aria-labelledby=your-sites]");
    const row = (url) => section.locator("li", { has: page.getByRole("link", { name: hostOf(url), exact: true }) });
    for (const [url, words] of [[YOURS, "Yours"], [REVIEW, "A person is checking it"], [UNPROVEN, "Not proven yet · Finish the claim"]]) {
      assert.equal((await row(url).locator("span").last().textContent()).trim(), words, url);
      assert.equal(await row(url).getByRole("link", { name: hostOf(url) }).getAttribute("href"), `/p/${encodeURIComponent(url)}`);
    }
    assert.equal(await section.locator("li").count(), 3);
    assert.equal(await section.getByRole("link", { name: "Finish the claim" }).getAttribute("href"), claimPath(UNPROVEN));
    await fits(page, width, "profile-sites");
    await context.close();
  }
  // The owner's tools on the narrowest phone: the words keep a readable column, the buttons drop below them.
  for (const width of PHONES) {
    const { context, page } = await windowOf(width, cookie);
    await page.goto(`${BASE}${claimPath(YOURS)}`, { waitUntil: "load" });
    await page.getByRole("button", { name: "Check again" }).waitFor({ timeout: 20000 });
    assert.equal(await page.getByRole("link", { name: "See its page" }).getAttribute("href"), `/p/${encodeURIComponent(YOURS)}`);
    for (const words of await page.locator("section[aria-labelledby=claim-t] li > span").all()) {
      assert.ok((await words.boundingBox()).width >= 110, `the words are not squeezed at ${width}`);
    }
    await fits(page, width, "claim-manage");
    await context.close();
  }
  // Private: never kept by a cache for someone else.
  const res = await fetch(`${BASE}/profile`, { headers: { cookie } });
  assert.match(res.headers.get("cache-control") ?? "", /private.*no-store/);
  const other = await (await fetch(`${BASE}/profile`, { headers: { cookie: await sessionCookie({ id: 8822, login: "no-sites" }) } })).text();
  assert.ok(!other.includes(hostOf(YOURS)), "another account sees none of them");
});

test("/claim, the owner's tools: Check again runs the checks and says how it went; no re-grade is offered", { skip }, async () => {
  const { context, page } = await windowOf(390, await sessionCookie({ id: 8821, login: "has-sites" }));
  // The site itself is never asked for: each press gets the next of the answers /api/recheck gives.
  const answers = [
    { status: 200, json: { ok: true, message: "Re-checked. Speed numbers and screenshots update within a day." } },
    { status: 429, json: { error: "too_soon", message: "You can re-check once an hour." } },
  ];
  const asked = [];
  await context.route("**/api/recheck", async (route) => {
    asked.push(route.request().postDataJSON());
    await route.fulfill(answers[asked.length - 1]);
  });
  await page.goto(`${BASE}${claimPath(YOURS)}`, { waitUntil: "load" });
  const again = page.getByRole("button", { name: "Check again" });
  for (const { json } of answers) {
    await again.click({ timeout: 20000 });
    await page.getByText(json.message).waitFor();
    await again.waitFor();
  }
  assert.deepEqual(asked, [{ url: YOURS }, { url: YOURS }]);
  assert.equal(await page.getByText(answers[0].json.message).count(), 0, "the first answer is gone");
  assert.doesNotMatch(await page.locator("section[aria-labelledby=claim-t]").innerText(), /re-grade/i);
  await context.close();
});

test("/profile with no sites: one line that points to /add and /claim", { skip }, async () => {
  for (const [who, cookie] of [["github", await sessionCookie({ id: 8823, login: "nothing-yet" })], ["email", await emailCookie()]]) {
    for (const width of [...PHONES, ...WIDE]) {
      const { context, page } = await windowOf(width, cookie);
      await page.goto(`${BASE}/profile`, { waitUntil: "load" });
      const section = page.locator("section[aria-labelledby=your-sites]");
      assert.equal(await section.locator("p").textContent(), "No claimed sites yet. Add your portfolio or claim yours.");
      assert.deepEqual(await section.getByRole("link").evaluateAll((all) => all.map((a) => a.getAttribute("href"))), ["/add", "/claim"]);
      await fits(page, width, `profile-empty-${who}`);
      await context.close();
    }
  }
});

test("/profile says when a claimed site is being removed, is removed, or is no longer on the list", { skip }, async (t) => {
  // The test files share one database: a removal left waiting here would be carried out by another file.
  t.after(() => db.execute({ sql: "DELETE FROM portfolio_owner WHERE url IN (?, ?)", args: [REVIEW, UNPROVEN] }));
  const owner = "gh:8825";
  const now = new Date();
  const gone = "https://claim-account-e2e-not-listed.dev";
  for (const url of [REVIEW, UNPROVEN, gone]) await openClaim(db, { url, owner, login: "removals", token: "tok_removals_aaaaaaaaaaaa", now });
  await setClaimStatus(db, { claim: await getClaim(db, { url: REVIEW, owner }), status: "verified", method: "file", actor: owner, now });
  await db.execute({ sql: "INSERT INTO portfolio_owner (url, hide_grade, remove_after, removed_by, updated_at) VALUES (?, 0, ?, ?, ?)", args: [REVIEW, new Date(Date.now() + 86_400_000).toISOString(), owner, now.toISOString()] });
  await db.execute({ sql: "INSERT INTO portfolio_owner (url, hide_grade, removed_at, updated_at) VALUES (?, 0, ?, ?)", args: [UNPROVEN, now.toISOString(), now.toISOString()] });
  const { context, page } = await windowOf(390, await sessionCookie({ id: 8825, login: "removals" }));
  await page.goto(`${BASE}/profile`, { waitUntil: "load" });
  const row = (url) => page.locator("section[aria-labelledby=your-sites] li").filter({ hasText: hostOf(url) });
  for (const [url, words, links] of [[REVIEW, "Yours, set to be removed", 1], [UNPROVEN, "Removed", 0], [gone, "Not on the list", 0]]) {
    assert.equal((await row(url).locator("span").last().textContent()).trim(), words, url);
    assert.equal(await row(url).getByRole("link").count(), links, `links for ${url}`);
  }
  await fits(page, 390, "profile-removals");
  await context.close();
});

test("deleting an account from Settings signs it out and takes the GitHub name off the claim record", { skip }, async () => {
  const id = 8831;
  const login = "leaving-for-good";
  const url = "https://claim-account-e2e-leaving.dev";
  await openClaim(db, { url, owner: `gh:${id}`, login, token: "tok_leaving_aaaaaaaaaaaa", now: new Date() });
  const { context, page } = await windowOf(390, await sessionCookie({ id, login }));
  await page.goto(`${BASE}/settings`, { waitUntil: "load" });
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByLabel(/to confirm/).fill(login);
  await page.getByRole("button", { name: "Delete my account" }).click();
  await page.waitForURL(`${BASE}/?account=deleted`, { timeout: 20000 });
  assert.equal((await context.cookies()).some((c) => c.name === "authjs.session-token"), false, "signed out");
  const rows = (await db.execute({ sql: "SELECT actor, action, detail FROM claim_log WHERE url = ?", args: [url] })).rows;
  assert.deepEqual(rows.map((r) => [r.actor, r.action, r.detail]), [["deleted-account", "claim_started", JSON.stringify({ login: "deleted-account" })]]);
  assert.equal(Number((await db.execute({ sql: "SELECT COUNT(*) AS n FROM claims WHERE url = ?", args: [url] })).rows[0].n), 0);
  await context.close();
});

test("when a step of deleting an account fails, Settings says what is true: nothing deleted, not sure, or deleted but still signed in", { skip }, async (t) => {
  // The database refuses one write of one account, as it does when it is out of reach.
  const refusing = async (name, before, when) => {
    await db.execute(`CREATE TRIGGER ${name} BEFORE ${before} WHEN ${when} BEGIN SELECT RAISE(ABORT, 'refused by the test'); END`);
    const allow = () => db.execute(`DROP TRIGGER IF EXISTS ${name}`);
    t.after(allow);
    return allow;
  };
  const claims = async (id) => Number((await db.execute({ sql: "SELECT COUNT(*) AS n FROM claims WHERE owner = ?", args: [`gh:${id}`] })).rows[0].n);
  /** An account with a claim, on Settings, about to press the button. */
  const about = async (id, login) => {
    await openClaim(db, { url: `https://claim-account-e2e-${login}.dev`, owner: `gh:${id}`, login, token: `tok_${id}_aaaaaaaaaaaaaaaa`, now: new Date() });
    const { context, page } = await windowOf(390, await sessionCookie({ id, login }));
    await page.goto(`${BASE}/settings`, { waitUntil: "load" });
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByLabel(/to confirm/).fill(login);
    return {
      context,
      page,
      press: (name = "Delete my account") => page.getByRole("button", { name, exact: true }).click(),
      says: async (words) => {
        await page.getByRole("alert").filter({ hasText: words }).waitFor({ timeout: 20000 });
        await fits(page, 390, `delete-${login}`);
      },
      leaves: async () => {
        await page.waitForURL(`${BASE}/?account=deleted`, { timeout: 20000 });
        assert.equal((await context.cookies()).some((c) => c.name === "authjs.session-token"), false, `${login}: signed out`);
        await context.close();
      },
    };
  };
  const NOTHING = "That didn't work. Nothing was deleted; try again.";
  const UNSURE = "Something went wrong, and it's not clear whether your account was deleted. Try again; doing it twice does no harm.";
  const STILL_IN = "Your account was deleted, but signing you out didn't work. Try again.";
  const ENDED = "You've been signed out, so this couldn't run. Sign in again to see whether your data is still there.";

  // Turned away before anything ran.
  const kept = await about(8832, "del-kept");
  await kept.page.route("**/api/account", (route) => route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: "bad_origin" }) }));
  await kept.press();
  await kept.says(NOTHING);
  assert.equal(await claims(8832), 1);
  await kept.page.unroute("**/api/account");
  await kept.press();
  await kept.leaves();
  assert.equal(await claims(8832), 0);

  // The deletion itself failed: the route cannot promise which way it went.
  const allowDelete = await refusing("e2e_refuse_delete", "DELETE ON claims", "OLD.owner = 'gh:8833'");
  const unsure = await about(8833, "del-unsure");
  await unsure.press();
  await unsure.says(UNSURE);
  await allowDelete();
  await unsure.press();
  await unsure.leaves();
  assert.equal(await claims(8833), 0);

  // Deleted, and then the sessions could not be ended.
  const allowSignOut = await refusing("e2e_refuse_revoke", "INSERT ON session_revocations", "NEW.rater_id = 'gh:8834'");
  const stillIn = await about(8834, "del-still-in");
  await stillIn.press();
  await stillIn.says(STILL_IN);
  assert.equal(await claims(8834), 0, "it was deleted");
  assert.equal(await stillIn.page.getByText("Nothing was deleted").count(), 0);
  await stillIn.press("Sign out now");
  await stillIn.says(STILL_IN);
  await allowSignOut();
  await stillIn.press("Sign out now");
  await stillIn.leaves();

  // Deleted and every session ended, but this browser could not reach the sign-out.
  const offline = await about(8835, "del-offline");
  await offline.page.route("**/api/auth/signout", (route) => route.abort());
  await offline.press();
  await offline.says(STILL_IN);
  assert.equal(await claims(8835), 0);
  await offline.page.unroute("**/api/auth/signout");
  await offline.press("Sign out now");
  await offline.leaves();

  // Deleted, but the answer never arrived: a second press finds the session ended.
  const lost = await about(8836, "del-lost");
  await lost.page.route("**/api/account", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await lost.press();
  await lost.says(UNSURE);
  assert.equal(await claims(8836), 0);
  await lost.page.unroute("**/api/account");
  await lost.press();
  await lost.says(ENDED);
  await lost.context.close();
});

test("Sign out everywhere ends this browser's session and the other one's", { skip }, async () => {
  const account = { id: 8841, login: "two-devices" };
  const here = await windowOf(1280, await sessionCookie(account));
  const there = await windowOf(390, await sessionCookie(account));
  const signedInAs = async (w) => {
    await w.page.goto(`${BASE}/profile`, { waitUntil: "load" });
    return w.page.getByText("Signed in as").count();
  };
  assert.equal(await signedInAs(there), 1);
  await here.page.goto(`${BASE}/settings`, { waitUntil: "load" });
  await here.page.getByRole("button", { name: "Sign out everywhere" }).click();
  await here.page.waitForURL(`${BASE}/`, { timeout: 20000 });
  assert.equal(await signedInAs(here), 0, "this one");
  // Another device follows within a minute (lib/session-revocation.mjs REVOCATION_TTL_MS).
  const limit = Date.now() + REVOCATION_TTL_MS + 10_000;
  while ((await signedInAs(there)) !== 0) {
    assert.ok(Date.now() < limit, "the other device is still signed in after a minute");
    await new Promise((r) => setTimeout(r, 5000));
  }
  await here.context.close();
  await there.context.close();
});
