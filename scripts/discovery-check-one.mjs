#!/usr/bin/env node
// Runs discovery's own checks (check.mjs, with the real browser for pages a
// plain fetch can't read, then filter.mjs and the listing rule in
// confidence.mjs) on the addresses given, and prints what each page showed
// and why it passed, would go to the owner, or was dropped. Writes nothing.
//
//   node scripts/discovery-check-one.mjs <url> [<url> ...] [--brief] [--no-browser]
import { guardedFetch } from "../pipeline/net-guard-node.mjs";
import { checkPage, judgePage, parsePage } from "../pipeline/discovery/check.mjs";
import { filterPage } from "../pipeline/discovery/filter.mjs";
import { USER_AGENT } from "../pipeline/discovery/http.mjs";
import { confidence, signalsOf, unsureText } from "../pipeline/discovery/confidence.mjs";
import { cappedRenderer } from "../pipeline/discovery/run.mjs";

const fetchPage = guardedFetch();
const browser = cappedRenderer(process.argv.includes("--no-browser") ? 0 : 50);
const brief = process.argv.includes("--brief");

for (const url of process.argv.slice(2).filter((a) => !a.startsWith("--"))) {
  const out = { url };
  const c = await checkPage({ url }, { fetchPage, renderPage: browser.renderPage });
  out.check = c.status === "passed" ? "passed" : `${c.reason} (${c.detail})`;
  if (c.status === "passed") {
    const f = filterPage(c.evidence);
    out.filter = f.keep ? `kept, field ${f.field}` : `${f.reason} (${f.detail})`;
    if (f.keep) {
      const k = confidence(signalsOf(c.evidence, f));
      out.verdict = k.auto ? "listed on its own" : `review: ${unsureText(k.why)}`;
      out.rendered = Boolean(c.evidence.rendered);
    }
  }
  if (brief) {
    console.log(JSON.stringify(out));
    continue;
  }
  // What the page itself shows to a plain fetch, without robots, to explain the verdict.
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
await browser.close();
