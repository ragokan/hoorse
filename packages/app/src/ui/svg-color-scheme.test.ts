import { expect, test } from "nsh/test";
import { applyCssColorScheme, applySvgColorScheme, svgDataUriForScheme } from "./svg-color-scheme";

/** A favicon as projects ship it: black on light, white in dark mode. */
const FIXTURE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><style>
  .mark { fill: black; }
  @media (prefers-color-scheme: dark) {
    .mark { fill: white; }
  }
  @media (prefers-color-scheme: light) { .bg { fill: gainsboro; } }
</style><rect class="bg" width="32" height="32"/><path class="mark" d="M8 8h16v16H8z"/></svg>`;

const compact = (s: string) => s.replace(/\s+/g, " ").trim();

test("dark: the dark block's rules stay in place after the base rule, the light block goes", () => {
  const out = applySvgColorScheme(FIXTURE_SVG, "dark");
  expect(compact(out)).toContain("<style> .mark { fill: black; } .mark { fill: white; } </style>");
  expect(out).not.toContain("@media");
  expect(out).toContain('<path class="mark"');
});

test("light: the light block's rules stay, the dark block goes", () => {
  const out = compact(applySvgColorScheme(FIXTURE_SVG, "light"));
  expect(out).toContain(".mark { fill: black; } .bg { fill: gainsboro; }");
  expect(out).not.toContain("white");
});

test("query forms: screen and, only, not, lists; other media queries are left alone", () => {
  expect(compact(applyCssColorScheme("@media screen and (prefers-color-scheme: dark) { a { b: c } }", "dark"))).toBe("a { b: c }");
  expect(compact(applyCssColorScheme("@media only screen and (prefers-color-scheme:dark){a{b:c}}", "dark"))).toBe("a{b:c}");
  expect(compact(applyCssColorScheme("@media not (prefers-color-scheme: dark) { a { b: c } }", "dark"))).toBe("");
  expect(compact(applyCssColorScheme("@media (prefers-color-scheme: light), (prefers-color-scheme: dark) { a { b: c } }", "dark"))).toBe("a { b: c }");
  const other = "@media (min-width: 64px) { a { b: c } }";
  expect(applyCssColorScheme(other, "dark")).toBe(other);
  const mixed = "@media (min-width: 64px) and (prefers-color-scheme: dark) { a { b: c } }";
  expect(applyCssColorScheme(mixed, "dark")).toBe(mixed);
});

test("braces in comments and strings do not end a block; an unbalanced block is left as it is", () => {
  const css = `@media (prefers-color-scheme: dark) { /* } */ a::after { content: "}"; fill: white } } b { c: d }`;
  expect(compact(applyCssColorScheme(css, "dark"))).toBe(`/* } */ a::after { content: "}"; fill: white } b { c: d }`);
  const broken = "@media (prefers-color-scheme: dark) { a { b: c }";
  expect(applyCssColorScheme(broken, "dark")).toBe(broken);
});

test("data URIs: base64 (UTF-8) and URL-encoded SVGs are rewritten; other URIs pass", () => {
  const withText = FIXTURE_SVG.replace("</svg>", "<title>Café</title></svg>");
  const bytes = new TextEncoder().encode(withText);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  const b64 = `data:image/svg+xml;base64,${btoa(binary)}`;
  const out = svgDataUriForScheme(b64, "dark");
  expect(out.startsWith("data:image/svg+xml,")).toBe(true);
  const svg = decodeURIComponent(out.slice("data:image/svg+xml,".length));
  expect(svg).not.toContain("@media");
  expect(svg).toContain("Café");
  expect(compact(svg)).toContain(".mark { fill: black; } .mark { fill: white; }");
  const encoded = `data:image/svg+xml,${encodeURIComponent(FIXTURE_SVG)}`;
  expect(decodeURIComponent(svgDataUriForScheme(encoded, "dark").slice(19))).not.toContain("@media");
  const plain = `data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg'/>")}`;
  expect(svgDataUriForScheme(plain, "dark")).toBe(plain);
  expect(svgDataUriForScheme("data:image/png;base64,iVBORw0KGgo=", "dark")).toBe("data:image/png;base64,iVBORw0KGgo=");
  expect(svgDataUriForScheme("data:image/svg+xml;base64,%%%", "dark")).toBe("data:image/svg+xml;base64,%%%");
});