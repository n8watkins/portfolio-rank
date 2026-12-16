// What a presence profile may hold, checked by code before anything is
// stored: the name, the one line, the links, who can see it, and the two
// answers the audit will want (what the owner wants from LinkedIn, the roles
// they are aiming for). No database, no network: the API (app/api/presence)
// and the tests call these.

export const LIMITS = { name: 60, headline: 140, links: 8, url: 200, roles: 2, role: 60 };
export const VISIBILITIES = ["private", "public"];
export const PHOTO_SOURCES = ["github", "upload"];
export const LINKEDIN_GOALS = ["full_time", "contract", "customers"];

/** A GitHub login in lower case: the public page's address (/u/<handle>). */
export const HANDLE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/;
export const handleOf = (login) => String(login ?? "").trim().toLowerCase();

/** One line of plain text: control characters out, runs of space to one, cut to `max`. */
export function cleanText(value, max) {
  const text = String(value ?? "")
     
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202f\ufeff]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return [...text].slice(0, max).join("").trim();
}

/** Which kind of place a link goes to, from its host alone. */
export function linkKind(url) {
  let host;
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "site";
  }
  if (host === "linkedin.com" || host.endsWith(".linkedin.com")) return "linkedin";
  if (host === "github.com") return "github";
  if (host === "x.com" || host === "twitter.com") return "x";
  if (host === "youtube.com" || host === "youtu.be" || host.endsWith(".youtube.com")) return "youtube";
  return "site";
}

/**
 * A link as stored, or null when it is not one we keep: https only (a bare
 * "example.com" is read as https), a real host name, no sign-in details in
 * it, no longer than LIMITS.url.
 */
export function cleanLink(raw) {
  let text = String(raw ?? "").trim();
  if (!text || text.length > LIMITS.url) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = `https://${text}`;
  let u;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(host)) return null;
  u.hash = "";
  // "https://example.com/" is stored as "https://example.com".
  const url = u.pathname === "/" && !u.search ? u.toString().slice(0, -1) : u.toString();
  if (url.length > LIMITS.url) return null;
  return { kind: linkKind(url), url };
}

/** The LinkedIn profile address inside a link, or null: linkedin.com/in/<name>. */
export const linkedinProfile = (url) => /^https:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[^/?#]{2,100}\/?$/i.test(String(url ?? ""));

/**
 * The links to store from a list of addresses, in the order given.
 * `{ links }`, or `{ error: "bad_link", index }` naming the first one that is
 * not a link, `{ error: "too_many_links" }`, or `{ error: "bad_linkedin",
 * index }` for a LinkedIn address that is not a profile's. Repeats and the
 * account's own GitHub profile (always shown) are dropped.
 */
export function cleanLinks(input, { login = "" } = {}) {
  if (!Array.isArray(input)) return { error: "bad_links" };
  const links = [];
  const seen = new Set();
  const own = `https://github.com/${handleOf(login)}`;
  for (let index = 0; index < input.length; index++) {
    const raw = typeof input[index] === "string" ? input[index] : input[index]?.url;
    if (String(raw ?? "").trim() === "") continue;
    const link = cleanLink(raw);
    if (!link) return { error: "bad_link", index };
    if (link.kind === "linkedin" && !linkedinProfile(link.url)) return { error: "bad_linkedin", index };
    const key = link.url.toLowerCase().replace(/\/$/, "");
    if (seen.has(key) || (login && key === own)) continue;
    seen.add(key);
    links.push(link);
  }
  if (links.length > LIMITS.links) return { error: "too_many_links" };
  return { links };
}

/** How a link reads in the row of links: the host and path, or the handle on a social site. */
export function linkLabel(link) {
  try {
    const u = new URL(link.url);
    const host = u.hostname.replace(/^www\./, "");
    const path = u.pathname.replace(/\/+$/, "");
    if (link.kind === "linkedin") return decodeURIComponent(path.replace(/^\/in\//, "in/"));
    if (link.kind === "x" && /^\/[^/]+$/.test(path)) return `@${path.slice(1)}`;
    if (link.kind === "github") return path.slice(1) || host;
    return host + (path.length > 1 ? decodeURIComponent(path) : "");
  } catch {
    return String(link.url);
  }
}

/** Up to LIMITS.roles roles, each one line, repeats dropped. */
export function cleanRoles(input) {
  if (!Array.isArray(input)) return null;
  const roles = [];
  for (const raw of input) {
    const role = cleanText(raw, LIMITS.role);
    if (role && !roles.some((r) => r.toLowerCase() === role.toLowerCase())) roles.push(role);
  }
  return roles.length > LIMITS.roles ? null : roles;
}

/**
 * A change to a profile, checked: `{ patch }` with only the fields that were
 * sent (in the table's column names), or `{ error }`. Unknown fields are an
 * error, so a typo never passes for a saved change.
 */
export function cleanPatch(body, { login = "", hasUpload = false } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "bad_body" };
  const patch = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === "displayName") {
      if (typeof value !== "string") return { error: "bad_name" };
      patch.display_name = cleanText(value, LIMITS.name);
    } else if (key === "headline") {
      if (typeof value !== "string") return { error: "bad_headline" };
      patch.headline = cleanText(value, LIMITS.headline);
    } else if (key === "links") {
      const out = cleanLinks(value, { login });
      if (out.error) return out;
      patch.links = JSON.stringify(out.links);
    } else if (key === "visibility") {
      if (!VISIBILITIES.includes(value)) return { error: "bad_visibility" };
      patch.visibility = value;
    } else if (key === "photoSource") {
      if (!PHOTO_SOURCES.includes(value)) return { error: "bad_photo_source" };
      if (value === "upload" && !hasUpload) return { error: "no_photo" };
      patch.photo_source = value;
    } else if (key === "publicScore" || key === "publicSurfaces") {
      if (typeof value !== "boolean") return { error: "bad_choice" };
      patch[key === "publicScore" ? "public_score" : "public_surfaces"] = value ? 1 : 0;
    } else if (key === "linkedinGoal") {
      if (value !== null && !LINKEDIN_GOALS.includes(value)) return { error: "bad_goal" };
      patch.linkedin_goal = value;
    } else if (key === "targetRoles") {
      const roles = cleanRoles(value);
      if (!roles) return { error: "bad_roles" };
      patch.target_roles = JSON.stringify(roles);
    } else {
      return { error: "unknown_field" };
    }
  }
  if (!Object.keys(patch).length) return { error: "nothing_to_change" };
  return { patch };
}
