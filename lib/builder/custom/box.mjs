// The box a made page runs in. Our model wrote the page, but text in a résumé
// can steer a model, so it is treated as untrusted code:
//
//   /p/<id>        the shell, written by us: the title, the text version, and
//                  the only way out. A link leaves after a tap, and only to an
//                  address in the person's approved facts.
//   /p/<id>/page   the made page, in a frame with sandbox="allow-scripts" and
//                  nothing more. Its policy allows no connection, form or
//                  outside file, and it is refused outside that frame.
//   /p/<id>/text   the same facts in the Folio design, which has no script.
//
// This is a local server for trying pages (scripts/builder-custom.mjs) and for
// the checks. Hosting will use the same headers on the separate domain.
import http from "node:http";
import { esc, PAGE_CSP, renderPortfolio } from "../render.mjs";

export const FRAME_SANDBOX = "allow-scripts";
/** The made page's policy. `shell` is the only origin that may frame it. */
export const boxPolicy = (shell) =>
  [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    "media-src data: blob:",
    "connect-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "require-trusted-types-for 'script'",
    "trusted-types default",
    `frame-ancestors ${shell}`,
    `sandbox ${FRAME_SANDBOX}`,
  ].join("; ");

// Runs before the page's own code, first in the document whatever the model
// wrote. It does three things:
//   - removes WebRTC, a way out that no page policy covers, and with it the
//     nested frames that would bring a fresh copy back: every piece of HTML a
//     script writes passes the "default" policy here (Trusted Types);
//   - waits for a size: a browser can start a sandboxed frame before it has
//     one, and a page that measures itself then draws into nothing;
//   - turns ordinary links into requests to the shell.
const BRIDGE = `<script>(()=>{for(const k of ["RTCPeerConnection","webkitRTCPeerConnection"])delete window[k];
const frame=/<\\/?i?frame|<object|<embed|srcdoc/i;self.trustedTypes?.createPolicy("default",{createHTML:(s,_,to)=>/srcdoc/i.test(to)||frame.test(s)?null:s,createScript:s=>s,createScriptURL:()=>null});
if(!innerWidth){stop();const t=setInterval(()=>{if(innerWidth){clearInterval(t);location.reload()}},16);return}
addEventListener("click",e=>{const a=e.target.closest?.("a");if(!a)return;const h=a.getAttribute("href")??a.getAttribute("xlink:href")??"";if(!h||h[0]==="#")return;e.preventDefault();parent.postMessage({go:h},"*")},true)})()</script>`;
/** The page as it is served: our script comes before anything it wrote, a stray tag before its head included. */
export const withBridge = (html) => `<!doctype html>${BRIDGE}${html.replace(/^\s*<!doctype[^>]*>/i, "")}`;

const SHELL_SCRIPT = `const links=new Set(JSON.parse(document.getElementById("links").textContent)),frame=document.querySelector("iframe");
addEventListener("message",e=>{const to=e.data&&e.data.go;if(e.source!==frame.contentWindow||typeof to!=="string"||!navigator.userActivation.isActive||!links.has(to))return;
if(to.startsWith("mailto:"))location.href=to;else window.open(to,"_blank","noopener,noreferrer")});`;

// overscroll-behavior: a sideways swipe that a page does not catch means "back"
// to many browsers, and would throw the visitor off the page.
const shellHtml = (id, p, nonce) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(p.title)}</title>
<style>html,body{height:100%;margin:0;overscroll-behavior:none}body{display:flex;flex-direction:column;background:#fff;color:#222;font:14px/1.4 system-ui,sans-serif}iframe{flex:1;border:0;width:100%;min-height:0}nav{display:flex;justify-content:flex-end;gap:20px;padding:4px 14px}nav a{color:inherit;padding:4px 0}</style></head>
<body><iframe sandbox="${FRAME_SANDBOX}" src="/p/${id}/page" title="${esc(p.title)}"></iframe><nav><a href="/p/${id}/text">Read as plain text</a></nav>
<script type="application/json" id="links" nonce="${nonce}">${JSON.stringify(p.links).replace(/</g, "\\u003c")}</script><script nonce="${nonce}">${SHELL_SCRIPT}</script></body></html>`;

/**
 * Serves pages from a Map of id -> { html, title, content, links } on this
 * machine only. `extra(req, url)` may answer other addresses with
 * { status, type, body, policy }. Returns { origin, close }.
 */
export async function startBox({ pages, port = 0, extra }) {
  let origin = "";
  const server = http.createServer(async (req, res) => {
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store", ...headers });
      res.end(body);
    };
    try {
      const url = new URL(req.url, origin);
      // Another site's page must not reach this server through a renamed host.
      if (req.headers.host !== new URL(origin).host) return send(403, "Not here.");
      const [, id, part] = /^\/p\/([\w-]+)(?:\/(page|text))?$/.exec(url.pathname) ?? [];
      const p = id && pages.get(id);
      if (p && !part) {
        const nonce = crypto.randomUUID();
        return send(200, shellHtml(id, p, nonce), { "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; frame-src ${origin}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
      }
      if (p && part === "page") {
        if (req.headers["sec-fetch-dest"] !== "iframe") return send(403, "This page only opens inside its shell.");
        // A frame in the page's own markup is there before any script of ours could object.
        if (/<i?frame\b/i.test(p.html)) return send(403, "A page may not hold another frame.");
        return send(200, withBridge(p.html), { "content-security-policy": boxPolicy(origin) });
      }
      if (p && part === "text") return send(200, renderPortfolio(p.content, "resume", { credit: false }), { "content-security-policy": PAGE_CSP });
      const other = await extra?.(req, url);
      if (other) return send(other.status ?? 200, other.body, { "content-type": other.type ?? "text/html; charset=utf-8", ...(other.policy ? { "content-security-policy": other.policy } : {}) });
      send(404, "Nothing here.");
    } catch (e) {
      send(500, esc(String(e?.message ?? e)));
    }
  });
  await new Promise((ok, no) => server.once("error", no).listen(port, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, close: () => new Promise((done) => (server.close(done), server.closeAllConnections())) };
}
