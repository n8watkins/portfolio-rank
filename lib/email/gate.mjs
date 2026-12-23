// The one email gate (owner decision 2026-11-10, "All email goes through one
// shared gate with hard caps"): the games' report links, sign-in links,
// owner alerts and, later, the newsletter all send through send() here,
// which counts every send in
// email_sends and refuses once a daily cap is reached. No bug or abuse can
// send unbounded email.
//
// Caps (EMAIL_CAPS, JSON over DEFAULT_EMAIL_CAPS), per Pacific day like the
// Gemini quota:
//   day           every email of every kind; kept under Cloudflare Email
//                 Service's beta daily sending limit for new accounts
//   perRecipient  emails to one address (anti-flood: nobody can be mailed
//                 more than this many times a day through the site)
//   perRecipientByKind  kinds with their own per-address cap, counted apart
//                 (sign-in links: 6 a day; owner mail: 20 a day)
//   perRecipientMonthByKind  kinds that may reach one address only so many
//                 times in 30 days (an audit's email goes to an address
//                 someone typed in, so a stranger's must not hear from it
//                 day after day)
//   kinds         per kind ("report-link", "owner-alert", "signin", ...)
//   reserve       per kind, part of `day` no other kind may use (owner
//                 alerts and sign-in links get theirs whoever else asks for
//                 email that day)
// A send that is refused or fails still counts, so a broken provider can't
// turn into a retry storm. At 80% of any cap the owner is alerted
// (emailCapConditions, hourly in worker/email-alerts.ts).
//
// The transport is Cloudflare Email Service: the Worker's send_email binding
// (SEND_EMAIL in wrangler.jsonc) from EMAIL_FROM, an address on n8builds.dev,
// which is onboarded for sending. Sign-in links go through the shared
// mailroom Worker instead (the MAILROOM service binding, app "portfoliorank"),
// which adds the account-wide caps, a reserved share of the day for sign-in
// and the suppression of addresses that bounced.
// Without the binding there
// is no transport and every send is refused as "no_transport". Test runs set
// EMAIL_TRANSPORT=outbox (honoured only with SITE_ENV "test") and the emails land in
// the email_outbox table instead.
//
// email_sends keeps no address: only a keyed hash, for the per-recipient cap.
import { Buffer } from "node:buffer";
import { createHmac } from "node:crypto";
import { testStandInsAllowed } from "../test-mode.mjs";
import { quotaDay } from "../../pipeline/quota-day.mjs";

export const DEFAULT_EMAIL_CAPS = {
  day: 300,
  perRecipient: 3,
  // Kinds with their own per-address cap, counted over that kind only: a
  // person asking for sign-in links shouldn't use up their report emails,
  // or the other way round (the sign-in route caps links per address too).
  // Owner mail (alerts, the newsletter's draft note, the Monday goals email)
  // all goes to one address, so it must not share the visitors' cap of 3: it
  // has its own generous daily ceiling instead, so a bug still can't flood him.
  perRecipientByKind: { signin: 6, "owner-alert": 20 },
  // The old visitor grader's "grade-report" kind and its reserve of 30 are
  // retired with it (owner, 2026-12-13).
  // "audit-ready" (lib/presence/audit/ending.mjs) has no reserve, and shares
  // the visitors' daily cap per address. The site starts at most 10 audits a day
  // (lib/presence/audit/budget.mjs); 20 leaves room for ones that failed for free.
  kinds: { "report-link": 40, "owner-alert": 20, signin: 200, "audit-ready": 20 },
  perRecipientMonthByKind: { "audit-ready": 6 },
  // Held back from the day's total for one kind: no other kind may use
  // these, so strangers asking for report links can't spend the day's
  // emails before owner alerts go out, and a busy day of report links never
  // locks people out of their accounts.
  reserve: { "owner-alert": 10, signin: 40 },
};

/**
 * The mailroom kind of each gate kind (mailroom deployments/n8builds/apps.ts, app "portfoliorank").
 * The mailroom refuses a kind its app does not list, and "audit-ready" is not listed: it goes
 * straight through send_email, as report links do.
 */
export const MAILROOM_KIND = { signin: "signin", "report-link": "report-link", "owner-alert": "owner-alert" };

/** @param {string | undefined} [raw] */
export function emailCaps(raw = globalThis.process?.env?.EMAIL_CAPS) {
  try {
    const over = raw ? JSON.parse(raw) : {};
    return {
      ...DEFAULT_EMAIL_CAPS,
      ...over,
      kinds: { ...DEFAULT_EMAIL_CAPS.kinds, ...(over.kinds ?? {}) },
      reserve: { ...DEFAULT_EMAIL_CAPS.reserve, ...(over.reserve ?? {}) },
      perRecipientByKind: { ...DEFAULT_EMAIL_CAPS.perRecipientByKind, ...(over.perRecipientByKind ?? {}) },
      perRecipientMonthByKind: { ...DEFAULT_EMAIL_CAPS.perRecipientMonthByKind, ...(over.perRecipientMonthByKind ?? {}) },
    };
  } catch {
    return DEFAULT_EMAIL_CAPS;
  }
}

/**
 * Whether one more `kind` email fits today, given today's sends per kind
 * ({ kind: n }): null, or the cap it would pass ("cap:day", "cap:kind";
 * "cap:day" also when it would eat into another kind's unused reserve).
 * @param {typeof DEFAULT_EMAIL_CAPS} caps
 * @param {string} kind
 * @param {Record<string, number>} sent
 */
export function capReason(caps, kind, sent) {
  const total = Object.values(sent).reduce((a, b) => a + b, 0);
  const heldForOthers = Object.entries(caps.reserve ?? {}).reduce((sum, [k, n]) => (k === kind ? sum : sum + Math.max(0, Number(n) - (sent[k] ?? 0))), 0);
  if (total + heldForOthers >= caps.day) return "cap:day";
  if ((sent[kind] ?? 0) >= (caps.kinds?.[kind] ?? caps.day)) return "cap:kind";
  return null;
}

/** A keyed hash of an address: the same address always gives the same hash, and the hash reveals nothing. */
export function addressHash(address, secret = globalThis.process?.env?.AUTH_SECRET ?? "") {
  return createHmac("sha256", String(secret)).update(`email\n${String(address).trim().toLowerCase()}`).digest("base64url").slice(0, 27);
}

/** A plausible single address, at most 254 characters, with no header-breaking characters. */
export function validEmail(raw) {
  const s = String(raw ?? "").trim();
  if (s.length < 6 || s.length > 254) return null;
  if (/[\s<>()[\],;:"\\]/.test(s)) return null;
  if (!/^[^@]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(s)) return null;
  return s;
}

/**
 * A file sent with an email, its content as plain text (a calendar invite,
 * say); the Cloudflare transport base64-encodes it for Email Service.
 * @typedef {{ filename: string, type: string, disposition: "attachment" | "inline", content: string }} EmailAttachment
 */

/**
 * The transport for this environment: the send_email binding (or, with
 * via "mailroom", the MAILROOM service binding), the test outbox, or null.
 * `env` is the Worker env (or process.env under next start).
 *
 * @param {any} env
 * @param {{ db?: any, via?: "send_email" | "mailroom" }} [options]
 * @returns {null | { name: string, send: (m: { to: string, subject: string, text: string, html?: string, kind?: string, key?: string, attachments?: EmailAttachment[] }) => Promise<void> }}
 */
export function emailTransport(env, { db, via = "send_email" } = {}) {
  const from = env?.EMAIL_FROM;
  if (env?.EMAIL_TRANSPORT === "outbox") {
    // Test runs only (lib/test-mode.mjs): anywhere else the setting is an error, never a quiet outbox.
    if (!testStandInsAllowed(env, { dev: false })) throw new Error("EMAIL_TRANSPORT=outbox is for test runs only");
    if (!db) return null;
    return {
      name: "outbox",
      async send({ to, subject, text, kind, attachments }) {
        // Attachments are listed after the text, with their content, so tests can read them.
        const files = (attachments ?? []).map((a) => `\n\n--- attachment ${a.filename} (${a.type}) ---\n${a.content}`).join("");
        await db.execute({
          sql: "INSERT INTO email_outbox (at, kind, to_addr, subject, text) VALUES (?, ?, ?, ?, ?)",
          args: [new Date().toISOString(), kind ?? "", to, subject, text + files],
        });
      },
    };
  }
  if (via === "mailroom") {
    const mailroom = env?.MAILROOM;
    if (!mailroom || typeof mailroom.send !== "function") return null;
    return {
      name: "mailroom",
      async send({ to, subject, text, html, kind, key }) {
        const res = await mailroom.send({ kind: MAILROOM_KIND[kind] ?? kind, to, subject, text, html: html ?? text, fromName: "PortfolioRank", ...(key ? { key } : {}) });
        if (!res?.ok) throw new Error(`mailroom refused: ${String(res?.code ?? "unknown")}`);
      },
    };
  }
  const binding = env?.SEND_EMAIL;
  if (!binding || typeof binding.send !== "function" || !from) return null;
  return {
    name: "cloudflare",
    async send({ to, subject, text, html, attachments }) {
      await binding.send({ to, from: { email: from, name: "PortfolioRank" }, subject, text, ...(html ? { html } : {}), ...(attachments?.length ? { attachments: attachments.map(toBinding) } : {}) });
    },
  };
}

// Email Service reads a string attachment as base64, so text content is encoded here.
const toBinding = (a) => ({ filename: a.filename, type: a.type, disposition: a.disposition, content: Buffer.from(String(a.content), "utf8").toString("base64") });

/**
 * The cap that one more `kind` email to this address would pass, or null.
 * @param {{ execute: Function }} client the database, or the transaction that reserves the send
 * @param {{ caps: any, kind: string, toHash: string, at: Date }} send
 */
async function capFor(client, { caps, kind, toHash, at }) {
  const rows = (
    await client.execute({
      sql: `SELECT kind, COUNT(*) AS n, SUM(CASE WHEN to_hash = ? THEN 1 ELSE 0 END) AS to_n
            FROM email_sends WHERE day = ? GROUP BY kind`,
      args: [toHash, quotaDay(at).day],
    })
  ).rows;
  const sent = Object.fromEntries(rows.map((r) => [String(r.kind), Number(r.n)]));
  const own = caps.perRecipientByKind?.[kind];
  const toN = own
    ? Number(rows.find((r) => String(r.kind) === kind)?.to_n ?? 0)
    : rows.filter((r) => !caps.perRecipientByKind?.[String(r.kind)]).reduce((sum, r) => sum + Number(r.to_n ?? 0), 0);
  const reason = capReason(caps, kind, sent) ?? (toN >= (own ?? caps.perRecipient) ? "cap:recipient" : null);
  const month = caps.perRecipientMonthByKind?.[kind];
  if (reason || month == null) return reason;
  // The log goes back 35 days (pipeline/retention.mjs), so these 30 are always in it.
  const since = quotaDay(new Date(at.getTime() - 30 * 86_400_000)).day;
  const r = await client.execute({ sql: "SELECT COUNT(*) AS n FROM email_sends WHERE to_hash = ? AND day > ? AND kind = ?", args: [toHash, since, kind] });
  return Number(r.rows[0]?.n ?? 0) >= month ? "cap:recipient" : null;
}

/**
 * The gate. send({ kind, to, subject, text, html }) returns
 * { sent: true } or { sent: false, reason } with reason one of
 * "cap:day", "cap:kind", "cap:recipient", "no_transport", "bad_address" or
 * "error: ...". It never throws for a refused or failed send.
 * check({ kind, to }) is what send would refuse with right now, or null; it
 * reserves nothing.
 *
 * @param {{ db: any, transport: null | { name: string, send: (m: { to: string, subject: string, text: string, html?: string, kind?: string, key?: string }) => Promise<void> }, caps?: typeof DEFAULT_EMAIL_CAPS, secret?: string, now?: () => Date, log?: (line: string) => void }} options
 */
export function createEmailGate({ db, transport, caps = emailCaps(), secret, now = () => new Date(), log = () => {} }) {
  return {
    get enabled() {
      return Boolean(transport);
    },
    /** @param {{ kind: string, to: string }} m */
    async check({ kind, to }) {
      const address = validEmail(to);
      if (!address) return "bad_address";
      if (!transport) return "no_transport";
      return capFor(db, { caps, kind, toHash: addressHash(address, secret), at: now() });
    },
    /** @param {{ kind: string, to: string, subject: string, text: string, html?: string, key?: string, attachments?: EmailAttachment[] }} m */
    async send({ kind, to, subject, text, html, key, attachments }) {
      const address = validEmail(to);
      if (!address) return { sent: false, reason: "bad_address" };
      if (!transport) return { sent: false, reason: "no_transport" };
      const at = now();
      const day = quotaDay(at).day;
      const toHash = addressHash(address, secret);
      // Reserve the send in one transaction, so concurrent sends can't pass a cap together.
      const tx = await db.transaction("write");
      let id;
      try {
        const reason = await capFor(tx, { caps, kind, toHash, at });
        if (reason) {
          await tx.rollback();
          log(`email gate: ${kind} refused (${reason})`);
          return { sent: false, reason };
        }
        id = Number(
          (
            await tx.execute({
              sql: "INSERT INTO email_sends (at, day, kind, to_hash, status) VALUES (?, ?, ?, ?, 'sending') RETURNING id",
              args: [at.toISOString(), day, kind, toHash],
            })
          ).rows[0].id
        );
        await tx.commit();
      } finally {
        tx.close();
      }
      try {
        await transport.send({ to: address, subject, text, html, kind, ...(key ? { key } : {}), ...(attachments?.length ? { attachments } : {}) });
        await db.execute({ sql: "UPDATE email_sends SET status = 'sent' WHERE id = ?", args: [id] });
        return { sent: true };
      } catch (e) {
        // Never the address or the body: the provider's error, cut short.
        const reason = `error: ${String(e?.message ?? e).replace(/[^\s@]+@[^\s@]+/g, "[email]").slice(0, 120)}`;
        await db.execute({ sql: "UPDATE email_sends SET status = 'failed', reason = ? WHERE id = ?", args: [reason, id] });
        log(`email gate: ${kind} failed (${reason})`);
        return { sent: false, reason };
      }
    },
  };
}

/** Alert key prefix for the email caps (pipeline/alerts.mjs reconcileAlerts scope). */
export const EMAIL_CAP_ALERT = "email-cap:";
export const isEmailCapAlert = (key) => String(key).startsWith(EMAIL_CAP_ALERT);
/** The share of a cap that alerts the owner. */
export const EMAIL_ALERT_AT = 0.8;

/**
 * Owner alerts for today's email caps: one for each kind, and one for the
 * day's total, that has used at least EMAIL_ALERT_AT of its cap.
 * @param {any} db
 * @param {{ now?: Date, caps?: typeof DEFAULT_EMAIL_CAPS }} [options]
 */
export async function emailCapConditions(db, { now = new Date(), caps = emailCaps() } = {}) {
  const day = quotaDay(now).day;
  let rows = [];
  try {
    rows = (await db.execute({ sql: "SELECT kind, COUNT(*) AS n FROM email_sends WHERE day = ? GROUP BY kind", args: [day] })).rows;
  } catch (e) {
    if (/no such table/i.test(String(e?.message ?? e))) return [];
    throw e;
  }
  const sent = Object.fromEntries(rows.map((r) => [String(r.kind), Number(r.n)]));
  const total = Object.values(sent).reduce((a, b) => a + b, 0);
  const out = [];
  const check = (name, n, cap) => {
    if (cap > 0 && n >= Math.ceil(cap * EMAIL_ALERT_AT)) {
      out.push({
        key: `${EMAIL_CAP_ALERT}${name}`,
        kind: "problem",
        title: `Email: ${n} of ${cap} ${name === "day" ? "emails" : `"${name}" emails`} used today`,
        detail: `On ${day}, ${n} of the ${cap} allowed ${name === "day" ? "emails of every kind" : `"${name}" emails`} were sent or tried (${Math.round((n / cap) * 100)}%). Past the cap the email gate refuses more until midnight Pacific. If this isn't real use, someone may be draining the pool: check email_sends and the request logs.`,
      });
    }
  };
  check("day", total, caps.day);
  for (const [kind, cap] of Object.entries(caps.kinds ?? {})) check(kind, sent[kind] ?? 0, Number(cap));
  return out;
}

/** Today's sends by kind and status, for the admin view. */
export async function emailToday(db, { now = new Date() } = {}) {
  const day = quotaDay(now).day;
  const rows = (await db.execute({ sql: "SELECT kind, status, COUNT(*) AS n FROM email_sends WHERE day = ? GROUP BY kind, status", args: [day] })).rows;
  return { day, rows: rows.map((r) => ({ kind: String(r.kind), status: String(r.status), n: Number(r.n) })) };
}
