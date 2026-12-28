// The presence profile, end to end against the production build
// (scripts/test-e2e.sh). Two servers on the same build:
//   the test run's own, with PRESENCE_PROFILE_ENABLED unset, which is how
//     production runs (wrangler.jsonc "false"): /me is the page it has been
//     and nothing of the presence profile answers
//   a second one started here with PRESENCE_PROFILE_ENABLED=true: the API's
//     rules (who may read and change what), and a headless browser that walks
//     the page on a phone and a wide screen
// Uploaded files go to a throwaway folder (PRESENCE_TEST_FILES_DIR, honoured
// only in test runs), so the tests can read exactly what was stored. GitHub
// avatars are answered by the browser's own stand-in: no request leaves the
// machine. PRESENCE_SHOTS_DIR saves a screenshot of each state.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createClient } from "@libsql/client";
import { encode } from "@auth/core/jwt";
import { chromium } from "playwright";
import { listedSites } from "./helpers/sites.mjs";
import { ADMIN_ID, sessionCookie, sessionToken } from "./helpers/session.mjs";
import { makePdf } from "./helpers/make-pdf.mjs";
import { LINKEDIN_EXPORT, LINKEDIN_PRIVATE, SECRET_PLACE, holds, makeJpeg, makePng, makeZip } from "./helpers/presence-files.mjs";
import { SESSION_VERSION } from "../lib/session-version.mjs";
import { openClaim, setClaimStatus } from "../lib/games/claims.mjs";

const OFF = process.env.E2E_BASE_URL;
const DB_URL = process.env.E2E_DB_URL;
const skip = !OFF || !DB_URL;
const SHOTS = process.env.PRESENCE_SHOTS_DIR;
const db = skip ? null : createClient({ url: DB_URL, timeout: 10000 });
const FILES_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "presence-files-"));

let ON;
let server;
const freePort = () =>
  new Promise((ok, no) => {
    const s = net.createServer();
    s.once("error", no);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

before(async () => {
  if (skip) return;
  const port = await freePort();
  ON = `http://localhost:${port}`;
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], {
    env: { ...process.env, PRESENCE_PROFILE_ENABLED: "true", PRESENCE_OPEN: "true", PRESENCE_TEST_FILES_DIR: FILES_DIR, PORT: String(port), E2E_BASE_URL: ON, SITE_URL: ON },
    stdio: "ignore",
    detached: true,
  });
  for (let i = 0; i < 90; i++) {
    if (await fetch(`${ON}/`).then(() => true, () => false)) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("the server with the presence profile on did not start");
});
after(() => {
  try {
    if (server) process.kill(-server.pid);
  } catch {}
  fs.rmSync(FILES_DIR, { recursive: true, force: true });
});

const text = async (base, p, cookie = "") => {
  const res = await fetch(`${base}${p}`, { headers: { cookie }, redirect: "manual" });
  return { status: res.status, html: await res.text(), headers: res.headers };
};
async function api(method, p, body, cookie = "", { base = ON, origin = base } = {}) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { cookie, ...(origin ? { origin } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = res.headers.get("content-type")?.includes("json") ? await res.text() : "";
  return { status: res.status, body: raw ? JSON.parse(raw) : null, headers: res.headers };
}
async function upload(slot, bytes, name, cookie = "", { base = ON, origin = base } = {}) {
  const form = new FormData();
  form.set("slot", slot);
  form.set("file", new Blob([bytes]), name);
  const res = await fetch(`${base}/api/presence/files`, { method: "POST", headers: { cookie, ...(origin ? { origin } : {}) }, body: form });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function download(p, cookie = "") {
  const res = await fetch(`${ON}${p}`, { headers: { cookie } });
  return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()), headers: res.headers };
}
/** An email account's session (lib/signin), which has no presence profile. */
async function emailCookie() {
  const token = { raterId: "em:Abcdefghijklmnop", login: "owner@example.com", provider: "email", sub: "em:Abcdefghijklmnop", sv: SESSION_VERSION };
  return `authjs.session-token=${await encode({ token, secret: process.env.AUTH_SECRET, salt: "authjs.session-token", maxAge: 3600 })}`;
}
/** Everything stored for presence profiles, as one Latin-1 string per file. */
const storedFiles = () => fs.readdirSync(FILES_DIR).map((name) => ({ name, bytes: fs.readFileSync(path.join(FILES_DIR, name)) }));
const fileRows = async (raterId) => (await db.execute({ sql: "SELECT * FROM presence_files WHERE rater_id = ?", args: [raterId] })).rows;

// ---------------------------------------------------------------------------
// Switch off: production today
// ---------------------------------------------------------------------------

test("switch off: /me is the page it has been, and nothing of the presence profile answers", { skip }, async () => {
  const cookie = await sessionCookie({ id: 8801, login: "off-user" });
  for (const who of ["", cookie]) {
    const me = await text(OFF, "/me", who);
    assert.equal(me.status, 200);
    assert.match(me.html, /<h1 class="sr-only">Your portfolio<\/h1>/);
    assert.match(me.html, /Vote in a face-off|Add your portfolio/);
    assert.doesNotMatch(me.html, /Presence profile|presence-theme|Not audited/);
  }
  assert.equal((await api("GET", "/api/presence/profile", undefined, cookie, { base: OFF })).status, 404);
  assert.equal((await api("PATCH", "/api/presence/profile", { headline: "x" }, cookie, { base: OFF })).status, 404);
  assert.equal((await upload("resume", makePdf(["cv"]), "cv.pdf", cookie, { base: OFF })).status, 404);
  assert.equal((await api("GET", "/api/presence/files/aaaaaaaaaaaaaaaaaaaaaa", undefined, cookie, { base: OFF })).status, 404);
  assert.equal((await api("DELETE", "/api/presence/files/aaaaaaaaaaaaaaaaaaaaaa", undefined, cookie, { base: OFF })).status, 404);
  assert.equal((await text(OFF, "/u/off-user", cookie)).status, 404);
  assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM presence_profiles WHERE rater_id = 'gh:8801'")).rows[0].n), 0, "no profile was made");
});

// ---------------------------------------------------------------------------
// Switch on: the API
// ---------------------------------------------------------------------------

test("switch on, signed out: /me offers the way in, and the API asks for a sign-in", { skip }, async () => {
  const me = await text(ON, "/me");
  assert.equal(me.status, 200);
  assert.match(me.html, /One page for everywhere you show up\./);
  assert.match(me.html, /Sign in with GitHub/);
  assert.match(me.html, /name="robots" content="noindex"/);
  assert.doesNotMatch(me.html, /Not audited/);
  assert.deepEqual((await api("GET", "/api/presence/profile")).body, { error: "signin_required" });
  assert.equal((await api("PATCH", "/api/presence/profile", { headline: "x" })).status, 401);
  assert.equal((await upload("resume", makePdf(["cv"]), "cv.pdf")).status, 401);
  assert.equal((await api("DELETE", "/api/presence/files/aaaaaaaaaaaaaaaaaaaaaa")).status, 401);
});

test("switch on, an email account: told a profile starts from GitHub, and the API refuses it", { skip }, async () => {
  const cookie = await emailCookie();
  const me = await text(ON, "/me", cookie);
  assert.match(me.html, /signed in with email/);
  assert.doesNotMatch(me.html, /Not audited/);
  assert.deepEqual([(await api("GET", "/api/presence/profile", undefined, cookie)).status, (await api("PATCH", "/api/presence/profile", { headline: "x" }, cookie)).status], [403, 403]);
  assert.equal((await upload("resume", makePdf(["cv"]), "cv.pdf", cookie)).status, 403);
});

test("switch on, signed in: a private profile is made, with the GitHub avatar and no invented score", { skip }, async () => {
  const cookie = await sessionCookie({ id: 8811, login: "Ada-Okafor" });
  const me = await text(ON, "/me", cookie);
  assert.equal(me.status, 200);
  assert.match(me.html, /<h1[^>]*>Ada-Okafor<\/h1>/);
  assert.match(me.html, /Not audited/);
  assert.match(me.html, /avatars\.githubusercontent\.com\/u\/8811\?/);
  assert.match(me.html, /href="\/profile"/, "links to the votes, likes and lists page");
  assert.match(me.html, /data-testid="linkedin-signin-placeholder"/, "the place Sign in with LinkedIn goes, marked not available");
  assert.doesNotMatch(me.html, /\/100|data-presence-score=/, "no number stands in for a score");
  assert.match(me.headers.get("cache-control") ?? "", /no-store|private/);

  const got = await api("GET", "/api/presence/profile", undefined, cookie);
  assert.equal(got.status, 200);
  const p = got.body.profile;
  assert.deepEqual(
    [p.login, p.handle, p.displayName, p.headline, p.visibility, p.photo.source, p.photo.upload, p.links, p.linkedin, p.resume, p.publicScore, p.publicSurfaces],
    ["Ada-Okafor", "ada-okafor", "Ada-Okafor", "", "private", "github", null, [], null, null, false, false]
  );
  assert.match(got.headers.get("cache-control"), /private, no-store/);
});

test("changes need the site's own origin, only known fields, and valid values", { skip }, async () => {
  const cookie = await sessionCookie({ id: 8812, login: "rules-user" });
  assert.deepEqual((await api("PATCH", "/api/presence/profile", { headline: "x" }, cookie, { origin: "https://evil.example" })).body, { error: "bad_origin" });
  assert.equal((await api("PATCH", "/api/presence/profile", { headline: "x" }, cookie, { origin: null })).status, 403);
  assert.equal((await upload("resume", makePdf(["cv"]), "cv.pdf", cookie, { origin: "https://evil.example" })).status, 403);
  assert.deepEqual((await api("PATCH", "/api/presence/profile", { handle: "root" }, cookie)).body, { error: "unknown_field" });
  assert.deepEqual((await api("PATCH", "/api/presence/profile", { links: ["ada.dev", "javascript:alert(1)"] }, cookie)).body, { error: "bad_link", index: 1 });
  assert.equal((await api("PATCH", "/api/presence/profile", { photoSource: "upload" }, cookie)).body.error, "no_photo");
  assert.equal((await api("PATCH", "/api/presence/profile", { visibility: "everyone" }, cookie)).status, 400);
});

test("links, the name and the one line are saved and shown", { skip }, async () => {
  const cookie = await sessionCookie({ id: 8813, login: "link-saver" });
  const saved = await api("PATCH", "/api/presence/profile", { displayName: "Lin Saver", headline: "I build <b>AI</b> products end to end.", links: ["lin.dev", "https://www.linkedin.com/in/lin-saver/", "x.com/lin", "https://github.com/link-saver"] }, cookie);
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.profile.links, [
    { kind: "site", url: "https://lin.dev" },
    { kind: "linkedin", url: "https://www.linkedin.com/in/lin-saver/" },
    { kind: "x", url: "https://x.com/lin" },
  ]);
  const me = await text(ON, "/me", cookie);
  assert.match(me.html, /<h1[^>]*>Lin Saver<\/h1>/);
  assert.match(me.html, /I build &lt;b&gt;AI&lt;\/b&gt; products end to end\./, "shown as text, never as markup");
  assert.match(me.html, /href="https:\/\/lin\.dev"[^>]*rel="noopener noreferrer nofollow"/);
  assert.match(me.html, />in\/lin-saver</);
  assert.match(me.html, />@lin</);
  // Saving one field leaves the others.
  const again = await api("PATCH", "/api/presence/profile", { linkedinGoal: "contract", targetRoles: ["Design engineer"] }, cookie);
  assert.deepEqual([again.body.profile.headline, again.body.profile.links.length, again.body.profile.linkedinGoal, again.body.profile.targetRoles], ["I build <b>AI</b> products end to end.", 3, "contract", ["Design engineer"]]);
});

test("photo: a wrong type or size is refused; an upload is stored without its metadata and becomes the photo in use; the choice can go back to GitHub", { skip }, async () => {
  const cookie = await sessionCookie({ id: 8814, login: "photo-user" });
  const refused = await upload("photo", makePdf(["not a photo"]), "photo.jpg", cookie);
  assert.deepEqual([refused.status, refused.body.error], [400, "bad_type"]);
  assert.equal((await upload("photo", new TextEncoder().encode("<svg onload=alert(1)></svg>"), "photo.png", cookie)).body.error, "bad_type");
  assert.equal((await upload("photo", makeJpeg(100, 100), "tiny.jpg", cookie)).body.error, "too_small");
  const big = new Uint8Array(5 * 1024 * 1024 + 10);
  big.set(makeJpeg());
  assert.deepEqual([(await upload("photo", big, "big.jpg", cookie)).status], [413]);
  assert.equal((await upload("avatar", makeJpeg(), "a.jpg", cookie)).status, 400);
  assert.equal((await fileRows("gh:8814")).length, 0, "nothing refused was stored");

  const up = await upload("photo", makeJpeg(320, 400), "me.jpg", cookie);
  assert.equal(up.status, 200);
  const photo = up.body.profile.photo;
  assert.deepEqual([photo.source, photo.url], ["upload", photo.upload.url]);
  assert.match(photo.url, /^\/api\/presence\/files\/[A-Za-z0-9_-]{22}$/);
  const [row] = await fileRows("gh:8814");
  assert.match(row.object_key, /^private\/presence\/test\/[A-Za-z0-9_-]{43}$/);
  assert.ok(!JSON.stringify(up.body).includes(row.object_key), "the bucket key is never sent to the page");
  const got = await download(photo.url, cookie);
  assert.deepEqual([got.status, got.headers.get("content-type"), got.headers.get("x-content-type-options")], [200, "image/jpeg", "nosniff"]);
  assert.match(got.headers.get("cache-control"), /^private/);
  assert.ok(!holds(got.bytes, SECRET_PLACE), "the location the camera wrote is gone");
  assert.ok(storedFiles().every((f) => !holds(f.bytes, SECRET_PLACE)), "and it was never stored");

  // A PNG replaces it: one photo per profile, and the old file leaves the store.
  const before = storedFiles().length;
  const png = await upload("photo", makePng(), "me.png", cookie);
  assert.equal(png.status, 200);
  assert.equal(storedFiles().length, before, "the replaced file was deleted");
  assert.equal((await download(photo.url, cookie)).status, 404, "the old address is gone");
  assert.equal((await download(png.body.profile.photo.url, cookie)).headers.get("content-type"), "image/png");

  // The choice: back to the GitHub avatar, and to the upload again.
  const gh = await api("PATCH", "/api/presence/profile", { photoSource: "github" }, cookie);
  assert.deepEqual([gh.body.profile.photo.source, gh.body.profile.photo.upload.id], ["github", png.body.profile.photo.upload.id]);
  assert.match(gh.body.profile.photo.url, /^https:\/\/avatars\.githubusercontent\.com\/u\/8814\?/);
  assert.equal((await api("PATCH", "/api/presence/profile", { photoSource: "upload" }, cookie)).body.profile.photo.source, "upload");
  // Removing the upload puts the avatar back.
  const gone = await api("DELETE", `/api/presence/files/${png.body.profile.photo.upload.id}`, undefined, cookie);
  assert.deepEqual([gone.status, gone.body.profile.photo.source, gone.body.profile.photo.upload], [200, "github", null]);
  assert.equal((await fileRows("gh:8814")).length, 0);
});

test("LinkedIn export: only the profile tables are kept; messages.csv, Connections.csv and the rest are stored nowhere", { skip }, async () => {
  const cookie = await sessionCookie({ id: 8815, login: "export-user" });
  const zip = makeZip(LINKEDIN_EXPORT, { store: true });
  assert.ok(holds(zip, "PRIVATE-MESSAGE") && holds(zip, "PRIVATE-CONNECTION"), "the upload does hold the private files");
  const names = new Set(storedFiles().map((f) => f.name));

  const up = await upload("linkedin", zip, "Basic_LinkedInDataExport_12-16-2026.zip", cookie);
  assert.equal(up.status, 200);
  const doc = up.body.profile.linkedin;
  assert.deepEqual([doc.format, doc.kept, doc.name], ["linkedin-text", ["Profile.csv", "Positions.csv", "Education.csv", "Skills.csv"], "Basic_LinkedInDataExport_12-16-2026.zip"]);

  // The database: one row, holding the kept text only.
  const rows = await fileRows("gh:8815");
  assert.equal(rows.length, 1);
  assert.match(rows[0].text, /## Profile\.csv\nFirst Name,Last Name,Maiden Name,Headline,Summary,Industry,Geo Location/);
  assert.match(rows[0].text, /Northwind,Senior Designer/);
  // The store: exactly one new file, text, not a zip.
  const fresh = storedFiles().filter((f) => !names.has(f.name));
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].bytes.toString("utf8"), rows[0].text);
  assert.notEqual(fresh[0].bytes.subarray(0, 2).toString("latin1"), "PK", "the zip itself is not stored");
  // What the owner can download is that same text.
  const got = await download(doc.url, cookie);
  assert.deepEqual([got.status, got.headers.get("content-type")], [200, "text/plain; charset=utf-8"]);
  assert.match(got.headers.get("content-disposition"), /^attachment; filename="linkedin-profile\.txt"$/);
  assert.match(got.headers.get("cache-control"), /no-store/);

  const everywhere = [JSON.stringify(rows), JSON.stringify(up.body), Buffer.from(got.bytes).toString("latin1"), ...storedFiles().map((f) => f.bytes.toString("latin1"))].join("\n");
  for (const secret of LINKEDIN_PRIVATE) assert.ok(!everywhere.includes(secret), `"${secret}" is in no row, no response and no stored file`);
  // Nor anywhere else in the database.
  const tables = (await db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'presence_%'")).rows.map((r) => r.name);
  for (const table of tables) {
    const dump = JSON.stringify((await db.execute(`SELECT * FROM ${table}`)).rows);
    for (const secret of ["PRIVATE-MESSAGE", "PRIVATE-CONNECTION", "PRIVATE-PHONE", "PRIVATE-EMAIL"]) assert.ok(!dump.includes(secret), `${table} does not hold ${secret}`);
  }

  // The page says which files were kept and that the rest was discarded.
  const me = await text(ON, "/me", cookie);
  assert.match(me.html, /We kept <!-- -->Profile\.csv, Positions\.csv, Education\.csv, Skills\.csv|We kept Profile\.csv, Positions\.csv, Education\.csv, Skills\.csv/);
  assert.match(me.html, /Everything else in the upload was\s+discarded unread, and the file itself is not stored\./);

  // A zip that is not the export, and one holding only private files, are refused and leave nothing.
  const count = storedFiles().length;
  const bad = await upload("linkedin", makeZip({ "messages.csv": LINKEDIN_EXPORT["messages.csv"], "Connections.csv": LINKEDIN_EXPORT["Connections.csv"] }), "export.zip", cookie);
  assert.deepEqual([bad.status, bad.body.error], [400, "not_linkedin"]);
  assert.equal((await upload("linkedin", new TextEncoder().encode(LINKEDIN_EXPORT["Connections.csv"]), "Connections.csv", cookie)).body.error, "not_linkedin");
  assert.equal(storedFiles().length, count);
  assert.equal((await fileRows("gh:8815"))[0].id, rows[0].id, "the kept export is still there");

  // Profile.csv alone, and the profile saved as a PDF, are the other two ways.
  const csv = await upload("linkedin", new TextEncoder().encode(LINKEDIN_EXPORT["Profile.csv"]), "Profile.csv", cookie);
  assert.deepEqual([csv.body.profile.linkedin.format, csv.body.profile.linkedin.kept], ["linkedin-text", ["Profile.csv"]]);
  assert.ok(!(await fileRows("gh:8815"))[0].text.includes("Canal Street"), "without the address column");
  const pdf = await upload("linkedin", makePdf(["Ada Okafor", "Product designer who codes", "Experience: Northwind, Senior Designer"]), "Profile.pdf", cookie);
  assert.deepEqual([pdf.body.profile.linkedin.format, pdf.body.profile.linkedin.kept, pdf.body.profile.linkedin.name], ["pdf", null, "Profile.pdf"]);
  assert.ok(pdf.body.profile.linkedin.textChars > 40);
  assert.equal((await fileRows("gh:8815")).length, 1, "one LinkedIn file at a time");
});

test("resume: a PDF only, stored privately with its text, downloadable by its owner and removable", { skip }, async () => {
  const cookie = await sessionCookie({ id: 8816, login: "resume-user" });
  assert.equal((await upload("resume", makeJpeg(), "cv.pdf", cookie)).body.error, "bad_type");
  assert.equal((await upload("resume", makeZip(LINKEDIN_EXPORT), "cv.zip", cookie)).body.error, "bad_type");
  const pdf = makePdf(["Ada Okafor", "Senior Designer, Northwind, 2022 to now", "Cut checkout drop-off by 18 percent"]);
  const up = await upload("resume", pdf, "Ada Okafor CV.pdf", cookie);
  assert.equal(up.status, 200);
  const doc = up.body.profile.resume;
  assert.deepEqual([doc.format, doc.name, doc.bytes, doc.kept], ["pdf", "Ada Okafor CV.pdf", pdf.length, null]);
  assert.match((await fileRows("gh:8816"))[0].text, /Cut checkout drop-off by 18 percent/);
  const got = await download(doc.url, cookie);
  assert.deepEqual([got.status, got.headers.get("content-type")], [200, "application/pdf"]);
  assert.match(got.headers.get("content-disposition"), /^attachment; filename="Ada Okafor CV\.pdf"$/);
  assert.equal(got.headers.get("x-content-type-options"), "nosniff", "a download, never a page");
  assert.deepEqual(Buffer.from(got.bytes), Buffer.from(pdf));
  const gone = await api("DELETE", doc.url, undefined, cookie);
  assert.deepEqual([gone.status, gone.body.profile.resume], [200, null]);
  assert.equal((await download(doc.url, cookie)).status, 404);
});

test("private and public: nobody else sees a private profile or its files; a public one shows the profile and its photo, never the documents", { skip }, async () => {
  const owner = await sessionCookie({ id: 8817, login: "Vis-Owner" });
  const other = await sessionCookie({ id: 8818, login: "someone-else" });
  await api("PATCH", "/api/presence/profile", { displayName: "Vera Owner", headline: "Designer who ships.", links: ["vera.example"], linkedinGoal: "contract", targetRoles: ["Design engineer"] }, owner);
  const photo = (await upload("photo", makeJpeg(), "me.jpg", owner)).body.profile.photo.url;
  const resume = (await upload("resume", makePdf(["Vera Owner", "PRIVATE-RESUME-LINE phone 07700 900555"]), "cv.pdf", owner)).body.profile.resume.url;
  const linkedin = (await upload("linkedin", makeZip(LINKEDIN_EXPORT), "export.zip", owner)).body.profile.linkedin.url;
  const viewers = [["a signed-out visitor", ""], ["another account", other], ["an email account", await emailCookie()]];

  // Private, the default.
  for (const [who, cookie] of viewers) {
    assert.equal((await text(ON, "/u/vis-owner", cookie)).status, 404, `${who} cannot open the private profile`);
    for (const url of [photo, resume, linkedin]) assert.equal((await download(url, cookie)).status, 404, `${who} cannot read ${url}`);
  }
  assert.equal((await text(ON, "/u/vis-owner", owner)).status, 404, "a private profile has no public page, even for its owner");
  for (const url of [photo, resume, linkedin]) assert.equal((await download(url, owner)).status, 200, "the owner reads their own files");
  // Another account cannot change or remove anything of it either.
  assert.equal((await api("DELETE", resume, undefined, other)).status, 404);
  assert.equal((await download(resume, owner)).status, 200);
  assert.equal((await api("GET", "/api/presence/profile", undefined, other)).body.profile.login, "someone-else", "the API only ever answers the caller's own profile");

  // Public.
  const made = await api("PATCH", "/api/presence/profile", { visibility: "public" }, owner);
  assert.equal(made.body.profile.visibility, "public");
  for (const [who, cookie] of viewers) {
    const page = await text(ON, "/u/Vis-Owner", cookie);
    assert.equal(page.status, 200, `${who} can open the public profile`);
    assert.match(page.html, /<h1[^>]*>Vera Owner<\/h1>/);
    assert.match(page.html, /Designer who ships\./);
    assert.match(page.html, /href="https:\/\/vera\.example"/);
    assert.ok(page.html.includes(photo), "with the uploaded photo");
    assert.match(page.html, /name="robots" content="noindex, nofollow"/);
    for (const hidden of [resume, linkedin, "cv.pdf", "export.zip", "PRIVATE-RESUME-LINE", "Northwind", "Design engineer", "contract", "data-testid=\"own-public-note\"", "Not audited"]) {
      assert.ok(!page.html.includes(hidden), `${who}: the public page does not hold ${hidden}`);
    }
    assert.equal((await download(photo, cookie)).status, 200, `${who} sees the photo in use`);
    for (const url of [resume, linkedin]) assert.equal((await download(url, cookie)).status, 404, `${who} still cannot read ${url}`);
  }
  assert.match((await text(ON, "/u/vis-owner", owner)).html, /data-testid="own-public-note"/, "the owner is told this is their public page");
  // Back on the GitHub avatar, the upload is the owner's alone again.
  await api("PATCH", "/api/presence/profile", { photoSource: "github" }, owner);
  assert.equal((await download(photo, "")).status, 404);
  assert.match((await text(ON, "/u/vis-owner")).html, /avatars\.githubusercontent\.com\/u\/8817\?/);
  await api("PATCH", "/api/presence/profile", { photoSource: "upload" }, owner);

  // Private again: all of it closes.
  await api("PATCH", "/api/presence/profile", { visibility: "private" }, owner);
  for (const [who, cookie] of viewers) {
    assert.equal((await text(ON, "/u/vis-owner", cookie)).status, 404, `${who}: closed again`);
    assert.equal((await download(photo, cookie)).status, 404);
  }
  // Addresses that are no profile answer the same 404.
  for (const p of ["/u/nobody-here", "/u/~gh:8817", "/u/..%2Fme", "/api/presence/files/aaaaaaaaaaaaaaaaaaaaaa", "/api/presence/files/..%2F..%2Fprofile"]) assert.equal((await text(ON, p)).status, 404, p);
});

test("deleting the account removes the profile, its file records and the stored files", { skip }, async () => {
  const cookie = await sessionCookie({ id: 8819, login: "leaver" });
  await upload("photo", makeJpeg(), "me.jpg", cookie);
  const names = new Set(storedFiles().map((f) => f.name));
  await upload("resume", makePdf(["Leaver CV"]), "cv.pdf", cookie);
  const mine = storedFiles().filter((f) => !names.has(f.name)).map((f) => f.name);
  assert.equal(mine.length, 1);
  const res = await api("DELETE", "/api/account", { confirm: "leaver" }, cookie);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal((await fileRows("gh:8819")).length, 0);
  assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM presence_profiles WHERE rater_id = 'gh:8819'")).rows[0].n), 0);
  assert.ok(!fs.readdirSync(FILES_DIR).includes(mine[0]), "the stored resume is gone");
});

test("an upload still on its way when its account is deleted keeps nothing and brings no profile back", { skip }, async () => {
  const cookie = await sessionCookie({ id: 8822, login: "slow-leaver" });
  const profiles = async () => Number((await db.execute("SELECT COUNT(*) AS n FROM presence_profiles WHERE rater_id = 'gh:8822'")).rows[0].n);
  const before = storedFiles().map((f) => f.name).sort();
  const form = new FormData();
  form.set("slot", "resume");
  form.set("file", new Blob([makePdf(["Slow Leaver", "PRIVATE-LATE-LINE"])]), "cv.pdf");
  const encoded = new Response(form);
  const type = encoded.headers.get("content-type");
  const body = Buffer.from(await encoded.arrayBuffer());
  // The first half goes out, and the rest only once the account is gone.
  const req = http.request(`${ON}/api/presence/files`, { method: "POST", headers: { cookie, origin: ON, "content-type": type, "content-length": body.length } });
  const answered = new Promise((ok, no) => {
    req.once("error", no);
    req.once("response", (res) => {
      res.resume();
      res.once("end", () => ok(res.statusCode));
    });
  });
  req.write(body.subarray(0, body.length / 2));
  // The server has let the upload in: the account's profile is there.
  for (let i = 0; i < 100 && !(await profiles()); i++) await new Promise((r) => setTimeout(r, 100));
  const gone = await api("DELETE", "/api/account", { confirm: "slow-leaver" }, cookie);
  assert.equal(gone.status, 200, JSON.stringify(gone.body));
  req.end(body.subarray(body.length / 2));
  assert.equal(await answered, 401);
  assert.equal(await profiles(), 0, "the deleted account has no profile again");
  assert.equal((await fileRows("gh:8822")).length, 0);
  assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM presence_upload_days WHERE rater_id = 'gh:8822'")).rows[0].n), 0);
  assert.deepEqual(storedFiles().map((f) => f.name).sort(), before, "no file is left");
});

test("a site you have proved is yours shows its PortfolioRank place on your profile", { skip }, async () => {
  // A listed site no other test claims.
  const [{ url }] = listedSites("presence-profile-e2e");
  const now = new Date();
  // The site's saved checks, as the capture, the polish check and Lighthouse store them (tests/profile-next-e2e.test.mjs seeds the same): what its code score is made from.
  const facts = { v: 4, final_url: url, own_domain: true, resume: false, github: true, contact: true, footer_year: 2026, builder: null, project_links: { checked: 2, ok: 2, broken: 0, blocked: 0, items: [] }, measured_at: "2026-11-22T08:00:00Z" };
  await db.execute({
    sql: "INSERT INTO portfolios (url, status, facts) VALUES (?, 'live', ?) ON CONFLICT(url) DO UPDATE SET status = 'live', health = NULL, facts = excluded.facts",
    args: [url, JSON.stringify(facts)],
  });
  const lighthouse = (strategy, performance) => ({ ok: true, strategy, scores: { performance, accessibility: 92, seo: 100, "best-practices": 96 }, metrics: [], fixes: [], weight: { bytes: 900_000, requests: 40 } });
  const inspect = { ok: true, finalUrl: url, https: true, customDomain: true, description: "A developer.", ogImage: null, ogImageLoads: false, githubUrl: "https://github.com/someone", hasResume: false, hasContact: true, copyrightYear: 2026 };
  for (const [k, v] of [[`inspect:${url}`, inspect], [`psi:${url}`, lighthouse("mobile", 71)], [`psi-desktop:${url}`, lighthouse("desktop", 98)]]) {
    await db.execute({ sql: "INSERT OR REPLACE INTO cache (k, v, at) VALUES (?, ?, ?)", args: [k, JSON.stringify(v), Date.parse("2026-11-23T09:30:00Z")] });
  }
  const claim = await openClaim(db, { url, owner: "gh:8820", login: "ranked-owner", token: "tok_presence_rank_aaaaaaaa", now });
  await setClaimStatus(db, { claim, status: "verified", method: "file", actor: "gh:8820", now });
  const host = new URL(url).hostname.replace(/^www\./, "");
  const me = await text(ON, "/me", await sessionCookie({ id: 8820, login: "ranked-owner" }));
  assert.ok(me.html.includes(`>${host}</a>`), "links to the site's PortfolioRank page");
  assert.match(me.html, /on PortfolioRank/);
  // Its code score, in points out of 100, as its own page counts them (lib/profile-next/load.ts).
  const points = me.html.replace(/<!-- -->/g, "").match(/>(\d+(?:\.\d)?)<span[^>]*>of 100 /)?.[1];
  assert.ok(points && Number(points) > 0 && Number(points) <= 100, `a code score in points: ${points}`);
  assert.match(me.html, /code score/);
  // Without one, the page says how to get there instead of showing a number.
  const none = await text(ON, "/me", await sessionCookie({ id: 8821, login: "unranked" }));
  assert.match(none.html, /No ranked site of yours yet\./);
  assert.doesNotMatch(none.html, /code score/);
});

// ---------------------------------------------------------------------------
// Switch on: the page, in a browser
// ---------------------------------------------------------------------------

const AVATAR = Buffer.from(makeJpeg(460, 460));
const VIEWS = { phone: { width: 390, height: 844 }, wide: { width: 1280, height: 900 } };

async function open(browser, { id, login, view, scheme = "dark" }) {
  const context = await browser.newContext({ viewport: VIEWS[view], colorScheme: scheme, deviceScaleFactor: view === "phone" ? 2 : 1, hasTouch: view === "phone", isMobile: view === "phone" });
  await context.route("https://avatars.githubusercontent.com/**", (route) => route.fulfill({ status: 200, contentType: "image/jpeg", body: AVATAR }));
  if (id) await context.addCookies([{ name: "authjs.session-token", value: await sessionToken({ id, login }), url: ON }]);
  const page = await context.newPage();
  return { context, page };
}
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  // The profile's own pictures are in before the shot (the site's footer has lazy ones that never load off screen).
  await page.evaluate(() => Promise.all([...document.querySelectorAll(".presence-theme img")].map((img) => (img.complete ? null : new Promise((done) => ((img.onload = done), (img.onerror = done)))))));
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}
/** Controls with no accessible name, as short descriptions. */
const nameless = (page) =>
  page.evaluate(() => {
    const named = (el) => {
      if (el.getAttribute("aria-label")?.trim()) return true;
      const by = el.getAttribute("aria-labelledby");
      if (by && by.split(/\s+/).some((id) => document.getElementById(id)?.textContent?.trim())) return true;
      if (el.labels?.length && [...el.labels].some((l) => l.textContent?.trim())) return true;
      if (el.closest("label")?.textContent?.trim()) return true;
      return Boolean(el.textContent?.trim()) || Boolean(el.getAttribute("title")?.trim());
    };
    return [...document.querySelectorAll("main a[href], main button, main input, main select, main textarea, main summary, dialog button, dialog input, dialog a[href]")]
      .filter((el) => !named(el))
      .map((el) => el.outerHTML.slice(0, 120));
  });
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** The headings of the page, as "h1 Name", in document order. */
const headings = (page) => page.evaluate(() => [...document.querySelectorAll("main h1, main h2, main h3")].map((h) => `${h.tagName.toLowerCase()} ${h.textContent.replace(/\s+/g, " ").trim()}`));

test("in a browser: signed out and signed in, phone and wide, on a light and a dark device, with nothing sideways and every control named", { skip, timeout: 240000 }, async () => {
  const browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
  try {
    for (const view of ["phone", "wide"]) {
      for (const scheme of ["light", "dark"]) {
        // Signed out.
        const out = await open(browser, { view, scheme });
        await out.page.goto(`${ON}/me`, { waitUntil: "networkidle" });
        await out.page.getByRole("button", { name: "Sign in with GitHub" }).waitFor();
        assert.equal(await sideways(out.page), 0, `signed out, ${view}: no sideways scroll`);
        assert.deepEqual(await nameless(out.page), []);
        await shot(out.page, `signed-out-${view}-${scheme}`);
        await out.context.close();

        // Signed in, a new profile.
        const fresh = await open(browser, { id: 8830, login: "Fresh-Dev", view, scheme });
        await fresh.page.goto(`${ON}/me`, { waitUntil: "networkidle" });
        await fresh.page.getByRole("heading", { level: 1, name: "Fresh-Dev" }).waitFor();
        assert.equal(await sideways(fresh.page), 0, `signed in, ${view}: no sideways scroll`);
        assert.deepEqual(await nameless(fresh.page), []);
        const bg = await fresh.page.evaluate(() => getComputedStyle(document.querySelector(".presence-page")).getPropertyValue("--color-bg").trim());
        assert.equal(bg, "#070709", `${scheme}: the page is dark only, like the rest of the site, whatever the device asks for`);
        // The score's place starts inside the first screen (the preview had it about 540px down on a phone).
        const top = await fresh.page.evaluate(() => document.querySelector('[data-presence-state="not-audited"]').getBoundingClientRect().top);
        assert.ok(top < (view === "phone" ? 440 : 400), `${view}: "Not audited yet" starts ${Math.round(top)}px down`);
        await shot(fresh.page, `signed-in-${view}-${scheme}`);
        await fresh.context.close();
      }
    }
    // One h1, sections under h2, the two slots under h3, in reading order.
    const order = await open(browser, { id: 8830, login: "Fresh-Dev", view: "phone" });
    await order.page.goto(`${ON}/me`, { waitUntil: "networkidle" });
    const hs = await headings(order.page);
    assert.deepEqual(hs.filter((h) => h.startsWith("h1")), ["h1 Fresh-Dev"]);
    assert.deepEqual(
      hs.filter((h) => /^h[23] /.test(h)),
      ["h2 Presence score", "h2 Two things only you know.", "h2 We can't see these until you show us.", "h3 LinkedIn", "h3 Resume", "h2 Private. Only you."]
    );
    // On a phone the photo and name come first, then the score, then the rest: focus follows what is seen.
    const tops = await order.page.evaluate(() => ["h1", "#presence-score", "#links", "#asks", "#linkedin", "#resume", "#privacy"].map((s) => Math.round(document.querySelector(s).getBoundingClientRect().top + scrollY)));
    assert.deepEqual([...tops].sort((a, b) => a - b), tops, "the sections are laid out in this order on a phone");
    await order.context.close();
  } finally {
    await browser.close();
  }
});

test("in a browser: set a profile up by hand - photo, one line, links, LinkedIn export, resume, then make it public", { skip, timeout: 240000 }, async () => {
  const browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
  try {
    const { context, page } = await open(browser, { id: 8831, login: "Hands-On", view: "phone", scheme: "light" });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${ON}/me`, { waitUntil: "networkidle" });

    // Photo: the dialog offers the GitHub avatar (in use) and an upload; the upload is prepared in the browser and becomes the photo in use.
    await page.getByRole("button", { name: "Change your photo" }).click();
    const dialog = page.getByRole("dialog", { name: "Your photo" });
    await dialog.waitFor();
    await dialog.getByText("In use").waitFor();
    assert.equal(await sideways(page), 0);
    assert.deepEqual(await nameless(page), []);
    await shot(page, "photo-dialog-phone-light");
    await dialog.getByTestId("photo-file").setInputFiles({ name: "IMG_2041.jpg", mimeType: "image/jpeg", buffer: Buffer.from(makeJpeg(900, 1200)) });
    await dialog.waitFor({ state: "hidden" });
    const src = await page.locator("section[aria-label='Who you are'] img").getAttribute("src");
    assert.match(src, /^\/api\/presence\/files\//);
    await page.getByText("Using the photo you uploaded. That's the one we'll audit.").waitFor();
    const stored = (await fileRows("gh:8831"))[0];
    assert.deepEqual([stored.slot, stored.format], ["photo", "jpeg"]);
    assert.ok(!holds(fs.readFileSync(path.join(FILES_DIR, stored.object_key.replaceAll("/", "__"))), SECRET_PLACE), "the browser redrew the photo, so the location never left the device");
    // Choosing between the two.
    await page.getByRole("button", { name: "Change your photo" }).first().click();
    await dialog.getByRole("button", { name: "Use your GitHub avatar" }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText("This picture came from GitHub.").waitFor();
    await page.getByRole("button", { name: "Use a better photo" }).click();
    await dialog.getByRole("button", { name: "Use the photo you uploaded" }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText("Using the photo you uploaded. That's the one we'll audit.").waitFor();
    // A file that is no picture says so and changes nothing.
    await page.getByRole("button", { name: "Change your photo" }).first().click();
    await dialog.getByTestId("photo-file").setInputFiles({ name: "notes.jpg", mimeType: "image/jpeg", buffer: Buffer.from("not a picture") });
    await dialog.getByRole("alert").filter({ hasText: "couldn't be opened" }).waitFor();
    await dialog.getByRole("button", { name: "Close" }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await page.getByRole("alert").filter({ hasText: "couldn't be opened" }).count(), 0, "the dialog's problem closes with it");

    // The one line.
    await page.getByLabel("What do you do, in one line?").fill("I build AI products end to end.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText("Got your one line.").waitFor();
    assert.equal(await page.getByTestId("headline").textContent(), "I build AI products end to end.");

    // Name, through the edit dialog.
    await page.getByRole("button", { name: "Edit your name and one line" }).click();
    const edit = page.getByRole("dialog", { name: "Your name and one line" });
    await edit.getByLabel("Your name").fill("Hana Dson");
    await edit.getByRole("button", { name: "Save" }).click();
    await edit.waitFor({ state: "hidden" });
    await page.getByRole("heading", { level: 1, name: "Hana Dson" }).waitFor();

    // Links: a bad one is named, good ones are saved.
    await page.getByRole("button", { name: "Add your site and links" }).click();
    const links = page.getByRole("dialog", { name: "Your links" });
    await links.getByLabel("Your site").fill("hana.example");
    await links.getByLabel("Your LinkedIn profile").fill("linkedin.com/company/acme");
    await links.getByRole("button", { name: "Save links" }).click();
    await links.getByRole("alert").filter({ hasText: "linkedin.com/in/your-name" }).waitFor();
    await links.getByLabel("Your LinkedIn profile").fill("linkedin.com/in/hana-dson");
    await links.getByLabel("Other link 1").fill("x.com/hana");
    await links.getByRole("button", { name: "Save links" }).click();
    await links.waitFor({ state: "hidden" });
    const row = page.getByRole("list", { name: "Links" });
    await row.getByRole("link", { name: "Site: hana.example" }).waitFor();
    await row.getByRole("link", { name: "LinkedIn: in/hana-dson" }).waitFor();
    await row.getByRole("link", { name: "X: @hana" }).waitFor();
    await row.getByRole("link", { name: "GitHub: Hands-On" }).waitFor();

    // LinkedIn: the export, and what was kept of it.
    await page.getByTestId("linkedin-file").setInputFiles({ name: "Basic_LinkedInDataExport.zip", mimeType: "application/zip", buffer: Buffer.from(makeZip(LINKEDIN_EXPORT)) });
    const held = page.getByTestId("held-LinkedIn file");
    await held.waitFor();
    const said = (await held.textContent()).replace(/\s+/g, " ");
    assert.match(said, /Kept from Basic_LinkedInDataExport\.zip/);
    assert.match(said, /We kept Profile\.csv, Positions\.csv, Education\.csv, Skills\.csv, without your address, birth date, zip code or messenger names\./);
    assert.match(said, /Everything else in the upload was discarded unread, and the file itself is not stored\./);
    assert.ok(!/messages\.csv|Connections\.csv/.test(await page.content()), "the private files are not even named");
    await page.locator("#linkedin").getByText("Contract work").click();
    await page.waitForFunction(() => document.querySelector("#linkedin input[value=contract]").checked);
    await page.locator("#linkedin li.pp-step[data-ok='true']").nth(1).waitFor();
    // A wrong file says why.
    await page.getByTestId("resume-file").setInputFiles({ name: "cv.pdf", mimeType: "application/pdf", buffer: Buffer.from(makeJpeg()) });
    await page.locator("#resume").getByRole("alert").waitFor();

    // Resume, and a target role.
    await page.getByTestId("resume-file").setInputFiles({ name: "Hana Dson CV.pdf", mimeType: "application/pdf", buffer: Buffer.from(makePdf(["Hana Dson", "Built and shipped three AI products"])) });
    await page.getByTestId("held-resume").getByText("Hana Dson CV.pdf").waitFor();
    await page.getByLabel("The role or two you're targeting").fill("Product engineer");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByRole("list", { name: "Roles you're targeting" }).getByText("Product engineer").waitFor();

    // Every surface the owner controls now reads ready.
    const ledger = (await page.getByRole("list", { name: "What the audit will read" }).textContent()).replace(/\s+/g, " ");
    assert.doesNotMatch(ledger, /needs you/);
    assert.match(await page.locator("#presence-score").locator("xpath=..").textContent(), /5 of 5 surfaces ready/);
    assert.equal(await sideways(page), 0);
    assert.deepEqual(await nameless(page), []);

    // Visibility: private by default; public gives an address others can open.
    assert.equal(await page.getByTestId("visibility-pill").textContent(), "Private");
    assert.equal((await fetch(`${ON}/u/hands-on`)).status, 404);
    // A choice shows as made once the server has saved it, so click and wait for what it brings.
    await page.getByRole("radio", { name: /Make a public version/ }).click();
    await page.getByTestId("public-details").waitFor();
    assert.equal(await page.getByTestId("public-url").textContent(), `${ON.replace("http://", "")}/u/hands-on`);
    assert.equal(await page.getByTestId("visibility-pill").textContent(), "Public");
    await page.getByRole("heading", { level: 2, name: "Public. Anyone with the link." }).waitFor();
    await page.getByRole("checkbox", { name: "Show my presence score" }).click();
    await page.waitForFunction(() => document.querySelector("main [role=status]")?.textContent?.includes("Show my presence score: on."));
    assert.equal(await sideways(page), 0);
    assert.deepEqual(await nameless(page), []);
    assert.deepEqual(errors, [], "no script errors on the page");
    await shot(page, "set-up-phone-light");
    await context.close();

    // The saved state, as each screen and scheme shows it after a reload.
    for (const [view, scheme] of [["phone", "dark"], ["wide", "light"], ["wide", "dark"]]) {
      const again = await open(browser, { id: 8831, login: "Hands-On", view, scheme });
      await again.page.goto(`${ON}/me`, { waitUntil: "networkidle" });
      await again.page.getByRole("heading", { level: 1, name: "Hana Dson" }).waitFor();
      assert.equal(await again.page.getByRole("radio", { name: /Make a public version/ }).isChecked(), true);
      assert.equal(await again.page.getByRole("checkbox", { name: "Show my presence score" }).isChecked(), true);
      assert.equal(await sideways(again.page), 0);
      await shot(again.page, `set-up-${view}-${scheme}`);
      await again.context.close();
    }

    // What a stranger sees at the public address.
    for (const [view, scheme] of [["phone", "light"], ["phone", "dark"], ["wide", "light"], ["wide", "dark"]]) {
      const guest = await open(browser, { view, scheme });
      await guest.page.goto(`${ON}/u/hands-on`, { waitUntil: "networkidle" });
      await guest.page.getByRole("heading", { level: 1, name: "Hana Dson" }).waitFor();
      await guest.page.getByText("I build AI products end to end.").waitFor();
      const body = await guest.page.content();
      for (const hidden of ["Hana Dson CV.pdf", "Basic_LinkedInDataExport", "Product engineer", "Northwind"]) assert.ok(!body.includes(hidden), `the public page does not hold ${hidden}`);
      const shown = await guest.page.evaluate(() => {
        const img = document.querySelector("main img");
        return img.complete && img.naturalWidth > 0;
      });
      assert.equal(shown, true, "the uploaded photo loads for a stranger");
      assert.equal(await sideways(guest.page), 0);
      assert.deepEqual(await nameless(guest.page), []);
      await shot(guest.page, `public-${view}-${scheme}`);
      await guest.context.close();
    }
  } finally {
    await browser.close();
  }
});

// ---------------------------------------------------------------------------
// Reporting a public page, taking it down, and words that must not be cut off
// ---------------------------------------------------------------------------

const adminCookie = () => sessionCookie({ id: ADMIN_ID, login: "e2e-admin" });
async function publicAccount(id, login) {
  const cookie = await sessionCookie({ id, login });
  assert.equal((await upload("photo", makeJpeg(600, 750), "me.jpg", cookie)).status, 200);
  assert.equal((await api("PATCH", "/api/presence/profile", { visibility: "public" }, cookie)).status, 200);
  return cookie;
}
const report = (url, reason, base = ON) =>
  fetch(`${base}/api/problem-reports`, { method: "POST", headers: { origin: base, "content-type": "application/json", "cf-connecting-ip": "203.0.113.77" }, body: JSON.stringify({ url, reason }) });

test("a public page can be reported from its foot, and the report reaches the admin's list", { skip, timeout: 120000 }, async () => {
  await publicAccount(8861, "report-me");
  const url = `${ON}/u/report-me`;
  assert.equal((await report(`${ON}/u/nobody-here`, "other")).status, 404);
  assert.equal((await report(`${url}?x=1`, "other")).status, 404, "only the page's own address");
  assert.equal((await report(url, "screenshot")).status, 400, "a site's reason is not a person's");
  assert.equal((await report(url, "other", OFF)).status, 404, "with the switch off there is no such page");

  const browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
  try {
    const { context, page } = await open(browser, { id: 8862, login: "a-visitor", view: "phone" });
    // Its own network address: the one shared by requests without one has a limit other tests count on.
    await context.setExtraHTTPHeaders({ "cf-connecting-ip": "203.0.113.78" });
    await page.goto(url, { waitUntil: "load" });
    await page.getByRole("button", { name: "Report this page" }).click();
    await page.locator('[data-report-reason="impersonation"]').check();
    await page.locator("[data-report-send]").click();
    await page.locator("[data-report-thanks]").waitFor();
    await context.close();

    const own = await open(browser, { id: 8861, login: "report-me", view: "phone" });
    await own.page.goto(url, { waitUntil: "load" });
    assert.equal(await own.page.getByRole("button", { name: "Report this page" }).count(), 0, "not on your own page");
    await own.context.close();

    const admin = await open(browser, { id: ADMIN_ID, login: "e2e-admin", view: "phone" });
    await admin.page.goto(`${ON}/admin/review`, { waitUntil: "load" });
    const card = admin.page.locator(`[data-problem-site="${url}"]`);
    assert.match(await card.innerText(), /\/u\/report-me[\s\S]*It pretends to be someone else/);
    assert.equal(await card.locator("[data-problem-takedown-link]").getAttribute("href"), "/admin/presence");
    assert.equal(await card.locator("[data-problem-profile-link]").count(), 0, "there is no /p/ profile for it");
    await admin.context.close();
  } finally {
    await browser.close();
  }
});

test("the admin takes a public page down with a reason and allows it again; only the admin, only from this site", { skip, timeout: 120000 }, async () => {
  const cookie = await publicAccount(8863, "taken-down");
  const admin = await adminCookie();
  const me = await text(ON, "/me", cookie);
  assert.match(me.html, /It shows your photo, even one you uploaded\. Your LinkedIn and resume files never appear on it\./);
  const photo = (await api("GET", "/api/presence/profile", undefined, cookie)).body.profile.photo.url;
  assert.ok((await text(ON, "/u/taken-down")).html.includes(photo), "the public page does show the uploaded photo");

  const post = (body, who, opts) => api("POST", "/api/admin/presence-takedowns", body, who, opts);
  const down = { action: "take_down", raterId: "gh:8863", reason: "That is not your photo." };
  assert.equal((await post(down, "")).status, 401);
  assert.equal((await post(down, cookie)).status, 403);
  assert.equal((await post(down, admin, { origin: "https://evil.example" })).status, 403);
  assert.deepEqual((await post({ ...down, reason: "  " }, admin)).body, { error: "no_reason" });
  assert.equal((await post({ ...down, raterId: "gh:999999" }, admin)).status, 404);
  assert.equal((await text(ON, "/u/taken-down")).status, 200, "none of those took it down");

  const done = await post(down, admin);
  assert.equal(done.status, 200);
  assert.equal(done.body.pages.find((p) => p.raterId === "gh:8863").down.actor, "admin:e2e-admin");
  for (const who of ["", cookie, admin]) assert.equal((await text(ON, "/u/taken-down", who)).status, 404);
  assert.equal((await download(photo)).status, 404);
  assert.equal((await download(photo, cookie)).status, 200);
  assert.equal((await report(`${ON}/u/taken-down`, "other")).status, 404);
  const theirs = await text(ON, "/me", cookie);
  assert.match(theirs.html, /data-testid="taken-down"[^>]*>Your public page was taken down: (<!-- -->)?That is not your photo\./);
  assert.deepEqual((await api("PATCH", "/api/presence/profile", { visibility: "public" }, cookie)).body, { error: "taken_down" });
  const kept = await api("PATCH", "/api/presence/profile", { headline: "Still mine." }, cookie);
  assert.deepEqual([kept.status, kept.body.profile.visibility, kept.body.profile.takenDown], [200, "public", "That is not your photo."]);
  assert.equal((await api("PATCH", "/api/presence/profile", { visibility: "private" }, cookie)).status, 200);
  assert.equal((await api("PATCH", "/api/presence/profile", { visibility: "public" }, cookie)).status, 403);

  const browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
  try {
    const { context, page } = await open(browser, { id: ADMIN_ID, login: "e2e-admin", view: "phone" });
    await page.goto(`${ON}/admin/presence`, { waitUntil: "load" });
    const row = page.locator('[data-public-page="taken-down"]');
    await row.getByRole("button", { name: "Allow taken-down's page again" }).click();
    // Allowed again while its owner had it private: it leaves the list.
    await row.waitFor({ state: "detached" });
    assert.equal((await api("PATCH", "/api/presence/profile", { visibility: "public" }, cookie)).status, 200);
    assert.equal((await text(ON, "/u/taken-down")).status, 200);
    await page.reload({ waitUntil: "load" });
    await row.getByRole("button", { name: "Take down taken-down's page" }).click();
    await row.getByLabel("Reason (they will see it)").fill("Spam links.");
    await row.getByRole("button", { name: "Take down", exact: true }).click();
    await row.locator("[data-down]").waitFor();
    assert.equal((await text(ON, "/u/taken-down")).status, 404);
    await context.close();
  } finally {
    await browser.close();
  }
});

test("on a phone, long names, links and file names on /me are shown whole", { skip, timeout: 120000 }, async () => {
  const login = "Alexandra-Montgomery-Developer";
  const cookie = await publicAccount(8864, login);
  assert.equal((await api("PATCH", "/api/presence/profile", { links: ["alexandra-montgomery-portfolio.example/work"] }, cookie)).status, 200);
  assert.equal((await upload("resume", makePdf(["cv"]), "Alexandra Montgomery-Featherstonehaugh Resume 2026 final.pdf", cookie)).status, 200);
  assert.equal((await upload("linkedin", makeZip(LINKEDIN_EXPORT), "Basic_LinkedInDataExport_12-16-2026.zip", cookie)).status, 200);
  const browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
  try {
    const { context, page } = await open(browser, { id: 8864, login, view: "phone" });
    for (const url of [`${ON}/me`, `${ON}/u/${login}`]) {
      await page.goto(url, { waitUntil: "load" });
      await page.locator(".presence-theme h1").first().waitFor();
      const cut = await page.evaluate(() =>
        [...document.querySelectorAll(".presence-theme *")]
          .filter((el) => el.clientWidth > 0 && !el.closest(".sr-only, dialog") && getComputedStyle(el).overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1 && el.textContent.trim())
          .map((el) => el.textContent.trim())
      );
      assert.deepEqual(cut, [], url);
      assert.equal(await sideways(page), 0, url);
    }
    await context.close();
  } finally {
    await browser.close();
  }
});

test("a one line written without spaces wraps on a phone, on the public page and on /me", { skip, timeout: 120000 }, async () => {
  const id = 8872;
  const cookie = await publicAccount(id, "long-line");
  assert.equal((await api("PATCH", "/api/presence/profile", { headline: "x".repeat(100) }, cookie)).status, 200);
  const browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
  try {
    for (const where of ["/u/long-line", "/me"]) {
      const { context, page } = await open(browser, { id, login: "long-line", view: "phone" });
      await page.goto(`${ON}${where}`, { waitUntil: "load" });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), VIEWS.phone.width, `${where} does not scroll sideways`);
      await context.close();
    }
  } finally {
    await browser.close();
  }
});
