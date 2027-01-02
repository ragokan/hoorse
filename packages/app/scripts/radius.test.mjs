// Radius rules for packages/app/src (Trustme included): every corner radius is a token of src/ui/design/radius.ts.
//   node --test scripts/radius.test.mjs   (run from packages/app)
// - no full-radius class (the owner, 2026-12-16: no rounded-full), and no radius of Default above 12;
// - a class names a radius only as rounded[-side]-(--radius-<name>) with <name> in the table (rounded-none resets);
// - no raw radius number: no rounded-lg/-[8px], no sizingClass("rounded", ...), no numeric borderRadius / radius field;
// - theme.json and trustme-theme.json carry exactly the table's radius tokens;
// - a corner style gives every part a radius and leaves the marks alone;
// - no token is unused, and the numbered ones (a part's second sizes, kept so nothing moved) only lose uses.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const { CORNER_STYLES, RADIUS, RADIUS_MAX, RADIUS_PARTS, radiusTokens } = await import("../src/ui/design/radius.ts");

const APP = new URL("../", import.meta.url);
const SRC = new URL("src/", APP);
const MODULE = "ui/design/radius.ts";
// The count of uses of numbered tokens (`card-8`) today: lower it when sites take the part's plain name, never raise it.
const NUMBERED_USES_MAX = 147;

function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const url = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
    if (entry.isDirectory()) out.push(...sourceFiles(url));
    else if (entry.isFile() && /\.(tsx?|mjs)$/.test(entry.name)) out.push(url);
  }
  return out;
}

/** Every code line (comments left out) of the app's sources, with where it is. */
function codeLines() {
  const files = [...sourceFiles(SRC), ...sourceFiles(new URL("dev/", APP)), new URL("App.tsx", APP)];
  const out = [];
  for (const file of files) {
    const name = file.pathname.slice(APP.pathname.length);
    if (name === "src/" + MODULE) continue;
    readFileSync(file, "utf8").split("\n").forEach((text, index) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(text)) return;
      out.push({ name, line: index + 1, text });
    });
  }
  return out;
}

const where = (hits) => hits.map((hit) => hit.name + ":" + hit.line + ": " + hit.text.trim().slice(0, 120));
const names = Object.keys(RADIUS);

test("no full-radius utility class remains in packages/app/src", () => {
  const retired = ["rounded", "full"].join("-");
  const hits = [];
  for (const file of sourceFiles(SRC)) {
    if (readFileSync(file, "utf8").includes(retired)) hits.push(file.pathname.slice(SRC.pathname.length));
  }
  assert.deepEqual(hits, []);
});

test("Default holds no radius above 12, and a card is at least a button", () => {
  assert.equal(RADIUS_MAX, 12);
  for (const [name, value] of Object.entries(RADIUS)) {
    assert.ok(Number.isFinite(value) && value >= 0 && value <= 12, name + " is " + value + ": a radius is 0 to 12");
  }
  assert.ok(RADIUS.card >= RADIUS.button, "a button is never rounder than a card");
});

test("every other corner style gives each part one radius, its second sizes too, and no mark", () => {
  for (const { id, radii } of CORNER_STYLES) {
    const tokens = radiusTokens(id);
    if (radii) assert.deepEqual(Object.keys(radii).sort(), [...RADIUS_PARTS].sort(), id);
    for (const [name, value] of Object.entries(RADIUS)) {
      const part = RADIUS_PARTS.find((known) => name === known || new RegExp("^" + known + "-\\d+$").test(name));
      assert.equal(tokens["radius-" + name], ((part && radii?.[part]) ?? value) + "px", id + " " + name);
    }
  }
});

const CLASS = /(?<![\w-])((?:[\w-]+:)*)rounded(?:-(t|r|b|l|s|e|tl|tr|br|bl|ss|se|ee|es))?(-[^\s"'`}]+)?(?![\w-])/g;

test("a class names a radius only by a token of src/ui/design/radius.ts", () => {
  const wrong = [];
  for (const line of codeLines()) {
    for (const [all, , , rest] of line.text.matchAll(CLASS)) {
      if (rest === "-none") continue;
      const token = rest && /^-\(--radius-([a-z0-9-]+)\)$/.exec(rest);
      if (!token || !names.includes(token[1])) wrong.push({ ...line, text: all + "  <- " + line.text });
    }
  }
  assert.deepEqual(where(wrong), []);
});

test("no radius is built from a number: not by sizingClass, layoutClass or a template", () => {
  const raw = /(?:sizingClass|layoutClass|pinSize)\(\s*["'`]rounded|["'`]rounded-\$\{|["'`]rounded["'`]\s*[,)]/;
  assert.deepEqual(where(codeLines().filter((line) => raw.test(line.text))), []);
});

test("no inline radius is a number: it is a token, a circle's half or the project icon's", () => {
  // A corner radius: a style's borderRadius / cornerRadius, a geometry's \`radius:\` or a CORNER_RADIUS constant. (An arc's own \`radius\` is a drawing's.)
  const field = /(?:\b(?:border|corner)[A-Za-z]*Radius|\bradius(?=\s*:))\s*[:=]\s*([^,;}]+)/g;
  const allowed = /token\("radius-[a-z0-9-]+"\)|circleRadius\(|projectIconRadius\(|RADIUS\b/;
  const wrong = [];
  for (const line of codeLines()) {
    for (const [, value] of line.text.matchAll(field)) {
      if (/\d/.test(value) && !allowed.test(value)) wrong.push(line);
    }
    if (/\b[A-Z_]*(?:CORNER|BORDER)_RADIUS[A-Z_]*\s*=\s*\d/.test(line.text)) wrong.push(line);
  }
  assert.deepEqual(where(wrong), []);
});

test("theme.json and trustme-theme.json hold the table's radius tokens, and no other", () => {
  for (const file of ["theme.json", "trustme-theme.json"]) {
    const theme = JSON.parse(readFileSync(new URL(file, APP), "utf8")).cssVars.theme;
    const found = Object.fromEntries(Object.entries(theme).filter(([key]) => key.startsWith("radius-")));
    const expected = Object.fromEntries(names.map((name) => ["radius-" + name, RADIUS[name] + "px"]));
    assert.deepEqual(found, expected, file + " is generated: bun src/ui/appearance/generate-theme-json.ts");
  }
});

test("every radius token is used, and the numbered ones only lose uses", () => {
  const uses = Object.fromEntries(names.map((name) => [name, 0]));
  for (const line of codeLines()) {
    for (const [, name] of line.text.matchAll(/\(--radius-([a-z0-9-]+)\)/g)) if (name in uses) uses[name]++;
    for (const [, name] of line.text.matchAll(/token\("radius-([a-z0-9-]+)"\)/g)) if (name in uses) uses[name]++;
    for (const [, name] of line.text.matchAll(/\bradiusClass\("([a-z0-9-]+)"/g)) if (name in uses) uses[name]++;
    for (const [, touch, pointer] of line.text.matchAll(/sizingRadius\(\{\s*touch:\s*"([a-z0-9-]+)",\s*pointer:\s*"([a-z0-9-]+)"/g)) {
      if (touch in uses) uses[touch]++;
      if (pointer in uses) uses[pointer]++;
    }
    for (const [, name] of line.text.matchAll(/\bRADIUS(?:\.([a-z]+)|\["([a-z0-9-]+)"\])/g)) {
      const key = name ?? line.text.match(/RADIUS\["([a-z0-9-]+)"\]/)?.[1];
      if (key in uses) uses[key]++;
    }
  }
  assert.deepEqual(names.filter((name) => uses[name] === 0), [], "a token with no use: delete it");
  const numbered = names.filter((name) => RADIUS_PARTS.includes(name.replace(/-\d+$/, "")) && /\d$/.test(name)).reduce((sum, name) => sum + uses[name], 0);
  assert.ok(numbered <= NUMBERED_USES_MAX, "numbered radii are used " + numbered + " times, over " + NUMBERED_USES_MAX + ": use the part's plain name (button, card, row, chip, ...)");
  if (numbered < NUMBERED_USES_MAX) assert.fail("numbered radii are used " + numbered + " times: lower NUMBERED_USES_MAX in scripts/radius.test.mjs to " + numbered);
});
