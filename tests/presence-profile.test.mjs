// The presence profile (lib/presence/profile): the switch, what a profile may
// hold (rules.mjs), what an upload is checked for and what is kept of it
// (files.mjs), and who may read a profile and its files (store.mjs). No
// server: the page and its routes are tests/presence-profile-e2e.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import jpeg from "jpeg-js";
import { parseJsonc } from "../scripts/check-worker-exports.mjs";
import { migrate } from "../lib/schema.mjs";
import { accountData, deleteAccount } from "../lib/account.mjs";
import { LIMITS, cleanLink, cleanLinks, cleanPatch, cleanRoles, cleanText, linkKind, linkLabel } from "../lib/presence/profile/rules.mjs";
import { LINKEDIN_TABLES, UploadError, checkUpload, cleanFileName, cleanPhoto, linkedinExportKept, profileCsvKept, readUpload, readZip, sniffFormat } from "../lib/presence/profile/files.mjs";
import { afterEnd, sweepAudits } from "../lib/presence/audit/ending.mjs";
import { LEAVE_ALONE_MS, deleteOrRemember, retryDeletes } from "../lib/presence/profile/deletes.mjs";
import {
  UPLOADS_PER_DAY,
  closeObjectKeys,
  countUpload,
  deleteClosedObjects,
  ensureProfile,
  fileById,
  filesOf,
  fileText,
  getProfile,
  isGithubAccount,
  mayReadFile,
  ownerView,
  presenceObjectKeys,
  profileByHandle,
  publicView,
  removeFile,
  saveUpload,
  updateProfile,
} from "../lib/presence/profile/store.mjs";
import { allowAgain, listPublicPages, takeDown } from "../lib/presence/profile/takedown.mjs";
import { makePdf } from "./helpers/make-pdf.mjs";
import { putFile } from "./helpers/presence-upload.mjs";
import {
  LINKEDIN_CONTACTS,
  LINKEDIN_CONTACTS_EXPORT,
  LINKEDIN_EXPORT,
  LINKEDIN_OTHERS,
  LINKEDIN_PRIVATE,
  SECRET_PLACE,
  holds,
  jpegSegment,
  makeJpeg,
  makeMultiPictureJpeg,
  makeOddJpeg,
  makePng,
  makeZip,
} from "./helpers/presence-files.mjs";

const fails = async (fn, code) => {
  await assert.rejects(async () => fn(), (e) => e instanceof UploadError && e.code === code, `expected UploadError ${code}`);
};

async function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "presence-"));
  const db = createClient({ url: `file:${path.join(dir, "db.sqlite")}` });
  await migrate(db);
  return db;
}

// ---------------------------------------------------------------------------
// The switch
// ---------------------------------------------------------------------------

test("the switch is off in production's settings, and only the word true turns it on", async () => {
  const config = parseJsonc(fs.readFileSync("wrangler.jsonc", "utf8"));
  assert.equal(config.vars.PRESENCE_PROFILE_ENABLED, "false", "wrangler.jsonc ships it off");
  // The flag module is TypeScript; its one rule is restated here and pinned to the source.
  const src = fs.readFileSync("lib/presence/profile/flag.ts", "utf8");
  assert.match(src, /\/\^true\$\/i\.test\(String\(env\.PRESENCE_PROFILE_ENABLED \?\? ""\)\)/);
  const next = fs.readFileSync("next.config.ts", "utf8");
  assert.match(next, /^process\.env\.PRESENCE_PROFILE_ENABLED = launchSwitch\("PRESENCE_PROFILE_ENABLED"\);$/m, "the server reads it at run time");
  assert.match(next, /NEXT_PUBLIC_PRESENCE_PROFILE_ENABLED: launchSwitch\("PRESENCE_PROFILE_ENABLED"\)/);
});

// ---------------------------------------------------------------------------
// rules.mjs
// ---------------------------------------------------------------------------

test("text is one plain line, cut to its limit", () => {
  assert.equal(cleanText("  I build\n\tAI   products\u0000 \u200b ", 140), "I build AI products");
  assert.equal(cleanText("x".repeat(200), LIMITS.name).length, LIMITS.name);
  assert.equal(cleanText(null, 10), "");
});

test("a link is https, with no credentials or port, and knows its kind", () => {
  assert.deepEqual(cleanLink("ada.dev"), { kind: "site", url: "https://ada.dev" });
  assert.deepEqual(cleanLink(" https://www.linkedin.com/in/ada-okafor/ "), { kind: "linkedin", url: "https://www.linkedin.com/in/ada-okafor/" });
  assert.equal(cleanLink("https://x.com/ada#top").url, "https://x.com/ada");
  for (const bad of ["http://ada.dev", "javascript:alert(1)", "https://user:pw@ada.dev", "https://ada.dev:8443", "ftp://ada.dev", "localhost", "not a link", "", `https://ada.dev/${"a".repeat(300)}`]) {
    assert.equal(cleanLink(bad), null, bad);
  }
  assert.deepEqual(
    ["https://github.com/a", "https://twitter.com/a", "https://youtu.be/x", "https://de.linkedin.com/in/a", "https://notlinkedin.com/in/a"].map(linkKind),
    ["github", "x", "youtube", "linkedin", "site"]
  );
  assert.equal(linkLabel({ kind: "linkedin", url: "https://www.linkedin.com/in/ada-okafor/" }), "in/ada-okafor");
  assert.equal(linkLabel({ kind: "x", url: "https://x.com/ada" }), "@ada");
  assert.equal(linkLabel({ kind: "site", url: "https://www.ada.dev/work" }), "ada.dev/work");
});

test("links: blanks and repeats are dropped, your own GitHub is not stored, and a bad one is named", () => {
  const ok = cleanLinks(["ada.dev", "", "https://ada.dev/", "https://github.com/Ada", "linkedin.com/in/ada"], { login: "ada" });
  assert.deepEqual(ok, { links: [{ kind: "site", url: "https://ada.dev" }, { kind: "linkedin", url: "https://linkedin.com/in/ada" }] });
  assert.deepEqual(cleanLinks(["ada.dev", "nope nope"]), { error: "bad_link", index: 1 });
  assert.deepEqual(cleanLinks(["https://www.linkedin.com/company/acme"]), { error: "bad_linkedin", index: 0 }, "a LinkedIn link is a profile's own");
  assert.deepEqual(cleanLinks(Array.from({ length: 9 }, (_, i) => `site${i}.dev`)), { error: "too_many_links" });
  assert.deepEqual(cleanLinks("ada.dev"), { error: "bad_links" });
});

test("a change is only the fields sent, in column names, and unknown fields are refused", () => {
  assert.deepEqual(cleanPatch({ headline: " I build things " }).patch, { headline: "I build things" });
  assert.deepEqual(cleanPatch({ visibility: "public", publicScore: true, publicSurfaces: false }).patch, { visibility: "public", public_score: 1, public_surfaces: 0 });
  assert.deepEqual(cleanPatch({ links: ["ada.dev"] }, { login: "ada" }).patch, { links: JSON.stringify([{ kind: "site", url: "https://ada.dev" }]) });
  assert.deepEqual(cleanPatch({ targetRoles: ["Designer", "designer", "Engineer"] }).patch, { target_roles: JSON.stringify(["Designer", "Engineer"]) });
  assert.deepEqual(cleanPatch({ linkedinGoal: "contract" }).patch, { linkedin_goal: "contract" });
  assert.equal(cleanRoles(["a", "b", "c"]), null, "two roles at most");
  assert.equal(cleanPatch({ photoSource: "upload" }, { hasUpload: false }).error, "no_photo", "no uploaded photo to choose");
  assert.deepEqual(cleanPatch({ photoSource: "upload" }, { hasUpload: true }).patch, { photo_source: "upload" });
  for (const bad of [{ visibility: "everyone" }, { handle: "root" }, { rater_id: "gh:1" }, {}, null, [], { linkedinGoal: "fame" }, { publicScore: "yes" }, { headline: 4 }]) {
    assert.ok(cleanPatch(bad).error, JSON.stringify(bad));
  }
});

// ---------------------------------------------------------------------------
// files.mjs: type and size
// ---------------------------------------------------------------------------

test("an upload is told by its own bytes, and each slot takes only its kinds, up to its size", () => {
  const pdf = makePdf(["Ada Okafor", "Senior Designer at Northwind"]);
  assert.equal(sniffFormat(makeJpeg()), "jpeg");
  assert.equal(sniffFormat(makePng()), "png");
  assert.equal(sniffFormat(pdf), "pdf");
  assert.equal(sniffFormat(makeZip({ "a.txt": "x" })), "zip");
  assert.equal(sniffFormat(new TextEncoder().encode("First Name,Last Name\nAda,Okafor\n")), "csv");
  assert.equal(sniffFormat(new TextEncoder().encode("<html><script>alert(1)</script></html>")), null);
  assert.equal(sniffFormat(new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03])), null, "a program");

  assert.equal(checkUpload("photo", makeJpeg()), "jpeg");
  assert.equal(checkUpload("resume", pdf), "pdf");
  assert.equal(checkUpload("linkedin", pdf), "pdf");
  assert.throws(() => checkUpload("photo", pdf), (e) => e.code === "bad_type", "a PDF is not a photo");
  assert.throws(() => checkUpload("resume", makeJpeg()), (e) => e.code === "bad_type", "a photo is not a resume");
  assert.throws(() => checkUpload("resume", makeZip({ "cv.pdf": "x" })), (e) => e.code === "bad_type");
  assert.throws(() => checkUpload("avatar", makeJpeg()), (e) => e.code === "bad_slot");
  assert.throws(() => checkUpload("photo", new Uint8Array(0)), (e) => e.code === "empty");
  // A renamed file is still what its bytes say: a "photo.jpg" that is HTML is refused.
  assert.throws(() => checkUpload("photo", new TextEncoder().encode("<svg onload=alert(1)>")), (e) => e.code === "bad_type");
  const big = new Uint8Array(5 * 1024 * 1024 + 1);
  big.set(pdf);
  assert.throws(() => checkUpload("resume", big), (e) => e.code === "too_large");
});

test("a photo is stored without what the camera wrote into it, and must be a real picture of a usable size", () => {
  for (const [format, bytes] of [["jpeg", makeJpeg(320, 400)], ["png", makePng(240, 300)]]) {
    assert.ok(holds(bytes, SECRET_PLACE), "the test file carries a location");
    const out = cleanPhoto(bytes, format);
    assert.ok(!holds(out.bytes, SECRET_PLACE), `${format}: the location is gone`);
    assert.deepEqual([out.width, out.height], format === "jpeg" ? [320, 400] : [240, 300]);
    assert.equal(sniffFormat(out.bytes), format, "still the same kind of picture");
    assert.ok(out.bytes.length < bytes.length);
  }
  assert.throws(() => cleanPhoto(makeJpeg(120, 400), "jpeg"), (e) => e.code === "too_small");
  assert.throws(() => cleanPhoto(makePng(9000, 200), "png"), (e) => e.code === "too_big");
  assert.throws(() => cleanPhoto(makeJpeg().subarray(0, 40), "jpeg"), (e) => e.code === "bad_image", "cut short");
});

test("a photo's other pictures go too: everything after the first one's end, and what only some apps write", () => {
  const pixels = (bytes) => Buffer.from(jpeg.decode(bytes, { useTArray: true }).data);
  const picture = pixels(cleanPhoto(makeJpeg(), "jpeg").bytes);
  for (const [name, bytes] of [["a second picture", makeMultiPictureJpeg()], ["other segments", makeOddJpeg()]]) {
    assert.ok(holds(bytes, SECRET_PLACE), `${name}: the test file carries a location`);
    const out = cleanPhoto(bytes, "jpeg").bytes;
    assert.ok(!holds(out, SECRET_PLACE), `${name}: the location is gone`);
    assert.ok(!holds(out, "MPF"), `${name}: nothing points at a second picture`);
    assert.deepEqual([...out.subarray(-2)], [0xff, 0xd9], `${name}: the file ends where its picture does`);
    assert.ok(pixels(out).equals(picture), `${name}: the picture is the same, pixel for pixel`);
  }
  // What decides the picture's colours stays: its ICC profile, and Adobe's colour marker.
  const plain = cleanPhoto(makeJpeg(), "jpeg").bytes;
  const colour = [jpegSegment(0xe2, Buffer.from("ICC_PROFILE\0\u0001\u0001")), jpegSegment(0xee, Buffer.from("Adobe\0d\0\0\0\0\0"))];
  const coloured = Buffer.concat([plain.subarray(0, 2), ...colour, plain.subarray(2)]);
  assert.ok(coloured.equals(cleanPhoto(new Uint8Array(coloured), "jpeg").bytes));
  // A PNG: chunks no picture needs, an animation's further pictures, and anything after its end.
  const png = new Uint8Array(Buffer.concat([makePng(240, 300, { extra: ["caBX", "fdAT", "prVt"] }), makeJpeg()]));
  assert.ok(!holds(cleanPhoto(png, "png").bytes, SECRET_PLACE));
});

test("readUpload: a photo comes back cleaned, a PDF with its text", async () => {
  const photo = await readUpload("photo", makeJpeg());
  assert.equal(photo.format, "jpeg");
  assert.ok(!holds(photo.bytes, SECRET_PLACE));
  const pdf = makePdf(["Ada Okafor", "Senior Designer at Northwind, 2022 to now"]);
  const resume = await readUpload("resume", pdf);
  assert.equal(resume.format, "pdf");
  assert.deepEqual(Buffer.from(resume.bytes), Buffer.from(pdf), "the PDF is kept as uploaded");
  assert.match(resume.text, /Senior Designer at Northwind/);
  assert.equal(resume.kept, null);
});

// ---------------------------------------------------------------------------
// files.mjs: the LinkedIn export keeps only its profile tables
// ---------------------------------------------------------------------------

test("a LinkedIn export keeps only the profile's own tables; messages, connections and the rest are never stored", async () => {
  for (const store of [false, true]) {
    // Folder prefixes and letter case do not matter.
    const zip = makeZip({ ...LINKEDIN_EXPORT, "Basic_LinkedInDataExport/skills.CSV": "Name\nResearch\n" }, { store });
    for (const s of ["PRIVATE-MESSAGE", "PRIVATE-CONNECTION"]) assert.equal(store ? holds(zip, s) : true, true);
    const out = await readUpload("linkedin", zip);
    assert.equal(out.format, "linkedin-text", "what is stored is text, not the zip");
    assert.deepEqual(out.kept, ["Profile.csv", "Positions.csv", "Education.csv", "Skills.csv"], "the kept files, in the allowlist's order");
    assert.equal(Buffer.from(out.bytes).toString("utf8"), out.text, "the stored bytes are the kept text and nothing else");
    assert.notEqual(sniffFormat(out.bytes), "zip");
    for (const secret of LINKEDIN_PRIVATE) {
      assert.ok(!out.text.includes(secret), `the kept text does not hold ${secret}`);
      assert.ok(!holds(out.bytes, secret), `the stored bytes do not hold ${secret}`);
      assert.ok(!JSON.stringify(out.kept).includes(secret));
    }
    assert.match(out.text, /## Profile\.csv\nFirst Name,Last Name,Maiden Name,Headline,Summary,Industry,Geo Location,Twitter Handles,Websites\nAda,Okafor,,Product designer who codes/);
    assert.match(out.text, /## Positions\.csv\nCompany Name,Title[^]*Northwind,Senior Designer/);
    assert.match(out.text, /## Skills\.csv/);
  }
});

test("a LinkedIn export: email addresses and phone numbers in the owner's own text are taken out, and the rest of it stays", async () => {
  const zip = await readUpload("linkedin", makeZip(LINKEDIN_CONTACTS_EXPORT));
  const csv = await readUpload("linkedin", new TextEncoder().encode(LINKEDIN_CONTACTS_EXPORT["Profile.csv"]));
  for (const out of [zip, csv]) {
    for (const contact of LINKEDIN_CONTACTS) assert.ok(!out.text.includes(contact) && !holds(out.bytes, contact), `${contact} is not kept`);
    assert.ok(out.text.includes('Ada,Okafor,Designer - [email address],"I design, and build.\nWrite to [email address] or call [phone number].",Design,[PORTFOLIO:https://ada.example/work]'), out.text);
  }
  assert.ok(zip.text.includes('Northwind,Senior Designer,"Led ""checkout"", grew sales 40%. Team line [phone number], [email address]",Leeds,Jan 2019,Mar 2022'), zip.text);
  assert.ok(zip.text.includes("https://atlas.example/2019/12345678,2019,"), "web addresses and dates are left alone");
  assert.ok(zip.text.includes("Jan 2020,,5551234567"), "a certificate's number is not a phone number");
});

test("a LinkedIn export: posts, and other people's recommendations and endorsements, are not kept", async () => {
  const out = await readUpload("linkedin", makeZip(LINKEDIN_CONTACTS_EXPORT));
  assert.deepEqual(out.kept, ["Profile.csv", "Positions.csv", "Education.csv", "Skills.csv", "Certifications.csv", "Projects.csv"]);
  for (const other of LINKEDIN_OTHERS) assert.ok(!out.text.includes(other), `${other} is not kept`);
});

test("the private files of an export are not even unpacked", async () => {
  const asked = [];
  const zip = makeZip(LINKEDIN_EXPORT);
  const files = await readZip(zip, (name) => {
    asked.push(name);
    return name === "Skills.csv";
  });
  assert.deepEqual([...files.keys()], ["Skills.csv"]);
  assert.ok(asked.includes("messages.csv") && asked.includes("Job Applications.csv"), "every entry is offered by its base name only");
  // A private entry whose data is garbage never fails the read: it was never inflated.
  const broken = Buffer.from(makeZip({ "messages.csv": "x".repeat(4000), ...LINKEDIN_EXPORT }));
  broken.fill(0xff, 60, 70);
  assert.deepEqual((await linkedinExportKept(new Uint8Array(broken))).kept, ["Profile.csv", "Positions.csv", "Education.csv", "Skills.csv"]);
});

test("the allowlist is the twelve profile tables, and nothing private is on it", () => {
  assert.deepEqual([...LINKEDIN_TABLES].sort(), [
    "Certifications.csv", "Courses.csv", "Education.csv", "Honors.csv", "Languages.csv", "Positions.csv", "Profile Summary.csv",
    "Profile.csv", "Projects.csv", "Publications.csv", "Skills.csv", "Volunteering.csv",
  ]);
});

test("Profile.csv alone: the address, birth date, zip code and messenger columns are dropped", async () => {
  const kept = profileCsvKept(LINKEDIN_EXPORT["Profile.csv"]);
  assert.equal(kept.split("\n")[0], "First Name,Last Name,Maiden Name,Headline,Summary,Industry,Geo Location,Twitter Handles,Websites");
  for (const secret of ["Canal Street", "1994", "LS1 4AB", "ada.private", "Address", "Birth Date", "Zip Code", "Instant Messengers"]) assert.ok(!kept.includes(secret), secret);
  assert.match(kept, /"I design and build, end to end\."/, "a field with a comma stays quoted");
  const out = await readUpload("linkedin", new TextEncoder().encode(LINKEDIN_EXPORT["Profile.csv"]));
  assert.deepEqual([out.format, out.kept], ["linkedin-text", ["Profile.csv"]]);
  assert.ok(!out.text.includes("Canal Street"));
});

test("a zip or CSV that is not LinkedIn's is refused, and nothing of it is kept", async () => {
  await fails(() => readUpload("linkedin", makeZip({ "messages.csv": LINKEDIN_EXPORT["messages.csv"], "Connections.csv": LINKEDIN_EXPORT["Connections.csv"] })), "not_linkedin");
  await fails(() => readUpload("linkedin", makeZip({ "holiday.txt": "sun" })), "not_linkedin");
  await fails(() => readUpload("linkedin", new TextEncoder().encode(LINKEDIN_EXPORT["Connections.csv"])), "not_linkedin");
  const cut = makeZip(LINKEDIN_EXPORT).subarray(0, 200);
  await fails(() => readUpload("linkedin", cut), "bad_zip");
});

test("a kept file name is its last part, in plain characters", () => {
  assert.equal(cleanFileName("C:\\Users\\ada\\Ada Okafor CV.pdf", "pdf"), "Ada Okafor CV.pdf");
  assert.equal(cleanFileName('../../etc/pass"wd', "pdf"), "passwd");
  assert.equal(cleanFileName("", "linkedin-text"), "file.txt");
});

// ---------------------------------------------------------------------------
// store.mjs
// ---------------------------------------------------------------------------

const ADA = { raterId: "gh:501", login: "Ada-Okafor" };
const SAM = { raterId: "gh:502", login: "sam" };
const KEY = (n) => `private/presence/test/${String(n).padStart(43, "k")}`;
const ID = (n) => String(n).padStart(22, "i");

test("a profile is made on first use: private, the GitHub avatar, the login as its name; only GitHub accounts have one", async () => {
  const db = await freshDb();
  const p = await ensureProfile(db, ADA);
  assert.deepEqual(
    [p.login, p.handle, p.displayName, p.headline, p.photoSource, p.visibility, p.links, p.publicScore, p.linkedinGoal, p.targetRoles],
    ["Ada-Okafor", "ada-okafor", "Ada-Okafor", "", "github", "private", [], false, null, []]
  );
  assert.deepEqual(await ensureProfile(db, ADA), p, "the second visit changes nothing");
  assert.equal(isGithubAccount("em:Abcdefghijklmnop"), false);
  await assert.rejects(() => ensureProfile(db, { raterId: "em:Abcdefghijklmnop", login: "a@example.com" }));
  await assert.rejects(() => ensureProfile(db, { raterId: "gh:9", login: "not a login" }));
});

test("a renamed GitHub login is followed, and a handle someone renamed away from goes to its new holder", async () => {
  const db = await freshDb();
  await ensureProfile(db, ADA);
  await updateProfile(db, ADA.raterId, { visibility: "public" });
  // Ada renames on GitHub; later Sam takes her old login.
  await ensureProfile(db, { raterId: ADA.raterId, login: "ada-new" });
  assert.equal((await profileByHandle(db, "ADA-NEW")).raterId, ADA.raterId);
  assert.equal(await profileByHandle(db, "ada-okafor"), null);
  // The other order: Sam signs in with a login whose old holder has not been back since.
  await ensureProfile(db, { raterId: SAM.raterId, login: "ada-new" });
  assert.equal((await profileByHandle(db, "ada-new")).raterId, SAM.raterId, "the address belongs to the login's holder now");
  assert.equal((await getProfile(db, ADA.raterId)).handle, "~gh:501", "the old holder has no address until they return");
  assert.equal(await profileByHandle(db, "~gh:501"), null, "which is not one anyone can open");
});

test("a change is saved and read back", async () => {
  const db = await freshDb();
  await ensureProfile(db, ADA);
  const { patch } = cleanPatch({ displayName: "Ada Okafor", headline: "Product designer who codes", links: ["ada.dev", "linkedin.com/in/ada"], linkedinGoal: "full_time", targetRoles: ["Design engineer"] }, ADA);
  const p = await updateProfile(db, ADA.raterId, patch);
  assert.deepEqual([p.displayName, p.headline, p.links.map((l) => l.kind), p.linkedinGoal, p.targetRoles], ["Ada Okafor", "Product designer who codes", ["site", "linkedin"], "full_time", ["Design engineer"]]);
  // A column a patch must never carry is ignored even if it got this far.
  await updateProfile(db, ADA.raterId, { handle: "root", rater_id: "gh:1" });
  assert.equal((await getProfile(db, ADA.raterId)).handle, "ada-okafor");
});

test("deleting an account ends its running audit before its files are listed, so a capture that finishes then keeps none", async () => {
  const db = await freshDb();
  const id = "a".repeat(22);
  const shot = `private/presence/test/audits/${id}/site.html`;
  const at = new Date().toISOString();
  for (const [audit, rater] of [[id, ADA.raterId], ["b".repeat(22), "gh:502"]]) {
    await db.execute({ sql: "INSERT INTO presence_audits (id, rater_id, status, capture, created_at) VALUES (?, ?, 'running', ?, ?)", args: [audit, rater, JSON.stringify({ status: "waiting" }), at] });
  }
  // As scripts/presence-capture.mjs hands its files over: refused, it deletes them itself.
  const handOver = async () =>
    (
      await db.execute({
        sql: "UPDATE presence_audits SET capture = ? WHERE id = ? AND status IN ('queued', 'running') AND json_extract(capture, '$.status') = 'waiting'",
        args: [JSON.stringify({ status: "ready", manifest: { keys: [shot] } }), id],
      })
    ).rowsAffected;
  assert.deepEqual(await closeObjectKeys(db, ADA.raterId), []);
  assert.equal(await handOver(), 0, "after the list was made, nothing more is taken in");
  const running = (await db.execute("SELECT rater_id FROM presence_audits WHERE status = 'running'")).rows.map((r) => r.rater_id);
  assert.deepEqual(running, ["gh:502"], "nobody else's audit is touched");

  // One that got in just before is on the list.
  await db.execute({ sql: "UPDATE presence_audits SET status = 'running' WHERE id = ?", args: [id] });
  assert.equal(await handOver(), 1);
  assert.deepEqual(await closeObjectKeys(db, ADA.raterId), [shot]);
});

test("if deleting an account fails after its audit was ended, no email goes out and nothing of the audit's working data is left", async () => {
  const db = await freshDb();
  const [running, ended, other] = ["a".repeat(22), "b".repeat(22), "c".repeat(22)];
  const at = new Date().toISOString();
  for (const [id, rater, status] of [[running, ADA.raterId, "running"], [ended, ADA.raterId, "done"], [other, "gh:502", "running"]]) {
    await db.execute({
      sql: "INSERT INTO presence_audits (id, rater_id, status, stage, state, notify_email, created_at, heartbeat_at) VALUES (?, ?, ?, 'resume', '{\"quote\":\"from the resume\"}', 'tell-me@example.com', ?, ?)",
      args: [id, rater, status, at, at],
    });
    await db.execute({ sql: "INSERT INTO presence_audit_steps (audit_id, seq, step) VALUES (?, 0, '{}')", args: [id] });
  }
  await closeObjectKeys(db, ADA.raterId);
  // The delete itself fails here, so the rows stay.
  const row = async (id) => ({ ...(await db.execute({ sql: "SELECT status, stage, state, notify_email FROM presence_audits WHERE id = ?", args: [id] })).rows[0] });
  assert.deepEqual(await row(running), { status: "failed", stage: null, state: null, notify_email: null });
  assert.equal((await row(ended)).notify_email, null, "also the address of one whose email had not gone out yet");
  assert.deepEqual((await db.execute("SELECT audit_id FROM presence_audit_steps")).rows.map((r) => r.audit_id), [other]);

  const sent = [];
  const ctx = { db, store: null, siteUrl: "https://site.example", gate: { send: async (m) => (sent.push(m), { sent: true }) } };
  for (const id of [running, ended]) await afterEnd(ctx, id);
  await sweepAudits(ctx);
  assert.deepEqual(sent, []);
  assert.equal((await row(other)).notify_email, "tell-me@example.com", "nobody else's is touched");
});

test("one file per slot: a new one replaces the old and hands back its key; a photo upload becomes the photo in use", async () => {
  const db = await freshDb();
  await ensureProfile(db, ADA);
  assert.deepEqual(await putFile(db, { id: ID(1), raterId: ADA.raterId, slot: "photo", format: "jpeg", objectKey: KEY(1), name: "photo.jpg", bytes: 10 }), { stored: true, replaced: null });
  assert.equal((await getProfile(db, ADA.raterId)).photoSource, "upload");
  assert.deepEqual(await putFile(db, { id: ID(2), raterId: ADA.raterId, slot: "photo", format: "png", objectKey: KEY(2), name: "photo.png", bytes: 12 }), { stored: true, replaced: KEY(1) }, "the replaced file's key, to delete");
  assert.equal(await fileById(db, ID(1)), null);
  await putFile(db, { id: ID(3), raterId: ADA.raterId, slot: "linkedin", format: "linkedin-text", objectKey: KEY(3), name: "export.zip", bytes: 40, text: "## Profile.csv\nAda", kept: ["Profile.csv", "Skills.csv"] });
  const files = await filesOf(db, ADA.raterId);
  assert.deepEqual([files.photo.id, files.linkedin.kept, files.linkedin.textChars, files.resume], [ID(2), ["Profile.csv", "Skills.csv"], 18, null]);
  assert.equal(await fileText(db, ADA.raterId, "linkedin"), "## Profile.csv\nAda");
  assert.deepEqual((await presenceObjectKeys(db, ADA.raterId)).sort(), [KEY(2), KEY(3)]);

  const view = ownerView(await getProfile(db, ADA.raterId), files);
  assert.deepEqual([view.photo.source, view.photo.url, view.linkedin.kept, view.linkedin.url], ["upload", `/api/presence/files/${ID(2)}`, ["Profile.csv", "Skills.csv"], `/api/presence/files/${ID(3)}`]);
  assert.ok(!JSON.stringify(view).includes("private/presence"), "a bucket key never reaches the page");

  assert.equal(await removeFile(db, SAM.raterId, ID(2)), null, "someone else cannot remove it");
  assert.equal(await removeFile(db, ADA.raterId, ID(2)), KEY(2));
  assert.equal((await getProfile(db, ADA.raterId)).photoSource, "github", "without the upload the GitHub avatar is back in use");
  assert.equal(await fileById(db, "../../etc/passwd"), null);
});

// ---------------------------------------------------------------------------
// No file in the bucket that nothing knows of (deletes.mjs, store.mjs saveUpload)
// ---------------------------------------------------------------------------

const MIN = 60_000;
/** When the hourly task may delete a file written down now. */
const later = () => Date.now() + LEAVE_ALONE_MS + MIN;

/** A profile, a bucket in memory, and an upload and a removal as their routes do them. `cut` ends a request at that step. */
async function withBucket() {
  const db = await freshDb();
  await ensureProfile(db, ADA);
  const bucket = new Set();
  const store = { put: async (key) => void bucket.add(key), delete: async (keys) => keys.forEach((k) => bucket.delete(k)) };
  const cutOff = async () => {
    throw new Error("cut off");
  };
  const upload = (n, { slot = "resume", put = store.put, cut = false, on = db } = {}) =>
    saveUpload({ db: on, put, discard: cut ? cutOff : (keys) => deleteOrRemember(db, store, keys) }, { id: ID(n), raterId: ADA.raterId, slot, format: slot === "photo" ? "jpeg" : "pdf", objectKey: KEY(n), name: "file", text: String(n) }, new Uint8Array([n]), "application/octet-stream");
  return {
    db,
    store,
    upload,
    remove: async (n) => deleteOrRemember(db, store, [await removeFile(db, ADA.raterId, ID(n))]),
    inBucket: () => [...bucket].sort(),
    waiting: async () => (await db.execute("SELECT object_key FROM presence_file_deletes ORDER BY object_key")).rows.map((r) => String(r.object_key)),
  };
}

test("an upload, one that replaces it and a removal leave the files on record in the bucket, and nothing written down", async () => {
  const { upload, remove, inBucket, waiting } = await withBucket();
  assert.equal((await upload(1)).raterId, ADA.raterId);
  assert.deepEqual([inBucket(), await waiting()], [[KEY(1)], []]);
  await upload(2);
  assert.deepEqual([inBucket(), await waiting()], [[KEY(2)], []]);
  assert.equal(await remove(2), null);
  assert.deepEqual([inBucket(), await waiting()], [[], []]);
});

test("a removal cut off once the record is gone: the file is written down, and the hourly task deletes it", async () => {
  const { db, store, upload, inBucket, waiting } = await withBucket();
  await upload(1);
  assert.equal(await removeFile(db, ADA.raterId, ID(1)), KEY(1));
  // The request ends here.
  assert.deepEqual([inBucket(), await waiting()], [[KEY(1)], [KEY(1)]]);
  assert.equal(await retryDeletes(db, store, { now: later() }), 1);
  assert.deepEqual([inBucket(), await waiting()], [[], []]);
});

test("an upload cut off once it has its record: the file it replaced is written down, and the hourly task deletes that one alone", async () => {
  const { db, store, upload, inBucket, waiting } = await withBucket();
  await upload(1);
  await assert.rejects(upload(2, { cut: true }), /cut off/);
  assert.deepEqual([inBucket(), await waiting()], [[KEY(1), KEY(2)], [KEY(1)]]);
  assert.equal(await retryDeletes(db, store, { now: later() }), 1);
  assert.deepEqual([inBucket(), await waiting()], [[KEY(2)], []]);
  assert.equal((await filesOf(db, ADA.raterId)).resume.objectKey, KEY(2));
});

test("an upload cut off before it has a record: the file is written down, the old one stays in place, and the hourly task deletes the new one", async () => {
  const { db, store, upload, inBucket, waiting } = await withBucket();
  await upload(1);
  // Stored, then the Worker dies; and the database going away instead of it comes to the same.
  await assert.rejects(upload(2, { put: async (key) => (await store.put(key), assert.fail("the Worker died")) }), /the Worker died/);
  await assert.rejects(upload(3, { on: { execute: (q) => db.execute(q), batch: async () => assert.fail("no database") } }), /no database/);
  assert.deepEqual([inBucket(), await waiting()], [[KEY(1), KEY(2), KEY(3)], [KEY(2), KEY(3)]]);
  assert.equal(await retryDeletes(db, store, { now: later() }), 2);
  assert.deepEqual([inBucket(), await waiting()], [[KEY(1)], []]);
  assert.equal((await filesOf(db, ADA.raterId)).resume.objectKey, KEY(1));
});

test("an upload whose record was written as the connection broke keeps its file", async () => {
  const { db, store, upload, inBucket, waiting } = await withBucket();
  await assert.rejects(upload(1, { on: { execute: (q) => db.execute(q), batch: async (...x) => (await db.batch(...x), assert.fail("the connection broke")) } }), /the connection broke/);
  assert.equal(await retryDeletes(db, store, { now: later() }), 0);
  assert.deepEqual([inBucket(), await waiting(), (await filesOf(db, ADA.raterId)).resume.objectKey], [[KEY(1)], [], KEY(1)]);
});

test("the hourly task leaves an upload in progress alone, and one it did take on never becomes a profile's file", async () => {
  const { db, store, upload, inBucket, waiting } = await withBucket();
  /** The bucket's put, with the hourly task running before and after it. */
  const during = (now) => async (key) => {
    await retryDeletes(db, store, { now });
    await store.put(key);
    await retryDeletes(db, store, { now });
  };
  await upload(1, { put: during(Date.now() + LEAVE_ALONE_MS - MIN) });
  assert.deepEqual([inBucket(), await waiting(), (await filesOf(db, ADA.raterId)).resume.objectKey], [[KEY(1)], [], KEY(1)]);

  // An upload that hung for longer than any can: its file is gone or about to be, so it is refused and the old one stays.
  await assert.rejects(upload(2, { put: during(later()) }), /took too long/);
  assert.deepEqual([inBucket(), await waiting(), (await filesOf(db, ADA.raterId)).resume.objectKey], [[KEY(1)], [], KEY(1)]);
  const down = { delete: async () => assert.fail("the bucket is down") };
  await assert.rejects(upload(3, { slot: "photo", put: async (key) => (await store.put(key), assert.rejects(retryDeletes(db, down, { now: later() }), /the bucket is down/)) }), /took too long/);
  const { photoSource } = await getProfile(db, ADA.raterId);
  assert.deepEqual([inBucket(), await waiting(), photoSource, (await filesOf(db, ADA.raterId)).photo], [[KEY(1)], [], "github", null]);
});

test("the hourly task never deletes a file a profile still names, however old the note", async () => {
  const { db, store, upload, remove, inBucket } = await withBucket();
  await upload(1);
  await db.execute({ sql: "INSERT INTO presence_file_deletes (object_key, added_at) VALUES (?, '2026-01-01T00:00:00.000Z')", args: [KEY(1)] });
  assert.equal(await retryDeletes(db, store), 0);
  assert.deepEqual(inBucket(), [KEY(1)]);
  await remove(1);
  assert.deepEqual(inBucket(), []);
});

test("how long a file is left alone is more than twice what a capture job may take", () => {
  const workflow = fs.readFileSync(".github/workflows/presence-capture.yml", "utf8");
  const minutes = [...workflow.matchAll(/^\s+timeout-minutes: (\d+)$/gm)].map((m) => Number(m[1]));
  assert.ok(minutes.length > 0);
  assert.ok(LEAVE_ALONE_MS > 2 * Math.max(...minutes) * MIN, `${minutes} minutes`);
});

test("two uploads to one slot at once leave exactly one file, the one on record, and nothing written down", async () => {
  const { db, store, upload, inBucket, waiting } = await withBucket();
  await upload(1);
  // Both are in the bucket before either gets its record.
  let stored = 0;
  let bothStored;
  const both = new Promise((r) => (bothStored = r));
  const put = async (key) => {
    await store.put(key);
    if (++stored === 2) bothStored();
    await both;
  };
  await Promise.all([upload(2, { put }), upload(3, { put })]);
  assert.deepEqual([inBucket(), await waiting()], [[(await filesOf(db, ADA.raterId)).resume.objectKey], []]);
  assert.notEqual(inBucket()[0], KEY(1));
});

test("removing a photo that was just replaced touches nothing: the new one stays in use", async () => {
  const { db, upload, remove, inBucket } = await withBucket();
  await upload(1, { slot: "photo" });
  await upload(2, { slot: "photo" });
  assert.equal(await remove(1), null);
  assert.deepEqual([inBucket(), (await getProfile(db, ADA.raterId)).photoSource], [[KEY(2)], "upload"]);
});

test("a delete the bucket refuses is finished later: a file removed, and one replaced", async () => {
  const { db, store, upload, inBucket, waiting } = await withBucket();
  await upload(1);
  await upload(2, { slot: "photo" });
  const down = { delete: async () => assert.fail("the bucket is down") };
  assert.match((await deleteOrRemember(db, down, [await removeFile(db, ADA.raterId, ID(1))])).message, /the bucket is down/);
  const replacing = { id: ID(3), raterId: ADA.raterId, slot: "photo", format: "jpeg", objectKey: KEY(3), name: "me.jpg" };
  assert.ok(await saveUpload({ db, put: store.put, discard: (keys) => deleteOrRemember(db, down, keys) }, replacing, new Uint8Array([3]), "image/jpeg"), "the person's upload went through");
  assert.deepEqual([inBucket(), await waiting()], [[KEY(1), KEY(2), KEY(3)], [KEY(1), KEY(2)]]);
  await assert.rejects(retryDeletes(db, down, { now: later() }), /2 files.*the bucket is down/);
  assert.deepEqual(await waiting(), [KEY(1), KEY(2)]);
  assert.equal(await retryDeletes(db, store, { now: later() }), 2);
  assert.deepEqual([inBucket(), await waiting()], [[KEY(3)], []]);
});

test("an upload whose account is deleted while it is stored is not kept, and leaves nothing behind", async () => {
  const { db, store, upload, inBucket, waiting } = await withBucket();
  assert.equal(await upload(1, { put: async (key) => (await store.put(key), await deleteAccount(db, ADA.raterId)) }), null);
  assert.deepEqual([inBucket(), await waiting()], [[], []]);
});

test("an upload that finishes after its account was deleted leaves no record, and none to come back with a new sign-up", async () => {
  const db = await freshDb();
  await ensureProfile(db, ADA);
  await deleteAccount(db, ADA.raterId);
  const late = { id: ID(1), raterId: ADA.raterId, slot: "resume", format: "pdf", objectKey: KEY(1), name: "cv.pdf", bytes: 10, text: "PRIVATE RESUME" };
  const out = await putFile(db, late);
  await ensureProfile(db, ADA);
  assert.equal((await filesOf(db, ADA.raterId)).resume, null);
  assert.equal(await fileText(db, ADA.raterId, "resume"), null);
  assert.deepEqual(out, { stored: false, replaced: null });
});

test("an upload stored after its account's files were listed, and before the account goes, is written down for deletion", async () => {
  const db = await freshDb();
  await ensureProfile(db, ADA);
  await putFile(db, { id: ID(1), raterId: ADA.raterId, slot: "resume", format: "pdf", objectKey: KEY(1), name: "cv.pdf", bytes: 10, text: "one" });
  const listed = await closeObjectKeys(db, ADA.raterId);
  await putFile(db, { id: ID(2), raterId: ADA.raterId, slot: "photo", format: "jpeg", objectKey: KEY(2), name: "photo.jpg", bytes: 10 });
  await deleteAccount(db, ADA.raterId);
  const inBucket = new Set([KEY(1), KEY(2)]);
  const store = { delete: async (keys) => keys.forEach((k) => inBucket.delete(k)) };
  assert.equal(await deleteClosedObjects(db, store, listed), null);
  assert.deepEqual([...inBucket], [KEY(2)], "the caller only knows what was listed");
  assert.equal(await retryDeletes(db, store, { now: later() }), 1);
  assert.deepEqual([...inBucket], []);
});

test("who may read a file: its owner always; anyone else only the photo in use on a public profile", async () => {
  const db = await freshDb();
  await ensureProfile(db, ADA);
  await putFile(db, { id: ID(1), raterId: ADA.raterId, slot: "photo", format: "jpeg", objectKey: KEY(1), name: "photo.jpg", bytes: 10 });
  await putFile(db, { id: ID(2), raterId: ADA.raterId, slot: "resume", format: "pdf", objectKey: KEY(2), name: "cv.pdf", bytes: 10, text: "cv" });
  await putFile(db, { id: ID(3), raterId: ADA.raterId, slot: "linkedin", format: "linkedin-text", objectKey: KEY(3), name: "export.zip", bytes: 10, text: "x", kept: ["Profile.csv"] });
  const { photo, resume, linkedin } = await filesOf(db, ADA.raterId);
  const may = async (file, viewerId) => mayReadFile({ file, profile: await getProfile(db, ADA.raterId), viewerId });

  // Private (the default): the owner only.
  for (const file of [photo, resume, linkedin]) {
    assert.equal(await may(file, ADA.raterId), true);
    assert.equal(await may(file, SAM.raterId), false, `private ${file.slot}: not another account`);
    assert.equal(await may(file, null), false, `private ${file.slot}: not a signed-out visitor`);
  }
  assert.equal(publicView(await getProfile(db, ADA.raterId), await filesOf(db, ADA.raterId)), null, "a private profile has no public view");

  // Public: the photo in use, and nothing else.
  await updateProfile(db, ADA.raterId, { visibility: "public", headline: "Product designer who codes", linkedin_goal: "contract", target_roles: JSON.stringify(["Design engineer"]) });
  assert.equal(await may(photo, null), true);
  assert.equal(await may(photo, SAM.raterId), true);
  for (const file of [resume, linkedin]) {
    assert.equal(await may(file, null), false, `public profile, ${file.slot}: still the owner's alone`);
    assert.equal(await may(file, SAM.raterId), false);
    assert.equal(await may(file, ADA.raterId), true);
  }
  const pub = publicView(await getProfile(db, ADA.raterId), await filesOf(db, ADA.raterId));
  assert.deepEqual(Object.keys(pub).sort(), ["displayName", "handle", "headline", "links", "login", "photo"], "no documents, goals or roles");
  assert.deepEqual(pub.photo, { source: "upload", url: `/api/presence/files/${ID(1)}` });

  // Public, but the owner went back to the GitHub avatar: the upload is theirs alone again.
  await updateProfile(db, ADA.raterId, { photo_source: "github" });
  assert.equal(await may(photo, null), false);
  assert.match(publicView(await getProfile(db, ADA.raterId), await filesOf(db, ADA.raterId)).photo.url, /^https:\/\/avatars\.githubusercontent\.com\/u\/501\?/);

  // A file is never read against someone else's profile.
  await ensureProfile(db, SAM);
  await updateProfile(db, SAM.raterId, { visibility: "public", photo_source: "upload" });
  assert.equal(mayReadFile({ file: photo, profile: await getProfile(db, SAM.raterId), viewerId: null }), false);
  assert.equal(mayReadFile({ file: null, profile: await getProfile(db, SAM.raterId), viewerId: SAM.raterId }), false);
});

test("a file the bucket would not delete is remembered, and deleted once the bucket is back", async () => {
  const db = await freshDb();
  const inBucket = new Set([KEY(1), KEY(2), KEY(3)]);
  let down = true;
  const store = {
    delete: async (keys) => {
      if (down) throw new Error("the bucket is down");
      for (const k of keys) inBucket.delete(k);
    },
  };
  const waiting = async () => (await db.execute("SELECT object_key, tries FROM presence_file_deletes ORDER BY object_key")).rows.map((r) => [r.object_key, Number(r.tries)]);

  assert.match((await deleteOrRemember(db, store, [KEY(1), null, "somewhere/else"])).message, /bucket is down/);
  assert.match((await deleteOrRemember(db, null, [KEY(2)])).message, /no bucket/, "no bucket to ask is a failure too");
  await deleteOrRemember(db, store, [KEY(1)]);
  assert.deepEqual(await waiting(), [[KEY(1), 0], [KEY(2), 0]], "once each, and only presence's own files");

  assert.equal(await retryDeletes(db, store), 0, "not while whoever wrote it down may still be storing it");
  await assert.rejects(() => retryDeletes(db, store, { now: later() }), /2 files.*bucket is down/, "a retry that fails is an error, so the hourly job reports it");
  assert.deepEqual(await waiting(), [[KEY(1), 1], [KEY(2), 1]]);

  down = false;
  assert.equal(await retryDeletes(db, store, { now: later() }), 2);
  assert.deepEqual([await waiting(), [...inBucket]], [[], [KEY(3)]]);
  assert.equal(await retryDeletes(db, null, { now: later() }), 0, "nothing is waiting, so no bucket is needed");
  assert.equal(await deleteOrRemember(db, store, [KEY(3)]), null);
  assert.deepEqual([await waiting(), [...inBucket]], [[], []]);
});

test("uploads are counted per day and capped", async () => {
  const db = await freshDb();
  for (const who of [ADA, SAM]) await ensureProfile(db, who);
  const day1 = Date.UTC(2026, 11, 16, 10);
  for (let i = 0; i < UPLOADS_PER_DAY; i++) assert.equal(await countUpload(db, ADA.raterId, { now: day1 }), true);
  assert.equal(await countUpload(db, ADA.raterId, { now: day1 }), false, "one past the cap");
  assert.equal(await countUpload(db, SAM.raterId, { now: day1 }), true, "another account has its own count");
  assert.equal(await countUpload(db, ADA.raterId, { now: day1 + 24 * 3600 * 1000 }), true, "a new day starts again");
  assert.equal(Number((await db.execute({ sql: "SELECT COUNT(*) AS n FROM presence_upload_days WHERE rater_id = ?", args: [ADA.raterId] })).rows[0].n), 1, "yesterday's row is gone");
});

test("deleting an account removes its profile and file records, and its download includes them", async () => {
  const db = await freshDb();
  for (const who of [ADA, SAM]) {
    await ensureProfile(db, who);
    await putFile(db, { id: ID(who.raterId.slice(3)), raterId: who.raterId, slot: "resume", format: "pdf", objectKey: KEY(who.raterId.slice(3)), name: "cv.pdf", bytes: 10, text: "cv" });
    await countUpload(db, who.raterId);
  }
  const data = await accountData(db, ADA.raterId);
  assert.equal(data.tables.presence_profiles.length, 1);
  assert.equal(data.tables.presence_files.length, 1);
  await deleteAccount(db, ADA.raterId);
  for (const table of ["presence_profiles", "presence_files", "presence_upload_days"]) {
    const rows = (await db.execute(`SELECT rater_id FROM ${table}`)).rows.map((r) => r.rater_id);
    assert.deepEqual(rows, [SAM.raterId], `${table}: only the other account's row is left`);
  }
});

test("an upload running while its account is deleted leaves no record at all, not even the day's count", async () => {
  const db = await freshDb();
  await ensureProfile(db, ADA);
  // The upload has seen the profile; the deletion runs while the file is being read; then the upload goes on.
  const deleting = deleteAccount(db, ADA.raterId);
  const upload = (async () => {
    await deleting;
    await countUpload(db, ADA.raterId);
    return putFile(db, { id: ID(1), raterId: ADA.raterId, slot: "resume", format: "pdf", objectKey: KEY(1), name: "cv.pdf", bytes: 10, text: "PRIVATE" });
  })();
  const [, out] = await Promise.all([deleting, upload]);
  assert.deepEqual(out, { stored: false, replaced: null });
  for (const table of ["presence_profiles", "presence_files", "presence_upload_days"]) {
    assert.equal(Number((await db.execute(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n), 0, table);
  }
});

test("an upload stored at the same moment as its account is deleted leaves no record and no file, whichever goes first", async () => {
  for (const uploadFirst of [true, false]) {
    const db = await freshDb();
    await ensureProfile(db, ADA);
    const bucket = new Set([KEY(1)]);
    const store = { delete: async (keys) => keys.forEach((k) => bucket.delete(k)) };
    const listed = await closeObjectKeys(db, ADA.raterId);
    const upload = () => putFile(db, { id: ID(1), raterId: ADA.raterId, slot: "resume", format: "pdf", objectKey: KEY(1), name: "cv.pdf", bytes: 10, text: "cv" });
    const gone = () => deleteAccount(db, ADA.raterId);
    const both = uploadFirst ? [upload(), gone()] : [gone(), upload()];
    const out = (await Promise.all(both))[uploadFirst ? 0 : 1];
    // As the two routes do: the upload's deletes what it could not keep, the account's what it listed and what was written down.
    if (!out.stored) await store.delete([KEY(1)]);
    await deleteClosedObjects(db, store, listed);
    await retryDeletes(db, store, { now: later() });
    assert.deepEqual([...bucket], [], `upload first: ${uploadFirst}`);
    assert.equal((await filesOf(db, ADA.raterId)).resume, null);
  }
});

// ---------------------------------------------------------------------------
// Taking a public page down
// ---------------------------------------------------------------------------

test("a page taken down is closed to everyone, nothing else of the profile changes, and allowing it again brings it back", async () => {
  const db = await freshDb();
  await ensureProfile(db, ADA);
  await putFile(db, { id: ID(1), raterId: ADA.raterId, slot: "photo", format: "jpeg", objectKey: KEY(1), name: "photo.jpg", bytes: 10 });
  await updateProfile(db, ADA.raterId, { visibility: "public", photo_source: "upload" });
  const before = await getProfile(db, ADA.raterId);
  const photo = await fileById(db, ID(1));
  assert.equal(before.takenDown, null);

  await assert.rejects(() => takeDown(db, { raterId: ADA.raterId, reason: "", actor: "admin:owner" }));
  assert.equal(await takeDown(db, { raterId: "gh:999999", reason: "x", actor: "admin:owner" }), false);
  assert.equal(await allowAgain(db, { raterId: ADA.raterId, actor: "admin:owner" }), false, "not down yet");
  assert.equal(await takeDown(db, { raterId: ADA.raterId, reason: "Not your photo", actor: "admin:owner", now: Date.UTC(2026, 11, 24) }), true);

  const down = await profileByHandle(db, before.handle);
  assert.deepEqual({ ...down, takenDown: null }, before, "only the take down is new");
  assert.equal(down.takenDown, "Not your photo");
  assert.equal(publicView(down, await filesOf(db, ADA.raterId)), null);
  assert.equal(mayReadFile({ file: photo, profile: down, viewerId: null }), false);
  assert.equal(mayReadFile({ file: photo, profile: down, viewerId: ADA.raterId }), true, "still its owner's");
  assert.deepEqual((await listPublicPages(db)).map((p) => [p.raterId, p.down?.reason, p.down?.actor, p.down?.at]), [[ADA.raterId, "Not your photo", "admin:owner", "2026-12-24T00:00:00.000Z"]]);
  // It stays listed for the admin, and down, when its owner makes it private.
  await updateProfile(db, ADA.raterId, { visibility: "private" });
  assert.equal((await listPublicPages(db)).length, 1);
  await updateProfile(db, ADA.raterId, { visibility: "public" });

  assert.equal(await allowAgain(db, { raterId: ADA.raterId, actor: "admin:owner" }), true);
  assert.ok(publicView(await getProfile(db, ADA.raterId), await filesOf(db, ADA.raterId)));
  assert.equal((await listPublicPages(db))[0].down, null);
  const record = (await db.execute("SELECT action, reason, actor FROM presence_takedowns ORDER BY id")).rows.map((r) => [r.action, r.reason, r.actor]);
  assert.deepEqual(record, [["down", "Not your photo", "admin:owner"], ["allow", null, "admin:owner"]]);
});

test("the take down table is added to a database that already has profiles, and leaves them up", async () => {
  const db = await freshDb();
  await ensureProfile(db, ADA);
  await updateProfile(db, ADA.raterId, { visibility: "public" });
  await db.execute("DROP TABLE presence_takedowns");
  await migrate(db);
  const profile = await getProfile(db, ADA.raterId);
  assert.deepEqual([profile.visibility, profile.takenDown], ["public", null]);
});
