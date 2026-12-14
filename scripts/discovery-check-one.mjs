#!/usr/bin/env node
// Runs discovery's own checks (check.mjs, then filter.mjs) on the addresses
// given, and prints what each page showed and why it passed or was dropped.
// Fetches each page once; writes nothing.
//
//   node scripts/discovery-check-one.mjs <url> [<url> ...]
import { guardedFetch } from "../pipeline/net-guard-node.mjs";
import { checkPage, judgePage, parsePage } from "../pipeline/discovery/check.mjs";
import { filterPage } from "../pipeline/discovery/filter.mjs";
import { USER_AGENT } from "../pipeline/discovery/http.mjs";

const fetchPage = guardedFetch();

for (const url of process.argv.slice(2)) {
  const out = { url };
  const c = await checkPage({ url }, { fetchPage });
  out.check = c.status === "passed" ? "passed" : `${c.reason} (${c.detail})`;
  if (c.status === "passed") {
    const f = filterPage(c.evidence);
    out.filter = f.keep ? `kept, field ${f.field}` : `${f.reason} (${f.detail})`;
  }
  // What the page itself shows, fetched once more without robots, to explain the verdict.
  try {
    const res = await fetchPage(url, { headers: { "user-agent": USER_AGENT, accept: "text/html" }, signal: AbortSignal.timeout(15000) });
    const html = await res.text();
    const p = parsePage(html, res.url || url);
    out.status = res.status;
    out.title = p.title;
    out.description = p.description?.slice(0, 160);
    out.h1 = p.h1;
    out.textChars = p.text.length;
    out.textStart = p.text.slice(0, 400);
    out.github = p.linksGithub;
    out.linkedin = p.linksLinkedin;
    out.workLinks = p.workLinks;
    if (c.status !== "passed") out.judgeWithoutRobots = judgePage({ status: res.status, type: res.headers.get("content-type") ?? "", html, url, finalUrl: res.url || url }).detail ?? "passes";
  } catch (e) {
    out.fetchError = String(e?.message ?? e);
  }
  console.log(JSON.stringify(out, null, 1));
}
