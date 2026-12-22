import { existsSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";

import { resolveHoorseHome } from "./hoorse-home.js";
import { removeAfter } from "../../../../test-utils/remove-after.js";
describe("resolveHoorseHome", () => {
  test("resolves HOORSE_HOME without creating it", () => {
    const parent = mkdtempSync(path.join(tmpdir(), "hoorse-home-parent-"));
    using _removal = removeAfter(parent);
    const hoorseHome = path.join(parent, "home");
    expect(resolveHoorseHome({ HOORSE_HOME: hoorseHome })).toBe(hoorseHome);
    expect(existsSync(hoorseHome)).toBe(false);
  });

  test("defaults to the permanent Hoorse home", () => {
    expect(resolveHoorseHome({})).toBe(path.join(homedir(), ".hoorse"));
  });

  // An exported but empty variable must not put keys and logs in whatever folder you are in.
  test("reads a blank HOORSE_HOME as unset", () => {
    for (const blank of ["", "  "]) {
      expect(resolveHoorseHome({ HOORSE_HOME: blank })).toBe(path.join(homedir(), ".hoorse"));
    }
  });
});
