// Community lists people add themselves to with a pull request
// (docs/DISCOVERY.md "Sources"), read as diffs between commits. The cursor
// is the last commit read ({ sha }): an unchanged list costs one request,
// a changed one only its new entries, and the first run reads it whole.
//
//   personalsites  xdesro/personalsit.es: one YAML file per site under sites/
//   uses           wesbos/awesome-uses (uses.tech): src/data.js, one entry
//                  per person, `url` is their /uses page (reduced to the
//                  site's home page)
//   is-a-dev       is-a-dev/register: one file per name under domains/, and
//                  the file's name is the address (jane.json is
//                  jane.is-a.dev). The files hold people's contact details,
//                  so they are never opened: only their names are used.
//
// emmabostian/developer-portfolios is not a discovery source: the nightly
// sync (sync-upstream.yml) already lists every entry it merges.
import { mapLimit } from "../http.mjs";
import { normalizeCandidate } from "../normalize.mjs";

const API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";

export const LISTS = {
  personalsites: { repo: "xdesro/personalsit.es", branch: "main" },
  uses: { repo: "wesbos/awesome-uses", branch: "master" },
  isadev: { repo: "is-a-dev/register", branch: "main" },
};

/** The `url:` of a personalsit.es YAML file, or null. */
export function yamlUrl(text) {
  const m = String(text ?? "").match(/^url:\s*['"]?([^'"\s#]+)['"]?\s*$/m);
  return m ? m[1] : null;
}

/** Every `url:` value in uses.tech's data.js. */
export function dataJsUrls(text) {
  return [...String(text ?? "").matchAll(/\burl:\s*['"`]([^'"`\s]+)['"`]/g)].map((m) => m[1]);
}

async function head(ctx, { repo, branch }) {
  const c = await ctx.http.json(`${API}/repos/${repo}/commits/${branch}`);
  return String(c.sha);
}

/** personalsit.es: the sites added or changed since the cursor's commit (all of them on the first run). */
export async function readPersonalSites(ctx, cursor) {
  const list = LISTS.personalsites;
  const sha = await head(ctx, list);
  if (cursor?.sha === sha) return { items: [], cursor };
  let paths;
  if (cursor?.sha) {
    const cmp = await ctx.http.json(`${API}/repos/${list.repo}/compare/${cursor.sha}...${sha}`);
    // The compare API lists at most 300 files; past that, read the whole tree (the seen-set skips the old ones).
    paths = (cmp.files ?? []).length < 300 ? (cmp.files ?? []).filter((f) => f.status !== "removed").map((f) => String(f.filename)) : null;
  }
  if (!paths) {
    const tree = await ctx.http.json(`${API}/repos/${list.repo}/git/trees/${sha}?recursive=1`);
    paths = (tree.tree ?? []).map((t) => String(t.path));
  }
  paths = paths.filter((p) => /^sites\/[^/]+\.ya?ml$/i.test(p));
  const urls = await mapLimit(paths, 8, async (p) => yamlUrl(await ctx.http.text(`${RAW}/${list.repo}/${sha}/${p.split("/").map(encodeURIComponent).join("/")}`, { allow404: true })));
  const items = [];
  for (const u of urls) {
    const n = u && normalizeCandidate(u);
    if (n?.ok) items.push({ url: n.url, source: "personalsites", author: null, context: null });
  }
  return { items, cursor: { sha } };
}

/** uses.tech: the people added since the cursor's commit (everyone on the first run). */
export async function readUses(ctx, cursor) {
  const list = LISTS.uses;
  const sha = await head(ctx, list);
  if (cursor?.sha === sha) return { items: [], cursor };
  const now = dataJsUrls(await ctx.http.text(`${RAW}/${list.repo}/${sha}/src/data.js`));
  const before = cursor?.sha ? new Set(dataJsUrls(await ctx.http.text(`${RAW}/${list.repo}/${cursor.sha}/src/data.js`, { allow404: true }))) : new Set();
  const items = [];
  for (const u of now) {
    if (before.has(u)) continue;
    const n = normalizeCandidate(u, { root: true });
    if (n.ok) items.push({ url: n.url, source: "uses", author: null, context: null });
  }
  return { items, cursor: { sha } };
}

/**
 * The is-a.dev address of a file in the register's domains/ folder, or null.
 * Plain names only: a name that starts with `_` is a service record, and one
 * with a dot (blog.jane) is a second address of someone's name.
 * @param {string} path
 */
export function isADevUrl(path) {
  const name = String(path).match(/^domains\/([^/]+)\.json$/i)?.[1].toLowerCase();
  if (!name || name.startsWith("_") || name.includes(".")) return null;
  const n = normalizeCandidate(`https://${name}.is-a.dev/`);
  // The host must still be the name's own: "www" would come out as is-a.dev itself.
  return n.ok && n.host === `${name}.is-a.dev` ? n.url : null;
}

/** One folder's entries from the tree API; an incomplete answer is an error, so the cursor stays. */
async function treeEntries(ctx, repo, sha) {
  const t = await ctx.http.json(`${API}/repos/${repo}/git/trees/${sha}`);
  if (t?.truncated) throw new Error(`${repo}: GitHub cut the file tree short, so some names are missing`);
  if (!Array.isArray(t?.tree)) throw new Error(`${repo}: GitHub gave no file tree`);
  return t.tree;
}

/**
 * is-a.dev: the names registered since the cursor's commit (all of them on the first run).
 * Only file names are used. The compare answer also carries each file's changes, with people's
 * contact details in them: they are never read, kept or logged.
 */
export async function readIsADev(ctx, cursor) {
  const { repo, branch } = LISTS.isadev;
  // Only the commit's id: the full commit answer would carry the files' contents.
  const sha = String(await ctx.http.text(`${API}/repos/${repo}/commits/${branch}`, { accept: "application/vnd.github.sha" })).trim();
  if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new Error(`${repo}: GitHub gave no commit id`);
  if (cursor?.sha === sha) return { items: [], cursor };
  let paths = null;
  if (cursor?.sha) {
    // One commit a page keeps the answer small; the first page still has every file, up to 300.
    // A commit that is gone (rewritten history) is a 404: read the whole folder.
    const cmp = await ctx.http.json(`${API}/repos/${repo}/compare/${cursor.sha}...${sha}?per_page=1`, { allow404: true });
    const files = cmp?.files;
    // At 300 files the list may be cut short: read the whole folder (the seen-set skips the old names).
    if (Array.isArray(files) && files.length < 300) paths = files.filter((f) => ["added", "renamed", "copied"].includes(f.status)).map((f) => String(f.filename));
  }
  if (!paths) {
    // The folder on its own, not the repository's recursive tree: at 22,000 files that one is close to
    // the size where GitHub cuts it short.
    const folder = (await treeEntries(ctx, repo, sha)).find((t) => t.path === "domains" && t.type === "tree");
    if (!folder) throw new Error(`${repo}: no domains folder`);
    paths = (await treeEntries(ctx, repo, folder.sha)).filter((t) => t.type === "blob").map((t) => `domains/${t.path}`);
  }
  const items = [];
  for (const p of paths) {
    const url = isADevUrl(p);
    if (url) items.push({ url, source: "is-a-dev", author: null, context: null });
  }
  return { items, cursor: { sha } };
}
