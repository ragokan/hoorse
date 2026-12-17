import { expect, test } from "bun:test";
import { meetsMinimum } from "./delegation/service";
import {
  compareOpenCodeVersion,
  InvalidOpenCodeVersionError,
  TESTED_OPENCODE_VERSION,
} from "./opencode-version";

test("versions order against the tested release", () => {
  const [major, minor, patch] = TESTED_OPENCODE_VERSION.split(".").map(Number);
  const cases: [string, string][] = [
    [TESTED_OPENCODE_VERSION, "equal"],
    [`opencode v${TESTED_OPENCODE_VERSION}`, "equal"],
    [`${TESTED_OPENCODE_VERSION}+build.5`, "equal"],
    [`${TESTED_OPENCODE_VERSION}-beta`, "older"],
    [`${major}.${minor}.${patch! + 1}-beta`, "newer"],
    [patch ? `${major}.${minor}.${patch - 1}` : `${major}.${minor! - 1}.99`, "older"],
    [`${major}.${minor! + 5}.0`, "newer"],
    [`${major! + 1}.0.0`, "newer"],
    [`${major! - 1}.99.99`, "older"],
  ];
  for (const [version, expected] of cases)
    expect([version, compareOpenCodeVersion(version)]).toEqual([version, expected]);
});

test("a core number too large to order is an invalid version, not a crash", () => {
  for (const version of ["99999999999999999999.0.0", "2.5.99999999999999999999"]) {
    expect(() => compareOpenCodeVersion(version)).toThrow(InvalidOpenCodeVersionError);
    expect(meetsMinimum(version)).toBe(false);
  }
  expect(compareOpenCodeVersion("9999999999999999999.0.0")).toBe("newer");
});
