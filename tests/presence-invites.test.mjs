// The presence profile's invite list (lib/presence/profile/invites.mjs): who
// is let in, and in a real server that everyone else is not.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { spawn } from "node:child_process";
import { createClient } from "@libsql/client";
import { ADMIN_ID, sessionCookie } from "./helpers/session.mjs";
import { PRESENCE_PROFILE_TABLES } from "../lib/presence/profile/schema.mjs";
import { addInvite, isInvited, listInvites, presenceOpen, removeInvite } from "../lib/presence/profile/invites.mjs";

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
  assert.equal(await isInvited(db, { raterId: "gh:1", login: "Ada" }), true);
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
