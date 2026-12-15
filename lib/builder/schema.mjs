// The portfolio builder's content schema (docs/BUILDER.md): the one shape a
// draft is stored in, and the public projection a hosted page is drawn from.
//
// Code builds the page; this file decides what content is. A draft holds
// facts the owner gave or an import found, each with where it came from
// (provenance, private). validateContent() checks and normalizes untrusted
// input: lengths and counts are capped, every link must be http(s) or
// mailto, and nothing that looks like markup survives as structure (the
// renderers escape every string again; this is the first wall, not the only
// one). publicProjection() is an allowlist: it copies only the fields a
// visitor may see, so a field added to the draft later stays private until
// it is added here on purpose.
//
// Private by default: every contact method starts hidden (opt-in), and a
// phone number or street address is never public unless the owner turns it
// on. Provenance, import notes, conflicts and the directory choice never
// reach the projection.

export const SCHEMA_VERSION = 1;

/**
 * The designs code can draw a page in (lib/builder/render): Studio
 * ("gallery", the default), Folio ("resume"), Casebook ("casestudy") and
 * Night ("night"). The keys are stored in drafts, so they never change.
 */
export const DESIGNS = ["gallery", "resume", "casestudy", "night"];
export const DEFAULT_DESIGN = "gallery";

/** The sections a page can show, in the default order. */
export const SECTIONS = ["projects", "experience", "education", "skills"];

export const CONTACT_KINDS = ["email", "website", "github", "linkedin", "phone", "address", "other"];
/** Contact kinds that are private information: hidden unless the owner turns each on. */
export const PRIVATE_CONTACT_KINDS = ["phone", "address"];

export const SOURCES = ["resume", "github", "manual"];

/** Caps on what one draft may hold. Plenty for a real portfolio; a wall against abuse. */
export const LIMITS = {
  short: 120, // a name, title, employer, school, label
  headline: 160,
  summary: 1200,
  highlight: 300,
  url: 400,
  projects: 24,
  experience: 20,
  education: 10,
  skills: 60,
  highlights: 8,
  tags: 12,
  contact: 12,
  conflicts: 50,
  screenshotBytes: 300_000, // one project picture, decoded
  screenshotsBytes: 2_000_000, // all of a draft's pictures together, decoded
};

const SCREENSHOT_TYPES = {
  png: (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  jpeg: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  webp: (b) => b.length > 12 && String.fromCharCode(...b.subarray(0, 4)) === "RIFF" && String.fromCharCode(...b.subarray(8, 12)) === "WEBP",
};

function decodeBase64(s) {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4 !== 0) return null;
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * A project picture as the builder stores it: a data: URI of a PNG, JPEG or
 * WebP whose bytes really are that type, at most LIMITS.screenshotBytes.
 * Never an outside address: the page carries its pictures itself, so a
 * published page fetches nothing. Returns { value, bytes } or { error }.
 */
export function cleanScreenshot(value) {
  if (value == null || value === "") return { value: "", bytes: 0 };
  if (typeof value !== "string") return { error: "must be a picture the builder stored" };
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(value);
  if (!m) return { error: "must be a PNG, JPEG or WebP picture the builder stored, not a link" };
  if (m[2].length > Math.ceil((LIMITS.screenshotBytes * 4) / 3) + 4) return { error: `is larger than ${LIMITS.screenshotBytes / 1000} KB` };
  const bytes = decodeBase64(m[2]);
  if (!bytes || !SCREENSHOT_TYPES[m[1]](bytes)) return { error: `is not a ${m[1].toUpperCase()} picture` };
  if (bytes.length > LIMITS.screenshotBytes) return { error: `is larger than ${LIMITS.screenshotBytes / 1000} KB` };
  return { value, bytes: bytes.length };
}

/** An accent colour as "#rrggbb" (lower case), or "" when it is not one. "#abc" is widened. */
export function cleanAccent(value) {
  const t = String(value ?? "").trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(t)) return t;
  if (/^#[0-9a-f]{3}$/.test(t)) return `#${t[1]}${t[1]}${t[2]}${t[2]}${t[3]}${t[3]}`;
  return "";
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
// A date as a résumé writes it, kept as text: "2021", "2021-03", "Mar 2021", "Present".
const DATE_RE = /^(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.? )?\d{4}(?:-\d{2})?$|^present$|^current$|^now$/i;

/**
 * Plain text, one line or a paragraph: control characters removed, spaces
 * collapsed, cut at `max`. Angle brackets are kept as text (the renderers
 * escape them); this only stops input from carrying structure.
 */
export function cleanText(value, max, { multiline = false } = {}) {
  if (value == null) return "";
  let t = String(value).normalize("NFC");
  // Control characters except newline and tab.
  t = t.replace(/[\u0000-\u0008\u000B-\u001F\u007F​-‏‪-‮⁦-⁩]/g, "");
  t = multiline ? t.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim() : t.replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max).trimEnd() : t;
}

/**
 * A link the page may carry, or "" when it isn't one: http(s) or mailto
 * only, no credentials, at most LIMITS.url long. A bare domain gets https.
 */
export function cleanUrl(value) {
  const raw = cleanText(value, LIMITS.url + 20);
  if (!raw) return "";
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(raw) ? `https://${raw}` : raw;
  let u;
  try {
    u = new URL(withScheme);
  } catch {
    return "";
  }
  if (u.protocol === "mailto:") return /^mailto:[^@\s]+@[^@\s]+\.[^@\s]+$/.test(u.href) && u.href.length <= LIMITS.url ? u.href : "";
  if (u.protocol !== "https:" && u.protocol !== "http:") return "";
  if (u.username || u.password) return "";
  if (!u.hostname.includes(".")) return "";
  return u.href.length <= LIMITS.url ? u.href : "";
}

const bool = (v, fallback) => (typeof v === "boolean" ? v : fallback);

function cleanDate(value, path, errors) {
  const t = cleanText(value, 20);
  if (!t) return "";
  if (!DATE_RE.test(t)) {
    errors.push({ path, message: "is not a date like 2021, 2021-03, Mar 2021 or Present" });
    return "";
  }
  return t;
}

function cleanList(value, max, itemMax, path, errors) {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    errors.push({ path, message: "must be a list" });
    return [];
  }
  if (value.length > max) errors.push({ path, message: `has ${value.length} items; at most ${max} are kept` });
  return value
    .slice(0, max)
    .map((v) => cleanText(v, itemMax))
    .filter(Boolean);
}

function cleanSource(value) {
  if (!value || typeof value !== "object") return { kind: "manual" };
  const kind = SOURCES.includes(value.kind) ? value.kind : "manual";
  const out = { kind };
  const ref = cleanText(value.ref, LIMITS.short);
  if (ref) out.ref = ref;
  return out;
}

function cleanItems(value, max, path, errors, cleanOne) {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    errors.push({ path, message: "must be a list" });
    return [];
  }
  if (value.length > max) errors.push({ path, message: `has ${value.length} entries; at most ${max} are kept` });
  const seen = new Set();
  const out = [];
  value.slice(0, max).forEach((raw, i) => {
    if (!raw || typeof raw !== "object") {
      errors.push({ path: `${path}[${i}]`, message: "must be an object" });
      return;
    }
    const item = cleanOne(raw, `${path}[${i}]`);
    if (!item) return;
    let id = typeof raw.id === "string" && ID_RE.test(raw.id) ? raw.id : `${path.split(".").pop()}-${i + 1}`;
    while (seen.has(id)) id = `${id}-x`;
    seen.add(id);
    out.push({ id, ...item });
  });
  return out;
}

/**
 * Checks and normalizes a draft. Returns { ok, value, errors }: `value` is
 * always a usable draft (bad fields dropped, long ones cut), `errors` says
 * what was dropped or cut, and `ok` is true when there were none. Never
 * throws on bad input.
 */
export function validateContent(input) {
  const errors = [];
  const src = input && typeof input === "object" ? input : {};
  if (input == null || typeof input !== "object") errors.push({ path: "", message: "must be an object" });
  if (src.schemaVersion !== undefined && src.schemaVersion !== SCHEMA_VERSION)
    errors.push({ path: "schemaVersion", message: `is ${src.schemaVersion}; this code reads version ${SCHEMA_VERSION}` });

  const theme = DESIGNS.includes(src.theme) ? src.theme : DEFAULT_DESIGN;
  const accent = cleanAccent(src.accent);
  if (src.accent != null && src.accent !== "" && !accent) errors.push({ path: "accent", message: "must be a colour like #2a6df4; the design's own colour is used" });
  let screenshotBudget = LIMITS.screenshotsBytes;
  if (src.theme !== undefined && theme !== src.theme) errors.push({ path: "theme", message: `must be one of ${DESIGNS.join(", ")}` });

  const p = src.profile && typeof src.profile === "object" ? src.profile : {};
  const profile = {
    name: cleanText(p.name, LIMITS.short),
    headline: cleanText(p.headline, LIMITS.headline),
    summary: cleanText(p.summary, LIMITS.summary, { multiline: true }),
    location: cleanText(p.location, LIMITS.short),
  };
  if (!profile.name) errors.push({ path: "profile.name", message: "is required" });
  for (const key of ["name", "headline", "location"]) {
    const limit = key === "headline" ? LIMITS.headline : LIMITS.short;
    if (typeof p[key] === "string" && p[key].trim().length > limit) errors.push({ path: `profile.${key}`, message: `was cut to ${limit} characters` });
  }
  if (typeof p.summary === "string" && p.summary.trim().length > LIMITS.summary) errors.push({ path: "profile.summary", message: `was cut to ${LIMITS.summary} characters` });

  const projects = cleanItems(src.projects, LIMITS.projects, "projects", errors, (r, path) => {
    const title = cleanText(r.title, LIMITS.short);
    if (!title) {
      errors.push({ path: `${path}.title`, message: "is required; the project was dropped" });
      return null;
    }
    const item = {
      title,
      summary: cleanText(r.summary, LIMITS.summary, { multiline: true }),
      role: cleanText(r.role, LIMITS.short),
      url: linkOrError(r.url, `${path}.url`, errors),
      repoUrl: linkOrError(r.repoUrl, `${path}.repoUrl`, errors),
      tags: cleanList(r.tags, LIMITS.tags, 40, `${path}.tags`, errors),
      highlights: cleanList(r.highlights, LIMITS.highlights, LIMITS.highlight, `${path}.highlights`, errors),
      visible: bool(r.visible, true),
      source: cleanSource(r.source),
    };
    if (Number.isInteger(r.stars) && r.stars >= 0) item.stars = r.stars;
    const shot = cleanScreenshot(r.screenshot);
    if (shot.error) errors.push({ path: `${path}.screenshot`, message: `${shot.error}; dropped` });
    else if (shot.value && shot.bytes > screenshotBudget) errors.push({ path: `${path}.screenshot`, message: `would take the draft's pictures past ${LIMITS.screenshotsBytes / 1_000_000} MB; dropped` });
    else if (shot.value) {
      item.screenshot = shot.value;
      screenshotBudget -= shot.bytes;
    }
    // A case-study write-up (the case-study design): problem, approach, outcome.
    if (r.story && typeof r.story === "object") {
      const story = {
        problem: cleanText(r.story.problem, LIMITS.summary, { multiline: true }),
        approach: cleanText(r.story.approach, LIMITS.summary, { multiline: true }),
        outcome: cleanText(r.story.outcome, LIMITS.summary, { multiline: true }),
      };
      if (story.problem || story.approach || story.outcome) item.story = story;
    }
    return item;
  });

  const experience = cleanItems(src.experience, LIMITS.experience, "experience", errors, (r, path) => {
    const title = cleanText(r.title, LIMITS.short);
    const org = cleanText(r.org, LIMITS.short);
    if (!title && !org) {
      errors.push({ path, message: "needs a job title or an employer; the entry was dropped" });
      return null;
    }
    return {
      title,
      org,
      location: cleanText(r.location, LIMITS.short),
      start: cleanDate(r.start, `${path}.start`, errors),
      end: cleanDate(r.end, `${path}.end`, errors),
      highlights: cleanList(r.highlights, LIMITS.highlights, LIMITS.highlight, `${path}.highlights`, errors),
      visible: bool(r.visible, true),
      source: cleanSource(r.source),
    };
  });

  const education = cleanItems(src.education, LIMITS.education, "education", errors, (r, path) => {
    const school = cleanText(r.school, LIMITS.short);
    if (!school) {
      errors.push({ path: `${path}.school`, message: "is required; the entry was dropped" });
      return null;
    }
    return {
      school,
      credential: cleanText(r.credential, LIMITS.short),
      start: cleanDate(r.start, `${path}.start`, errors),
      end: cleanDate(r.end, `${path}.end`, errors),
      visible: bool(r.visible, true),
      source: cleanSource(r.source),
    };
  });

  const skills = [];
  if (src.skills != null && !Array.isArray(src.skills)) errors.push({ path: "skills", message: "must be a list" });
  const seenSkill = new Set();
  for (const [i, s] of (Array.isArray(src.skills) ? src.skills : []).entries()) {
    if (skills.length >= LIMITS.skills) {
      errors.push({ path: "skills", message: `at most ${LIMITS.skills} are kept` });
      break;
    }
    const raw = typeof s === "string" ? { name: s } : s;
    const name = cleanText(raw?.name, 40);
    if (!name) {
      errors.push({ path: `skills[${i}]`, message: "has no name; dropped" });
      continue;
    }
    if (seenSkill.has(name.toLowerCase())) continue;
    seenSkill.add(name.toLowerCase());
    skills.push({ name, visible: bool(raw.visible, true), source: cleanSource(raw.source) });
  }

  const contact = cleanItems(src.contact, LIMITS.contact, "contact", errors, (r, path) => {
    const kind = CONTACT_KINDS.includes(r.kind) ? r.kind : null;
    if (!kind) {
      errors.push({ path: `${path}.kind`, message: `must be one of ${CONTACT_KINDS.join(", ")}; dropped` });
      return null;
    }
    let value;
    if (kind === "email") {
      const m = cleanUrl(/^mailto:/i.test(String(r.value ?? "")) ? r.value : `mailto:${cleanText(r.value, LIMITS.short)}`);
      value = m ? m.slice("mailto:".length) : "";
    } else if (kind === "phone" || kind === "address") {
      value = cleanText(r.value, LIMITS.short);
    } else {
      value = cleanUrl(r.value);
    }
    if (!value) {
      errors.push({ path: `${path}.value`, message: `is not a usable ${kind}; dropped` });
      return null;
    }
    // Opt-in: a contact method is hidden until the owner shows it.
    return { kind, value, label: cleanText(r.label, LIMITS.short), visible: bool(r.visible, false), source: cleanSource(r.source) };
  });

  let sectionOrder = Array.isArray(src.sectionOrder) ? src.sectionOrder.filter((s, i, a) => SECTIONS.includes(s) && a.indexOf(s) === i) : [];
  sectionOrder = [...sectionOrder, ...SECTIONS.filter((s) => !sectionOrder.includes(s))];

  const conflicts = cleanConflicts(src.conflicts, errors);

  return {
    ok: errors.length === 0,
    errors,
    value: {
      schemaVersion: SCHEMA_VERSION,
      theme,
      ...(accent ? { accent } : {}),
      profile,
      projects,
      experience,
      education,
      skills,
      contact,
      sectionOrder,
      conflicts,
      directoryOptIn: bool(src.directoryOptIn, false),
    },
  };
}

function linkOrError(value, path, errors) {
  if (value == null || value === "") return "";
  const u = cleanUrl(value);
  if (!u) errors.push({ path, message: "is not an http(s) link; dropped" });
  return u;
}

/**
 * Where two sources disagree (a résumé and GitHub, or two parts of one
 * résumé): the field's path, the options side by side, and the owner's
 * choice once made. A draft with an open conflict cannot be published.
 */
function cleanConflicts(value, errors) {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    errors.push({ path: "conflicts", message: "must be a list" });
    return [];
  }
  return value.slice(0, LIMITS.conflicts).flatMap((c, i) => {
    const path = cleanText(c?.path, LIMITS.short);
    const options = Array.isArray(c?.options)
      ? c.options.slice(0, 4).map((o) => ({ source: SOURCES.includes(o?.source) ? o.source : "manual", value: cleanText(o?.value, LIMITS.summary) })).filter((o) => o.value)
      : [];
    if (!path || options.length < 2) {
      errors.push({ path: `conflicts[${i}]`, message: "needs a path and at least two options; dropped" });
      return [];
    }
    const resolved = Number.isInteger(c.resolved) && c.resolved >= 0 && c.resolved < options.length ? c.resolved : null;
    return [{ path, options, resolved }];
  });
}

/**
 * What stands between a draft and publishing, as plain sentences (empty
 * when it may go out). A sparse draft is fine: a name and one visible thing
 * to show is enough, and nothing is filled in to pad it.
 */
export function publishBlockers(content) {
  const { value } = validateContent(content);
  const out = [];
  if (!value.profile.name) out.push("Add your name.");
  const open = value.conflicts.filter((c) => c.resolved == null);
  if (open.length) out.push(`Choose between the two versions of ${open.length === 1 ? "1 detail" : `${open.length} details`} your imports disagree on.`);
  const pub = publicProjection(value);
  const anything = pub.profile.headline || pub.profile.summary || SECTIONS.some((s) => pub[s].length) || pub.contact.length;
  if (!anything) out.push("Show at least one thing besides your name: a headline, a project, a job or a way to reach you.");
  return out;
}

/**
 * The public payload: only what a visitor may see. Hidden entries, hidden
 * contact methods, provenance, conflicts and the directory choice are left
 * out, and so is anything this function does not name.
 */
export function publicProjection(content) {
  const { value: c } = validateContent(content);
  const vis = (list) => list.filter((x) => x.visible === true);
  return {
    schemaVersion: SCHEMA_VERSION,
    theme: c.theme,
    accent: c.accent ?? "",
    profile: { name: c.profile.name, headline: c.profile.headline, summary: c.profile.summary, location: c.profile.location },
    projects: vis(c.projects).map((p) => ({
      id: p.id,
      title: p.title,
      summary: p.summary,
      role: p.role,
      url: p.url,
      repoUrl: p.repoUrl,
      tags: p.tags,
      highlights: p.highlights,
      ...(p.stars !== undefined ? { stars: p.stars } : {}),
      ...(p.screenshot ? { screenshot: p.screenshot } : {}),
      ...(p.story ? { story: { problem: p.story.problem, approach: p.story.approach, outcome: p.story.outcome } } : {}),
    })),
    experience: vis(c.experience).map((e) => ({ id: e.id, title: e.title, org: e.org, location: e.location, start: e.start, end: e.end, highlights: e.highlights })),
    education: vis(c.education).map((e) => ({ id: e.id, school: e.school, credential: e.credential, start: e.start, end: e.end })),
    skills: vis(c.skills).map((s) => s.name),
    contact: vis(c.contact).map((x) => ({ kind: x.kind, value: x.value, label: x.label })),
    sectionOrder: c.sectionOrder,
  };
}

/**
 * The owner's choice in a conflict: option `choice` of conflict `index` is
 * written to the field its path names ("profile.headline",
 * "projects[<id>].summary", "experience[<id>].title") and the conflict is
 * marked settled. Returns the new draft; an unknown path or choice changes
 * nothing.
 */
export function resolveConflict(content, index, choice) {
  const c = validateContent(content).value;
  const conflict = c.conflicts[index];
  if (!conflict || !Number.isInteger(choice) || !conflict.options[choice]) return c;
  const value = conflict.options[choice].value;
  const m = /^(projects|experience|education)\[([a-z0-9-]+)\]\.([a-zA-Z]+)$/.exec(conflict.path);
  const p = /^profile\.(name|headline|summary|location)$/.exec(conflict.path);
  if (m) {
    const item = c[m[1]].find((x) => x.id === m[2]);
    if (!item || !(m[3] in item) || typeof item[m[3]] !== "string") return c;
    item[m[3]] = value;
  } else if (p) {
    c.profile[p[1]] = value;
  } else return c;
  c.conflicts[index] = { ...conflict, resolved: choice };
  return validateContent(c).value;
}

/** A new empty draft, the manual-entry starting point. */
export function emptyDraft(name = "") {
  return validateContent({ schemaVersion: SCHEMA_VERSION, profile: { name } }).value;
}
