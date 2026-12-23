// Starting GitHub Actions work from Cloudflare (worker/night.ts): the work
// that needs a real browser (capture, the health check) stays on Actions,
// but GitHub's own schedule starts hours late, so the Worker's Cron Trigger
// starts it with a workflow_dispatch at a known time and waits for it.
//
// The token is the Worker secret GITHUB_DISPATCH_TOKEN: a fine-grained token
// for n8watkins/portfolio-rank only, with "Actions: read and write" and
// nothing else. Without it every dispatch is skipped with one clear log line
// and the run goes on with what is already captured.

export const REPO = "n8watkins/portfolio-rank";
const API = "https://api.github.com";

const headers = (token) => ({
  authorization: `Bearer ${token}`,
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
  "user-agent": "portfolio-rank-worker",
  "content-type": "application/json",
});

export const MISSING_TOKEN = "GITHUB_DISPATCH_TOKEN is not set";

/**
 * When the token expires, from GitHub's GitHub-Authentication-Token-Expiration
 * header ("2026-12-01 00:00:00 UTC" or "2026-12-01 00:00:00 -0800"), as an
 * ISO string; null when GitHub doesn't say (a token without an expiry).
 * @param {Headers} headers
 */
export function tokenExpiry(headers) {
  const raw = headers?.get?.("github-authentication-token-expiration");
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s*(UTC|Z|[+-]\d{2}:?\d{2})?$/.exec(String(raw ?? "").trim());
  if (!m) return null;
  const zone = !m[3] || m[3] === "UTC" || m[3] === "Z" ? "Z" : m[3].replace(/^([+-]\d{2}):?(\d{2})$/, "$1:$2");
  const at = new Date(`${m[1]}T${m[2]}${zone}`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/**
 * Starts `workflow` (a file name in .github/workflows) on `ref`. Returns
 * { runId, url, tokenExpires } (runId null when GitHub doesn't say;
 * tokenExpires from tokenExpiry), or { skipped } when there is no token.
 * Throws on any other failure. `apiBase` is GitHub's API (a local stand-in
 * in the tests).
 */
export async function dispatchWorkflow({ token, workflow, inputs = {}, ref = "main", repo = REPO, fetchImpl = fetch, log = console.log, apiBase = API }) {
  if (!token) {
    const skipped = `${MISSING_TOKEN}: skipped starting ${workflow} on GitHub Actions (add the Worker secret to start it from Cloudflare; its GitHub schedule stays as the fallback)`;
    log(skipped);
    return { skipped };
  }
  const res = await fetchImpl(`${apiBase}/repos/${repo}/actions/workflows/${workflow}/dispatches`, {
    method: "POST",
    headers: headers(token),
    body: JSON.stringify({ ref, inputs, return_run_details: true }),
  });
  const tokenExpires = tokenExpiry(res.headers);
  if (res.status === 204) return { runId: null, url: null, tokenExpires };
  if (res.ok) {
    const body = await res.json().catch(() => ({}));
    return { runId: body.workflow_run_id ?? null, url: body.html_url ?? null, tokenExpires };
  }
  const text = (await res.text().catch(() => "")).slice(0, 200);
  throw new Error(`starting ${workflow} on GitHub failed: HTTP ${res.status} ${text}`);
}

/**
 * A workflow's newest runs on main, newest first, as GitHub gives them. Throws,
 * with GitHub's HTTP `status` on the error, when there is no list to read.
 * @param {{ token?: string, workflow: string, event?: string | null, perPage?: number, repo?: string, fetchImpl?: typeof fetch, apiBase?: string }} options
 */
export async function workflowRuns({ token, workflow, event = null, perPage = 10, repo = REPO, fetchImpl = fetch, apiBase = API }) {
  const query = new URLSearchParams({ branch: "main", per_page: String(perPage), ...(event ? { event } : {}) });
  const res = await fetchImpl(`${apiBase}/repos/${repo}/actions/workflows/${workflow}/runs?${query}`, { headers: headers(token), signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw Object.assign(new Error(`reading the runs of ${workflow} failed: HTTP ${res.status}`), { status: res.status });
  const body = await res.json();
  if (!Array.isArray(body?.workflow_runs)) throw new Error(`reading the runs of ${workflow} failed: no list in the answer`);
  return body.workflow_runs;
}

/** A workflow run's { status, conclusion, url } ("queued", "in_progress", "completed"). */
export async function workflowRun({ token, runId, repo = REPO, fetchImpl = fetch }) {
  const res = await fetchImpl(`${API}/repos/${repo}/actions/runs/${runId}`, { headers: headers(token) });
  if (!res.ok) throw new Error(`reading GitHub run ${runId} failed: HTTP ${res.status}`);
  const body = await res.json();
  return { status: String(body.status ?? "unknown"), conclusion: body.conclusion == null ? null : String(body.conclusion), url: body.html_url ?? null };
}
