// scripts/trustme-words.mjs: what counts as Trustme saying Hoorse in a built bundle.
//   node --test scripts/trustme-words.test.mjs        (run from packages/app)
import assert from "node:assert/strict";
import { test } from "node:test";
import { hoorseWords } from "./trustme-words.mjs";

test("a text that names Hoorse is found, with what surrounds it", () => {
  const hits = hoorseWords('x={title:`Hoorse notification test`},y="Remove this project from Hoorse?"');
  assert.equal(hits.length, 2);
  assert.match(hits[0], /Hoorse notification test/);
  assert.match(hits[1], /Remove this project from Hoorse\?/);
  assert.deepEqual(hoorseWords("Notifications are turned off for Hoorse's app"), ["Notifications are turned off for Hoorse's app"]);
});

test("identifiers, storage keys and the strings no Trustme screen shows are not", () => {
  const bundle = [
    "function HoorseApp(){}",
    "let isHoorse=1,k=`@hoorse:dev/route`,s=`hoorse-logo`",
    "Jp=x4?.desktopProfile.appName??`Hoorse`",
    'boe(e)==="Hoorse Beta"',
    "e3e={channel:`stable`,appName:`Hoorse`},t3e={channel:`beta`,appName:`Hoorse Beta`}",
    "d=`/Users/fake/Library/Application Support/Hoorse`",
    "upe=`Hoorse Probe Missing Family`",
    "{accessibilityLabel:`Hoorse on GitHub`,children:`Hoorse on GitHub`}",
  ].join(";");
  assert.deepEqual(hoorseWords(bundle), []);
  // A listed string only covers itself: the word elsewhere in the same file still counts.
  assert.equal(hoorseWords(bundle + ";m=`Welcome to Hoorse`").length, 1);
});