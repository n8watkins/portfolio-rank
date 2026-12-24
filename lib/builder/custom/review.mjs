// The page for judging a run by looking: every page, in an order that says
// nothing about who made it, with a yes or no under each.
import { esc } from "../render.mjs";

/** A copy in random order. */
export function shuffled(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** items: [{ id, name, title }], votes: { id: "yes" | "no" }. For startBox's `extra`. */
export function reviewPage(items, votes) {
  const nonce = crypto.randomUUID();
  const card = (m) => `<article><h2>${esc(m.name)}</h2><p>${esc(m.title)}</p>
<a href="/p/${m.id}" target="_blank" rel="noopener"><img src="/shot/${m.id}-desktop.jpg" alt="${esc(m.name)}, on a desktop"><img src="/shot/${m.id}-phone.jpg" alt="${esc(m.name)}, on a phone"></a>
<p><a href="/p/${m.id}" target="_blank" rel="noopener">Open the page</a></p>
<div role="group" aria-label="Would you show off this page?">${[["yes", "I would show this off"], ["no", "Not good enough"]].map(([v, t]) => `<button data-id="${m.id}" data-vote="${v}" aria-pressed="${votes[m.id] === v}">${t}</button>`).join("")}</div></article>`;
  return {
    policy: `default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Which would you show off?</title>
<style>body{margin:0 auto;max-width:1000px;padding:24px;font:17px/1.5 system-ui,sans-serif;color:#1b1b1b;background:#fff}article{margin:0 0 72px}h2{margin:0}article>p{margin:4px 0 12px}article>a{display:flex;gap:12px;align-items:flex-start}img{min-width:0;border:1px solid #bbb}img:first-child{flex:3.56}img:last-child{flex:1}button{font:inherit;min-height:44px;padding:8px 18px;margin-right:10px;border:2px solid #1b1b1b;border-radius:4px;background:#fff;cursor:pointer}button[aria-pressed=true]{background:#1b1b1b;color:#fff}@media(max-width:600px){button{margin-bottom:10px}}</style></head>
<body><h1>Which would you show off?</h1><p>Open each page and try it, then choose. Who made which stays hidden until you run "results".</p>${items.map(card).join("")}
<script nonce="${nonce}">addEventListener("click",async e=>{const b=e.target.closest("button[data-id]");if(!b)return;const r=await fetch("/vote/"+b.dataset.id+"/"+b.dataset.vote,{method:"POST"});if(r.ok)for(const x of b.parentElement.children)x.setAttribute("aria-pressed",x===b);else alert("That vote was not saved. Is the command still running?")})</script></body></html>`,
  };
}
