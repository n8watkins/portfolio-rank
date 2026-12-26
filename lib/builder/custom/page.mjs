// From a model's answer to a page that can be served: take the document out,
// put the contact details in, embed the fonts it named.
import { esc } from "../designs/parts.mjs";

/** The HTML document in an answer, or null. */
export function takeHtml(answer) {
  const from = answer.search(/<!doctype html/i);
  const to = answer.toLowerCase().lastIndexOf("</html>");
  return from >= 0 && to > from ? answer.slice(from, to + 7) : null;
}

/** Contact tokens become the real values, escaped. Unknown tokens stay, and the checks report them. */
export const fillContacts = (html, contacts) => contacts.reduce((out, c) => out.split(c.token).join(esc(c.value)), html);

/** Picture tokens become the pictures themselves. Done last, so no check or prompt carries their weight. */
export const fillPictures = (html, pictures) => pictures.reduce((out, p) => out.split(p.token).join(p.data), html);

const MAX_FAMILIES = 3;
const MAX_FILES = 8;
export const MAX_FONT_BYTES = 450_000;
// Google serves woff2 only to a browser it knows.
const BROWSER = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

/** The families in <meta name="fonts">, with the styles asked for: [{ family, styles: ["400", "700i"] }]. */
export function readFonts(html) {
  const tag = /<meta\b[^>]*\bname=["']fonts["'][^>]*>/i.exec(html)?.[0] ?? "";
  const content = /\bcontent=(?:"([^"]*)"|'([^']*)')/i.exec(tag);
  return (content?.[1] ?? content?.[2] ?? "")
    .split(";")
    .map((part) => {
      const [family, styles = "400"] = part.split(":").map((s) => s.trim());
      return { family, styles: [...new Set(styles.split(",").map((s) => s.trim()).filter((s) => /^[1-9]00i?$/.test(s)))] };
    })
    .filter((f) => /^[A-Za-z0-9][A-Za-z0-9 ]{1,40}$/.test(f.family))
    .map((f) => ({ ...f, styles: f.styles.length ? f.styles : ["400"] }));
}

const cssUrl = ({ family, styles }) => {
  const pairs = styles.map((s) => [s.endsWith("i") ? 1 : 0, parseInt(s, 10)]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return `https://fonts.googleapis.com/css2?family=${family.replace(/ /g, "+")}:ital,wght@${pairs.map((p) => p.join(",")).join(";")}&display=swap`;
};
// A family without italics turns the ital axis away.
const uprightUrl = ({ family, styles }) => {
  const weights = [...new Set(styles.map((s) => parseInt(s, 10)))].sort((a, b) => a - b);
  return `https://fonts.googleapis.com/css2?family=${family.replace(/ /g, "+")}:wght@${weights.join(";")}&display=swap`;
};
const plainUrl = ({ family }) => `https://fonts.googleapis.com/css2?family=${family.replace(/ /g, "+")}&display=swap`;

/** Latin faces of a Google stylesheet; one variable file named for several weights becomes one face with a range. */
export function latinFaces(css) {
  const faces = new Map();
  for (const [, subset, body] of css.matchAll(/\/\*\s*([\w-]+)\s*\*\/\s*@font-face\s*\{([^}]*)\}/g)) {
    if (subset !== "latin") continue;
    const url = /url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/.exec(body)?.[1];
    const style = /font-style:\s*(\w+)/.exec(body)?.[1] ?? "normal";
    const weight = Number(/font-weight:\s*(\d+)/.exec(body)?.[1] ?? 400);
    if (!url) continue;
    const face = faces.get(url) ?? { url, style, from: weight, to: weight };
    faces.set(url, { ...face, from: Math.min(face.from, weight), to: Math.max(face.to, weight) });
  }
  return [...faces.values()];
}

/** The page with its fonts inside it, and what went wrong on the way (told to the model). */
export async function embedFonts(html, { fetch: get = fetch, cache = new Map() } = {}) {
  const problems = [];
  const wanted = readFonts(html);
  if (wanted.length > MAX_FAMILIES) problems.push(`${wanted.length} font families named; only the first ${MAX_FAMILIES} were embedded`);
  let css = "";
  let bytes = 0;
  let files = 0;
  const read = async (url, as) => {
    if (cache.has(url)) return cache.get(url);
    const res = await get(url, { headers: { "user-agent": BROWSER }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return null;
    const value = as === "text" ? await res.text() : Buffer.from(await res.arrayBuffer());
    cache.set(url, value);
    return value;
  };
  for (const f of wanted.slice(0, MAX_FAMILIES)) {
    try {
      const sheet = (await read(cssUrl(f), "text")) ?? (await read(uprightUrl(f), "text")) ?? (await read(plainUrl(f), "text"));
      const faces = sheet ? latinFaces(sheet) : [];
      if (!faces.length) {
        problems.push(`the font "${f.family}" is not on Google Fonts, so a fallback shows`);
        continue;
      }
      for (const face of faces) {
        const file = await read(face.url, "bytes");
        if (!file || files >= MAX_FILES || bytes + file.length > MAX_FONT_BYTES) {
          problems.push(`a ${face.style} ${face.from} file of "${f.family}" was left out: the page's fonts are too many or too large`);
          continue;
        }
        files++;
        bytes += file.length;
        const weight = face.from === face.to ? face.from : `${face.from} ${face.to}`;
        css += `@font-face{font-family:"${f.family}";font-style:${face.style};font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${file.toString("base64")}) format("woff2")}`;
      }
    } catch (e) {
      problems.push(`the font "${f.family}" could not be fetched (${e.name})`);
    }
  }
  return { html: css ? putInHead(html, `<style>${css}</style>`) : html, problems, bytes };
}

/** `extra` as the first thing in the head, before anything the model wrote. */
export function putInHead(html, extra) {
  const head = /<head\b[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + extra + html.slice(head.index + head[0].length);
  return html.replace(/^(<!doctype html[^>]*>\s*(?:<html\b[^>]*>)?)/i, (m) => m + extra);
}
