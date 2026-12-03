// The Kit setup check, by hand and read-only (AUTOMATION.md "Newsletter"):
// asks Kit what the admin's Newsletter page asks (the account, its forms,
// templates, latest broadcasts and the confirmed count) and says whether the
// newsletter could go live. Nothing is created, changed or sent. It works
// before the Worker has the key, which the admin page can't.
//   pass-env run -e KIT_API_KEY=portfolio-rank/KIT_API_KEY -- node scripts/kit-check.mjs [--json]
// The sending address is printed as its domain only; the key is never printed.
import { kitClient } from "../lib/newsletter/kit.mjs";

// The same rule as the site (lib/newsletter/server.ts kitFormId): KIT_FORM_ID, else the account's only active form.
function signupFormChoice(forms, set) {
  const active = forms.filter((f) => !f.archived);
  const id = String(set ?? "").trim();
  if (/^\d+$/.test(id)) return active.some((f) => String(f.id) === id) ? { id, why: null } : { id: null, why: `KIT_FORM_ID ${id} is not an active form in this account` };
  if (active.length === 1) return { id: String(active[0].id), why: null };
  return { id: null, why: active.length === 0 ? "none: make one inline form in Kit (Grow > Landing Pages & Forms)" : `${active.length} active forms: set KIT_FORM_ID to the one sign-ups use` };
}

const kit = kitClient({ apiKey: process.env.KIT_API_KEY });
if (!kit) {
  console.error("KIT_API_KEY is not in the environment. Run through pass-env (see the top of this file).");
  process.exit(2);
}

const diag = await kit.diagnostics();
let confirmed = null;
let countError = null;
try {
  confirmed = await kit.confirmedCount();
} catch (e) {
  countError = String(e?.message ?? e);
}

const forms = diag.forms.ok ? diag.forms.forms : [];
const choice = signupFormChoice(forms, process.env.KIT_FORM_ID);
const senderDomain = diag.account.ok ? (String(diag.account.sendingAddress ?? "").split("@")[1] ?? null) : null;

const report = {
  account: diag.account.ok ? { name: diag.account.name, plan: diag.account.plan, senderDomain, timezone: diag.account.timezone } : { error: diag.account.error },
  forms: diag.forms.ok ? forms : { error: diag.forms.error },
  signupForm: choice,
  templates: diag.templates.ok ? diag.templates.templates.length : { error: diag.templates.error },
  broadcasts: diag.broadcasts.ok ? diag.broadcasts.broadcasts.map((b) => ({ id: b.id, subject: b.subject, sendAt: b.sendAt, status: b.status })) : { error: diag.broadcasts.error },
  confirmedSubscribers: confirmed ?? { error: countError },
};

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const line = (label, value) => console.log(`${label.padEnd(22)} ${value}`);
  console.log("Kit setup check (read-only: nothing created, changed or sent)\n");
  line("API key", diag.account.ok ? "accepted" : `refused: ${diag.account.error}`);
  if (diag.account.ok) {
    line("Account", `${diag.account.name ?? "-"} (plan: ${diag.account.plan ?? "-"})`);
    line("Sending domain", senderDomain ? `${senderDomain} (check Verified in Kit)` : "Kit didn't say");
  }
  line("Forms", diag.forms.ok ? (forms.length ? forms.map((f) => `${f.name} (${f.id}, ${f.type}${f.archived ? ", archived" : ""})`).join("; ") : "none") : `error: ${diag.forms.error}`);
  line("Sign-up form", choice.id ? `form ${choice.id}` : choice.why);
  line("Confirmed subscribers", confirmed ?? `error: ${countError}`);
  line("Latest broadcasts", diag.broadcasts.ok ? String(diag.broadcasts.broadcasts.length) : `error: ${diag.broadcasts.error}`);
  const ready = diag.account.ok && Boolean(choice.id) && confirmed != null;
  console.log(`\n${ready ? "Ready: the key works and sign-ups have a form." : "Not ready: see the lines above."}`);
}
