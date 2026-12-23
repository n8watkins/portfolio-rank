// The presence profile's invite list (lib/presence/profile/invites.mjs): who
// is let in, and in a real server that everyone else is not; and who is shown
// the way to the profile (lib/presence/profile/door.ts).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { spawn } from "node:child_process";
import { encode } from "@auth/core/jwt";
import { createClient } from "@libsql/client";
import { chromium } from "playwright";
import { ADMIN_ID, sessionCookie } from "./helpers/session.mjs";
import { SESSION_VERSION } from "../lib/session-version.mjs";
import { PRESENCE_PROFILE_TABLES } from "../lib/presence/profile/schema.mjs";
import { addInvite, hasInvite, isInvited, listInvites, presenceOpen, removeInvite } from "../lib/presence/profile/invites.mjs";

async function freshDb() {
  const db = createClient({ url: ":memory:" });
  for (const sql of PRESENCE_PROFILE_TABLES) await db.execute(sql);
  return db;
}

test("by invitation unless PRESENCE_OPEN says exactly true", () => {
  for (const v of [undefined, "", "1", "yes", "false", "true "]) assert.equal(presenceOpen({ PRESENCE_OPEN: v }), false, String(v));
  assert.equal(presenceOpen({ PRESENCE_OPEN: "true" }), true);
});

test("an invite belongs to the first account that uses it, whatever happens to the login later", async () => {
  const db = await freshDb();
  assert.equal(await isInvited(db, { raterId: "gh:1", login: "Ada" }), false);
  assert.equal(await addInvite(db, " @Ada "), "ada");
  assert.equal(await addInvite(db, "ada"), "ada", "inviting twice changes nothing");
  assert.equal(await hasInvite(db, { raterId: "gh:2", login: "ADA" }), true, "looking uses nothing up");
  assert.equal(await isInvited(db, { raterId: "gh:1", login: "Ada" }), true);
  assert.deepEqual([await hasInvite(db, { raterId: "gh:1", login: "ada-new" }), await hasInvite(db, { raterId: "gh:2", login: "ada" })], [true, false]);
  assert.equal(await isInvited(db, { raterId: "gh:1", login: "ada-new" }), true, "a renamed account keeps its invite");
  assert.equal(await isInvited(db, { raterId: "gh:2", login: "ada" }), false, "whoever takes the old login gets nothing");
  assert.equal((await listInvites(db)).length, 1);
  assert.equal(await removeInvite(db, "ADA"), true);
  assert.equal(await isInvited(db, { raterId: "gh:1", login: "ada-new" }), false);
  for (const bad of ["", "a b", "-x", "https://github.com/ada", "a".repeat(40), null]) assert.equal(await addInvite(db, bad), null, String(bad));
});

// Two servers on the production build: one by invitation, one open to all.
const skip = !process.env.E2E_BASE_URL || !process.env.E2E_DB_URL;
const servers = [];
const freePort = () =>
  new Promise((ok, no) => {
    const s = net.createServer();
    s.once("error", no);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
async function serve(env) {
  const port = await freePort();
  const base = `http://localhost:${port}`;
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], {
    env: { ...process.env, PRESENCE_PROFILE_ENABLED: "true", ...env, PORT: String(port), E2E_BASE_URL: base, SITE_URL: base },
    stdio: "ignore",
    detached: true,
  });
  servers.push(server);
  for (let i = 0; i < 90; i++) {
    if (await fetch(`${base}/`).then(() => true, () => false)) return base;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("the server did not start");
}
let CLOSED;
let OPEN;
before(async () => {
  if (skip) return;
  CLOSED = await serve({ PRESENCE_OPEN: "" });
  OPEN = await serve({ PRESENCE_OPEN: "true" });
});
after(() => {
  for (const s of servers) {
    try {
      process.kill(-s.pid);
    } catch {}
  }
});
const call = (base, method, p, cookie, body) =>
  fetch(`${base}${p}`, { method, headers: { cookie, origin: base, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });

test("a real server: only the invited get in, and the owner adds and removes them", { skip }, async () => {
  const guest = await sessionCookie({ id: 88501, login: "invite-guest" });
  const admin = await sessionCookie({ id: ADMIN_ID, login: "invite-admin" });
  for (const [method, p] of [["GET", "/api/presence/profile"], ["GET", "/api/presence/audit"], ["POST", "/api/presence/audit"], ["POST", "/api/presence/files"]]) {
    const res = await call(CLOSED, method, p, guest);
    assert.equal(res.status, 403, `${method} ${p}`);
    assert.equal((await res.json()).error, "not_invited");
  }
  assert.match(await (await call(CLOSED, "GET", "/me", guest)).text(), /presence-not-invited/);
  assert.equal((await call(CLOSED, "GET", "/api/presence/profile", admin)).status, 200, "the admin needs no invite");
  // Only the admin edits the list.
  const invite = { action: "add", login: "Invite-Guest" };
  assert.equal((await call(CLOSED, "POST", "/api/admin/presence-invites", guest, invite)).status, 403);
  assert.equal((await call(CLOSED, "GET", "/admin/presence", guest)).status, 404);
  assert.equal((await call(CLOSED, "POST", "/api/admin/presence-invites", admin, { action: "add", login: "not a login" })).status, 400);
  const added = await call(CLOSED, "POST", "/api/admin/presence-invites", admin, invite);
  assert.equal(added.status, 200);
  assert.equal((await added.json()).invites[0].login, "invite-guest");
  assert.equal((await call(CLOSED, "GET", "/api/presence/profile", guest)).status, 200);
  assert.match(await (await call(CLOSED, "GET", "/admin/presence", admin)).text(), /invite-guest/);
  assert.equal((await call(CLOSED, "POST", "/api/admin/presence-invites", admin, { action: "remove", login: "invite-guest" })).status, 200);
  assert.equal((await call(CLOSED, "GET", "/api/presence/profile", guest)).status, 403);
});

test("open to all: a new GitHub account keeps its profile but cannot start an audit", { skip }, async () => {
  const young = await sessionCookie({ id: 88502, login: "invite-young", ageDays: 3 });
  assert.equal((await call(OPEN, "GET", "/api/presence/profile", young)).status, 200);
  const res = await call(OPEN, "POST", "/api/presence/audit", young);
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "account_too_new");
});

// Who is shown the way to the profile, and what it says at the door: the
// account menu's link, the footer's one mention, /me's words and its title.
// The test run's own server has the switch off, which is how production runs.
const OFF = process.env.E2E_BASE_URL;
const MENU = ["Add your portfolio", "Profile, likes and lists", "My votes", "All settings", "Sign out"];
const html = async (base, p, cookie = "") => (await call(base, "GET", p, cookie)).text();
const emailSession = async () =>
  `authjs.session-token=${await encode({
    token: { raterId: "em:Abcdefghijklmnop", login: "owner@example.com", provider: "email", sub: "em:Abcdefghijklmnop", sv: SESSION_VERSION },
    secret: process.env.AUTH_SECRET,
    salt: "authjs.session-token",
    maxAge: 3600,
  })}`;
/** The account menu's items as this visitor sees them, and what the page asked the access route. */
async function menuOf(base, cookie) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const [name, ...value] = cookie.split("=");
    await context.addCookies([{ name, value: value.join("="), url: base }]);
    const page = await context.newPage();
    const asked = [];
    page.on("request", (r) => r.url().includes("/api/presence/") && asked.push(new URL(r.url()).pathname));
    // /votes is rendered per request, so it shows the switch this server was started with, not the build's.
    await page.goto(`${base}/votes`, { waitUntil: "networkidle" });
    await page.locator("header button[aria-haspopup=menu]").click();
    const items = page.getByRole("menu", { name: "Account" }).getByRole("menuitem");
    await items.first().waitFor();
    const texts = (await items.allTextContents()).map((t) => t.trim());
    const link = page.getByRole("menuitem", { name: /Presence profile/ });
    return { texts, href: (await link.count()) ? await link.getAttribute("href") : null, asked };
  } finally {
    await browser.close();
  }
}

test("switch off: nothing links to the profile, nothing is asked, and /me keeps its title", { skip }, async () => {
  const cookie = await sessionCookie({ id: 88510, login: "door-off" });
  for (const p of ["/", "/votes", "/me"]) assert.doesNotMatch(await html(OFF, p, cookie), /Presence profile|By invitation|by invitation/, p);
  assert.match(await html(OFF, "/me"), /<title>Your portfolio - PortfolioRank<\/title>/);
  assert.equal((await call(OFF, "GET", "/api/presence/access", cookie)).status, 404);
  assert.deepEqual(await menuOf(OFF, cookie), { texts: MENU, href: null, asked: [] });
});

test("on, signed out: the footer and /me say who it is for, and that it is by invitation until it is open", { skip }, async () => {
  const closed = await html(CLOSED, "/me");
  assert.match(closed, /<a href="\/me"[^>]*>Presence profile<\/a><p[^>]*>For developers, by invitation for now<\/p>/);
  assert.match(closed, /data-testid="presence-who-for"/);
  assert.match(closed, /data-testid="presence-by-invitation"/);
  const open = await html(OPEN, "/me");
  assert.match(open, /<a href="\/me"[^>]*>Presence profile<\/a><p[^>]*>For developers for now<\/p>/);
  assert.match(open, /data-testid="presence-who-for"/);
  assert.doesNotMatch(open, /by invitation/);
  for (const page of [closed, open]) {
    assert.match(page, /<title>Presence profile - PortfolioRank<\/title>/);
    assert.match(page, /<meta name="description" content="One page for your site, GitHub, photo, LinkedIn and resume/);
    assert.match(page, /<meta name="robots" content="noindex"/);
    assert.match(page, /<meta property="og:image" content="[^"]+"/, "a shared link still has the site's picture");
    assert.match(page, /href="\/privacy"/);
  }
  assert.deepEqual(await (await call(CLOSED, "GET", "/api/presence/access", "")).json(), { access: false });
});

test("on, by invitation: only an invited account's menu links to the profile, and looking does not use the invite", { skip }, async () => {
  const db = createClient({ url: process.env.E2E_DB_URL, timeout: 10000 });
  const guest = await sessionCookie({ id: 88511, login: "door-guest" });
  const without = await menuOf(CLOSED, guest);
  assert.deepEqual(without, { texts: MENU, href: null, asked: ["/api/presence/access"] });
  await addInvite(db, "door-invited");
  const invited = await sessionCookie({ id: 88512, login: "Door-Invited" });
  const withLink = await menuOf(CLOSED, invited);
  assert.equal(withLink.href, "/me");
  assert.match(withLink.texts[1], /^Presence profile\s+For developers for now$/);
  const row = (await db.execute("SELECT rater_id, used_at FROM presence_invites WHERE login = 'door-invited'")).rows[0];
  assert.deepEqual([row.rater_id, row.used_at], [null, null]);
  const res = await call(CLOSED, "GET", "/api/presence/access", invited);
  assert.match(res.headers.get("cache-control"), /private.*max-age=600/);
  // The link keeps its word.
  assert.doesNotMatch(await html(CLOSED, "/me", invited), /presence-not-invited/);
  await removeInvite(db, "door-invited");
  assert.deepEqual(await (await call(CLOSED, "GET", "/api/presence/access", invited)).json(), { access: false });
});

test("on: the admin always has the link, an email account never, and open to all needs no request", { skip }, async () => {
  const admin = await menuOf(CLOSED, await sessionCookie({ id: ADMIN_ID, login: "door-admin" }));
  assert.deepEqual([admin.href, admin.asked], ["/me", []]);
  const anyone = await menuOf(OPEN, await sessionCookie({ id: 88513, login: "door-anyone" }));
  assert.deepEqual([anyone.href, anyone.asked], ["/me", []]);
  const email = await emailSession();
  for (const base of [CLOSED, OPEN]) assert.deepEqual(await menuOf(base, email), { texts: MENU, href: null, asked: [] });
  assert.match(await html(CLOSED, "/me", email), /by invitation\.[\s\S]*signed in with email[\s\S]*If you were invited/);
});

test("on: signing in from /me offers GitHub only, and the header's sign-in still offers email", { skip }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const dialog = page.getByRole("dialog");
    for (const [button, emails] of [[page.getByRole("main").getByRole("button", { name: "Sign in with GitHub" }), 0], [page.getByRole("banner").getByRole("button", { name: "Sign in" }), 1]]) {
      await page.goto(`${CLOSED}/me`, { waitUntil: "networkidle" });
      await button.click();
      await dialog.getByRole("button", { name: "Continue with GitHub" }).waitFor();
      assert.equal(await dialog.getByRole("button", { name: "Email me a sign-in link" }).count(), emails);
    }
  } finally {
    await browser.close();
  }
});

test("a public profile's title and description are its owner's; a private one's say nothing, and neither is indexed", { skip }, async () => {
  const cookie = await sessionCookie({ id: 88514, login: "door-public" });
  const patch = (body) => call(OPEN, "PATCH", "/api/presence/profile", cookie, body);
  assert.equal((await patch({ displayName: "Dora Public", headline: "I build quiet tools." })).status, 200);
  const hidden = await html(OPEN, "/u/door-public");
  assert.doesNotMatch(hidden, /Dora Public|quiet tools/);
  assert.match(hidden, /<meta name="robots" content="noindex/);
  assert.equal((await patch({ visibility: "public" })).status, 200);
  const shown = await html(OPEN, "/u/door-public");
  assert.match(shown, /<title>Dora Public - PortfolioRank<\/title>/);
  assert.match(shown, /<meta name="description" content="I build quiet tools\."/);
  assert.match(shown, /<meta property="og:title" content="Dora Public - PortfolioRank"/);
  assert.match(shown, /<meta property="og:image" content="[^"]+"/);
  assert.match(shown, /<meta name="robots" content="noindex, nofollow"/);
  assert.equal((await patch({ headline: "" })).status, 200);
  assert.match(await html(OPEN, "/u/door-public"), /<meta name="description" content="Dora Public(&#x27;|')s presence profile/);
});
