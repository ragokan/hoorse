// The package check for test fakes (scripts/check-package-fakes.mjs).
//   node --test scripts/check-package-fakes.test.mjs        (run from packages/app, through rb.sh)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FAKE_MARKS, fakesIn } from "./check-package-fakes.mjs";

test("a binary with a fake's text fails, one without passes", () => {
  assert.deepEqual(fakesIn(Buffer.from("x runDaemon needs a home y")), ["runDaemon needs a home"]);
  assert.deepEqual(fakesIn(Buffer.from("HoorseLocalDaemon.execFile")), []);
});

test("every mark is still in the fake it names, so renaming a message cannot blind the check", () => {
  const sources = ["hoorse-local-daemon", "hoorse-secure-store"].map((crate) =>
    readFileSync(new URL(`../native/${crate}/src/fake.rs`, import.meta.url), "utf8"),
  );
  for (const mark of FAKE_MARKS) assert.equal(sources.filter((source) => source.includes(mark)).length, 1, mark);
});
