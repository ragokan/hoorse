import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";

import { resolveHoorseHome } from "./hoorse-home.js";
describe("resolveHoorseHome", () => {
  test("resolves HOORSE_HOME without creating it", () => {
    const parent = mkdtempSync(path.join(tmpdir(), "hoorse-home-parent-"));
    const hoorseHome = path.join(parent, "home");
    try {
      expect(resolveHoorseHome({ HOORSE_HOME: hoorseHome })).toBe(hoorseHome);
      expect(existsSync(hoorseHome)).toBe(false);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  test("defaults to the permanent Hoorse home", () => {
    expect(resolveHoorseHome({})).toBe(path.join(homedir(), ".hoorse"));
  });
});
