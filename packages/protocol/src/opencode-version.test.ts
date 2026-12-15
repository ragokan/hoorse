import { expect, test } from "bun:test";
import {
  compareOpenCodeVersion,
  parseOpenCodeVersion,
  TESTED_OPENCODE_VERSION,
} from "./opencode-version.js";

test("parses native CLI output and compares installed OpenCode with the tested minimum", () => {
  expect(TESTED_OPENCODE_VERSION).toBe("2.5.1");
  expect(parseOpenCodeVersion("opencode v2.5.1\n")).toBe("2.5.1");
  expect(compareOpenCodeVersion("2.5.1")).toBe("equal");
  expect(compareOpenCodeVersion("2.5.0")).toBe("older");
  expect(compareOpenCodeVersion("2.5.2")).toBe("newer");
  expect(compareOpenCodeVersion("2.10.0")).toBe("newer");
  expect(compareOpenCodeVersion("3.0.0")).toBe("newer");
});

test("compares prereleases and build metadata against the stable tested minimum", () => {
  expect(compareOpenCodeVersion("opencode v2.5.1+local.build")).toBe("equal");
  expect(compareOpenCodeVersion("2.5.1-beta.1")).toBe("older");
  expect(compareOpenCodeVersion("2.5.2-beta.1")).toBe("newer");
});

test("refuses malformed CLI output and non-semver versions", () => {
  for (const output of [
    "",
    "opencode v2.2",
    "opencode v02.2.6",
    "opencode v2.2.6-01",
    "opencode v2.2.6\nextra",
    "other v2.2.6",
  ]) {
    expect(() => parseOpenCodeVersion(output)).toThrow("Invalid OpenCode version");
  }
});
