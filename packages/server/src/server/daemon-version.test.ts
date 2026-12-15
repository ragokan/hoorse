import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DaemonVersionResolutionError, resolveDaemonVersion } from "./daemon-version.js";

const createdDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "hoorse-daemon-version-"));
  createdDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of createdDirs.splice(0, createdDirs.length)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function moduleUnder(packageJson: Record<string, string>): string {
  const root = createTempDir();
  writeFileSync(path.join(root, "package.json"), JSON.stringify(packageJson), "utf8");
  const nestedDir = path.join(root, "dist", "server");
  mkdirSync(nestedDir, { recursive: true });
  return pathToFileURL(path.join(nestedDir, "index.js")).href;
}

describe("resolveDaemonVersion", () => {
  it("resolves server version by walking up to @hoorse/server package.json", () => {
    expect(resolveDaemonVersion(moduleUnder({ name: "@hoorse/server", version: "9.8.7" }))).toBe(
      "9.8.7",
    );
  });

  it.each([
    ["metadata cannot be resolved", { name: "not-hoorse-server", version: "1.2.3" }],
    ["version is missing", { name: "@hoorse/server" }],
  ])("throws when @hoorse/server %s", (_case, packageJson) => {
    expect(() => resolveDaemonVersion(moduleUnder(packageJson))).toThrow(
      DaemonVersionResolutionError,
    );
  });
});
