// Text weight rules: every weight in packages/app/src comes from ui/design/weights.ts (the text and code tables).
// A raw weight class or a numeric fontWeight anywhere else would bypass the module.
//   node --test scripts/weights.test.mjs   (run from packages/app; scripts/test-scripts.sh and CI run it)
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const SRC = new URL("../src/", import.meta.url);
const MODULE = "ui/design/weights.ts";

function sourceFiles(dir = SRC) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const url = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
    if (entry.isDirectory()) out.push(...sourceFiles(url));
    else if (entry.isFile() && /\.tsx?$/.test(entry.name)) out.push(url);
  }
  return out;
}

const NAMES = "(?:thin|extralight|light|regular|normal|book|medium|semibold|bold|extrabold|black)";
/** What the guard refuses outside the module, with the fix. */
export const RULES = [
  { name: "a weight class", fix: "weightClass(name)", pattern: new RegExp(`\\bfont-${NAMES}\\b`) },
  { name: "a numeric weight class", fix: "weightClass(name)", pattern: /\bfont-\[\s*\d/ },
  { name: "a weight variable class", fix: "weightClass(name)", pattern: /\bfont-(?:\[\s*var\(|\(\s*number:)/ },
  { name: "a numeric fontWeight", fix: "weightValue(name) or codeFontStyle().fontWeight", pattern: /\bfontWeight\s*:\s*["'`]?\d/ },
  { name: "a named fontWeight", fix: "weightValue(name) or codeFontStyle().fontWeight", pattern: new RegExp(`\\bfontWeight\\s*:\\s*["'\`]?(?:${NAMES}|bolder|lighter|semi|demi|ultra|heavy)`, "i") },
  { name: "a numeric font_weight", fix: "the weights module", pattern: /\bfont_weight\s*[:=]\s*\d/ },
];

/** The hits of the rules in one source text: [line, rule name]. */
export function weightHits(text) {
  const hits = [];
  text.split("\n").forEach((line, index) => {
    for (const rule of RULES) if (rule.pattern.test(line)) hits.push([index + 1, rule.name]);
  });
  return hits;
}

test("no raw weight class or numeric fontWeight outside ui/design/weights.ts", () => {
  const hits = [];
  for (const file of sourceFiles()) {
    const path = file.pathname.slice(SRC.pathname.length);
    if (path === MODULE || /\.test\.tsx?$/.test(path)) continue;
    for (const [line, name] of weightHits(readFileSync(file, "utf8"))) hits.push(`${path}:${line} ${name}`);
  }
  assert.deepEqual(hits, [], "use weightClass()/weightValue() from ui/design/weights.ts");
});

test("the guard catches each kind of raw weight", () => {
  const bad = [
    '<Text class="font-medium text-foreground" />',
    "<Text class={`font-[550] x`} />",
    '<Text class="font-[var(--w)]" />',
    '<Text class="font-(number:--w)" />',
    '<Text style={{ fontWeight: "600" }} />',
    '<Text style={{ fontWeight: "bold" }} />',
    "const style = { fontWeight: 'semibold' };",
    "const style = { fontWeight: 600 };",
    "{ font_weight: 600 }",
  ];
  for (const text of bad) assert.ok(weightHits(text).length > 0, text);
  const good = ['<Text class={weightClass("medium")} />', "<Text class=\"font-mono\" />", "style={{ fontWeight: codeFontStyle().fontWeight }}"];
  for (const text of good) assert.deepEqual(weightHits(text), [], text);
});

/** The module's weight table as written, `{ name: number }`. */
function moduleTable(name) {
  const source = readFileSync(new URL(MODULE, SRC), "utf8");
  const match = new RegExp(`export const ${name} = \\{([^}]*)\\}`).exec(source);
  assert.ok(match, `${name} not found in ${MODULE}`);
  return Object.fromEntries([...match[1].matchAll(/(\w+):\s*(\d+)/g)].map(([, key, value]) => [key, Number(value)]));
}

test("nsh.json tailwind.fontWeight equals the module's base table", () => {
  const nsh = JSON.parse(readFileSync(new URL("../nsh.json", import.meta.url), "utf8"));
  assert.deepEqual(nsh.tailwind.fontWeight, moduleTable("WEIGHT_BASE"));
});
