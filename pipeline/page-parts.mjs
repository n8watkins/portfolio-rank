// Finds the parts of a page's HTML that the discovery checks (./discovery/check.mjs) and linksOf (./health.mjs)
// read, going through the page once for each kind of part. Every function here gives exactly what the pattern it
// names gives on the whole page (tests/page-parts.test.mjs compares the two).
// The text, the title and the controls are read by ./page-controls.mjs, in one pass too.

/**
 * Where `re` (with the flag g) matches first at or after a place, for places asked for in rising order: null once
 * there is none. The page is searched once, however often it is asked.
 */
function nextFrom(text, re) {
  let hit;
  return (from) => {
    if (hit === undefined || (hit && hit.index < from)) {
      re.lastIndex = from;
      hit = re.exec(text);
    }
    return hit;
  };
}

/** The page without its comments, a space in place of each: html.replace(/<!--[\s\S]*?-->/g, " "). */
export function withoutComments(html) {
  let out = "";
  let from = 0;
  for (;;) {
    const open = html.indexOf("<!--", from);
    const end = open < 0 ? -1 : html.indexOf("-->", open + 4);
    if (end < 0) return out + html.slice(from);
    out += `${html.slice(from, open)} `;
    from = end + 3;
  }
}

/**
 * The elements of some names, in page order, each up to the first end tag of its name:
 * html.matchAll(/<(a|b)[^>]*>([\s\S]*?)<\/\1>/gi), as { start, end, inner }.
 * @param {string} html
 * @param {string[]} names in lower case, none of them the beginning of another
 */
export function* elements(html, names) {
  const open = new RegExp(`<(${names.join("|")})`, "gi");
  const tagEnd = nextFrom(html, />/g);
  const endTag = Object.fromEntries(names.map((name) => [name, nextFrom(html, new RegExp(`</${name}>`, "gi"))]));
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const gt = tagEnd(open.lastIndex);
    if (!gt) return;
    const last = endTag[m[1].toLowerCase()](gt.index + 1);
    if (!last) continue;
    open.lastIndex = last.index + last[0].length;
    yield { start: m.index, end: open.lastIndex, inner: html.slice(gt.index + 1, last.index) };
  }
}

/** The page without the elements of some names, a space in place of each (elements). */
export function withoutElements(html, names) {
  let out = "";
  let from = 0;
  for (const e of elements(html, names)) {
    out += `${html.slice(from, e.start)} `;
    from = e.end;
  }
  return out + html.slice(from);
}

/**
 * html.matchAll(re) for a pattern of an opening tag, /<name[^>]*.../gi. What follows the [^>]* is looked for up to
 * the tag's first ">", so a tag that does not match is passed over whole: nothing that begins inside it matches
 * either. What follows may not refer back to the name.
 * @param {string} html
 * @param {RegExp} re
 */
export function* tagMatches(html, re) {
  const open = new RegExp(re.source.slice(0, re.source.indexOf("[^>]")), "gi");
  const tag = new RegExp(re, "iy");
  for (let m = open.exec(html); m; m = open.exec(html)) {
    tag.lastIndex = m.index;
    const hit = tag.exec(html);
    if (hit) {
      open.lastIndex = tag.lastIndex;
      yield hit;
      continue;
    }
    const gt = html.indexOf(">", open.lastIndex);
    if (gt < 0) return;
    open.lastIndex = gt + 1;
  }
}

/** The first of tagMatches, or null: html.match(/<name[^>]*.../i). */
export const tagMatch = (html, re) => tagMatches(html, re).next().value ?? null;
