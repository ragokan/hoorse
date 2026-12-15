// SVG icons that restyle themselves for dark mode with `@media (prefers-color-scheme: dark)` in their
// `<style>` (project favicons). NSH's SVG renderer skips `@media` rules ("The @media rule is not supported.
// Skipped."), so such an icon draws its light look in the dark app. This applies the color-scheme rules the
// way a browser showing the SVG in `scheme` does: a matching block's rules stay in place (so they still come
// after the base rules they override), a non-matching block goes. Other `@media` blocks are left as they are.

export type SvgColorScheme = "light" | "dark";

type Verdict = "match" | "nomatch" | "other";

/** One media query (no commas): `match`/`nomatch` when it only tests the color scheme (and `all`/`screen`). */
function evaluateQuery(query: string, scheme: SvgColorScheme): Verdict {
  let q = query.trim().toLowerCase().replace(/\s+/g, " ");
  let negate = false;
  if (q.startsWith("not ")) {
    negate = true;
    q = q.slice(4);
  } else if (q.startsWith("only ")) {
    q = q.slice(5);
  }
  let result = true;
  let sawScheme = false;
  for (const part of q.split(/ and /)) {
    const condition = part.trim();
    if (condition === "all" || condition === "screen") continue;
    const m = /^\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)$/.exec(condition);
    if (!m) return "other";
    sawScheme = true;
    if (m[1] !== scheme) result = false;
  }
  if (!sawScheme) return "other";
  return result !== negate ? "match" : "nomatch";
}

/** A media query list (comma-separated, any may match). */
function evaluateQueryList(list: string, scheme: SvgColorScheme): Verdict {
  const verdicts = list.split(",").map((query) => evaluateQuery(query, scheme));
  if (verdicts.includes("other")) return "other";
  return verdicts.includes("match") ? "match" : "nomatch";
}

/** The index of the `}` closing the block opened at `open`, skipping comments and strings; -1 if none. */
function blockEnd(css: string, open: number): number {
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    const c = css[i];
    if (c === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end < 0) return -1;
      i = end + 1;
    } else if (c === '"' || c === "'") {
      const end = css.indexOf(c, i + 1);
      if (end < 0) return -1;
      i = end;
    } else if (c === "{") {
      depth++;
    } else if (c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** A stylesheet with its color-scheme `@media` blocks applied for `scheme`. */
export function applyCssColorScheme(css: string, scheme: SvgColorScheme): string {
  let out = "";
  let at = 0;
  const media = /@media\b/gi;
  for (;;) {
    media.lastIndex = at;
    const found = media.exec(css);
    if (!found) break;
    const open = css.indexOf("{", found.index);
    const close = open < 0 ? -1 : blockEnd(css, open);
    if (close < 0) break;
    out += css.slice(at, found.index);
    const verdict = evaluateQueryList(css.slice(found.index + found[0].length, open), scheme);
    if (verdict === "match") out += applyCssColorScheme(css.slice(open + 1, close), scheme);
    else if (verdict === "other") out += css.slice(found.index, close + 1);
    at = close + 1;
  }
  return out + css.slice(at);
}

/** An SVG document with the color-scheme rules of its `<style>` elements applied for `scheme`. */
export function applySvgColorScheme(svg: string, scheme: SvgColorScheme): string {
  if (!/prefers-color-scheme/i.test(svg)) return svg;
  return svg.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, (_, start: string, css: string, end: string) =>
    start + applyCssColorScheme(css, scheme) + end,
  );
}

const SVG_DATA_URI = /^data:image\/svg\+xml((?:;[^,]*)?),/i;
const cache = new Map<string, string>();
const CACHE_LIMIT = 64;

function decodeBase64Utf8(payload: string): string {
  const binary = atob(payload.replace(/\s+/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/**
 * An image URI as it should load in `scheme`: an SVG data URI (base64 or URL-encoded) that has color-scheme
 * rules comes back URL-encoded with them applied; any other URI, or one that does not decode, as it is.
 * Results are kept for the last 64 URIs (sidebar rows repeat the same icon).
 */
export function svgDataUriForScheme(uri: string, scheme: SvgColorScheme): string {
  const m = SVG_DATA_URI.exec(uri);
  if (!m) return uri;
  const key = `${scheme}:${uri}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  let result = uri;
  try {
    const payload = uri.slice(m[0].length);
    const svg = /;base64/i.test(m[1] ?? "") ? decodeBase64Utf8(payload) : decodeURIComponent(payload);
    if (/prefers-color-scheme/i.test(svg)) result = `data:image/svg+xml,${encodeURIComponent(applySvgColorScheme(svg, scheme))}`;
  } catch {
    result = uri;
  }
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
  cache.set(key, result);
  return result;
}