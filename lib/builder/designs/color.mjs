// Accent colours for the builder's designs, checked for contrast. A page's
// accent starts from the person's name (a hue that never changes between
// renders) or from the design's own colour, and the owner may set one of
// their own; theirs is used in each light or dark mode only where it reads
// against that mode's background (WCAG AA, 4.5:1), otherwise the starting
// colour is. Pure.
import { hueOf } from "./parts.mjs";

const hex2 = (n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");

/** "#rrggbb" as [r, g, b] in 0-255. */
export function hexToRgb(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

/** WCAG relative luminance of a "#rrggbb". */
export function luminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two "#rrggbb" colours, 1 to 21. */
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

function oklchToLinear(L, C, h) {
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

/** An OKLCH colour as "#rrggbb", its chroma lowered until it fits in sRGB. */
export function oklchToHex(L, C, h) {
  let c = C;
  let lin = oklchToLinear(L, c, h);
  while (c > 0 && lin.some((v) => v < -0.0005 || v > 1.0005)) {
    c = Math.max(0, c - 0.005);
    lin = oklchToLinear(L, c, h);
  }
  const g = lin.map((v) => {
    const x = Math.min(1, Math.max(0, v));
    return 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
  });
  return `#${g.map(hex2).join("")}`;
}

/**
 * An OKLCH colour of hue `h` that reads at 4.5:1 against every colour in
 * `against`: starts at lightness L and moves darker (light backgrounds) or
 * lighter (dark ones) until it does.
 */
export function readableHue(h, { L, C, against, dark }) {
  for (let l = L; l >= 0.05 && l <= 0.97; l += dark ? 0.01 : -0.01) {
    const hex = oklchToHex(l, C, h);
    if (against.every((bg) => contrast(hex, bg) >= 4.5)) return hex;
  }
  return dark ? "#ffffff" : "#000000";
}

/**
 * The accent of one page in each mode: { light, dark, own } where `own`
 * says whether the owner's colour was used in each mode.
 *   start: "name" (a hue from the person's name) or a pair of "#rrggbb"
 *   light/dark: { L, C, against } for the name hue, and the backgrounds
 *   (and text-on-accent colours) the accent must read against.
 */
export function pageAccent({ name, accent }, { start = "name", light, dark }) {
  const h = hueOf(name);
  const base = {
    light: start === "name" ? readableHue(h, { ...light, dark: false }) : start.light,
    dark: dark ? (start === "name" ? readableHue(h, { ...dark, dark: true }) : start.dark) : null,
  };
  const fits = (mode) => accent && mode && mode.against.every((bg) => contrast(accent, bg) >= 4.5);
  return {
    light: fits(light) ? accent : base.light,
    dark: dark ? (fits(dark) ? accent : base.dark) : null,
    own: { light: Boolean(fits(light)), dark: Boolean(dark && fits(dark)) },
  };
}
