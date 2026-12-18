// What a person can read in Trustme's first run, sign-in, devices and error words: none of it says Hoorse. Every quoted phrase of src/trustme/connect/
// (the words that reach a screen) is scanned; the dev entries and tests are not part of the app.
//   node --test scripts/trustme-connect-words.test.mjs        (run from packages/app, through rb.sh)
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const dir = new URL("../src/trustme/connect/", import.meta.url);

test("no phrase in Trustme's connection screens, errors or labels names Hoorse", () => {
  const files = readdirSync(dir).filter((name) => /\.(ts|tsx)$/.test(name));
  assert.ok(files.includes("sign-in.tsx") && files.includes("devices.tsx") && files.includes("hand-off.ts"));
  for (const name of files) {
    const source = readFileSync(new URL(name, dir), "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
    const phrases = [...source.matchAll(/(["`])((?:\\.|(?!\1).)*?)\1/g)].map((match) => match[2]).filter((text) => /\s/.test(text));
    for (const text of phrases) assert.equal(/hoorse/i.test(text), false, `${name}: ${text}`);
  }
});

test("the sign-in screen reads as Trustme's: it says Sign in to Trustme and names no server, host or password", () => {
  const source = readFileSync(new URL("sign-in.tsx", dir), "utf8");
  assert.match(source, /Sign in to Trustme/);
  const jsxText = [...source.matchAll(/>\s*([A-Z][^<>{}\n]+?)\s*</g)].map((match) => match[1]);
  assert.ok(jsxText.length >= 4, "the screen's text was found");
  for (const text of jsxText) assert.equal(/server|host|password|address|hoorse/i.test(text), false, text);
});
