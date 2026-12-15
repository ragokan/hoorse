import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decodeDaemonPublicKey, deriveE2eePublicKey } from "@hoorse/client/e2ee";
import { nobleE2eePrimitives } from "@hoorse/client/e2ee/noble";
import { E2EE_KEY_FILENAME, E2eeKeyFileError, loadOrCreateE2eeKey } from "./e2ee-key.js";
import { createPrivateFileExclusive } from "./private-files.js";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function freshHome(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "hoorse-e2ee-key-"));
  homes.push(directory);
  return path.join(directory, ".hoorse");
}

test("the first start creates a 0600 key file and later starts reuse it", async () => {
  const hoorseHome = freshHome();
  const created = await loadOrCreateE2eeKey(hoorseHome);
  const file = path.join(hoorseHome, E2EE_KEY_FILENAME);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(statSync(hoorseHome).mode & 0o777).toBe(0o700);
  const stored = JSON.parse(readFileSync(file, "utf8"));
  expect(Object.keys(stored).sort()).toEqual(["publicKey", "secretKey", "version"]);
  expect(decodeDaemonPublicKey(stored.publicKey)).toEqual(created.publicKey);
  expect(deriveE2eePublicKey(created.secretKey, nobleE2eePrimitives)).toEqual(created.publicKey);

  const reused = await loadOrCreateE2eeKey(hoorseHome);
  expect(reused.publicKey).toEqual(created.publicKey);
  expect(reused.secretKey).toEqual(created.secretKey);
  expect(readFileSync(file, "utf8")).toBe(`${JSON.stringify(stored)}\n`);
});

test("two starts racing to create the key end up with the same key", async () => {
  const hoorseHome = freshHome();
  const keys = await Promise.all([1, 2, 3, 4].map(() => loadOrCreateE2eeKey(hoorseHome)));
  for (const key of keys) expect(key.publicKey).toEqual(keys[0]!.publicKey);
  expect(Bun.spawnSync(["ls", "-A", hoorseHome]).stdout.toString().trim()).toBe(E2EE_KEY_FILENAME);
});

test("a loose mode on an existing key file is tightened with a warning", async () => {
  const hoorseHome = freshHome();
  const warnings: Array<[unknown, unknown]> = [];
  const logger = {
    warn: (fields: unknown, message: unknown) => void warnings.push([fields, message]),
  };
  await loadOrCreateE2eeKey(hoorseHome, logger as never);
  expect(warnings).toEqual([]);
  const file = path.join(hoorseHome, E2EE_KEY_FILENAME);
  Bun.spawnSync(["chmod", "644", file]);
  await loadOrCreateE2eeKey(hoorseHome, logger as never);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(warnings).toEqual([
    [
      { file: E2EE_KEY_FILENAME, previousMode: "0644" },
      expect.stringContaining("Restricted the daemon key file to 0600"),
    ],
  ]);
  await loadOrCreateE2eeKey(hoorseHome, logger as never);
  expect(warnings).toHaveLength(1);
});

test("an unusable key file is reported and never replaced", async () => {
  const hoorseHome = freshHome();
  const original = await loadOrCreateE2eeKey(hoorseHome);
  const file = path.join(hoorseHome, E2EE_KEY_FILENAME);
  const other = await loadOrCreateE2eeKey(freshHome());
  for (const text of [
    "not json",
    JSON.stringify({ version: 2, secretKey: "x", publicKey: "y" }),
    JSON.stringify({ version: 1, secretKey: "short", publicKey: "short" }),
    // Halves from two different keys.
    readFileSync(file, "utf8").replace(
      JSON.parse(readFileSync(file, "utf8")).publicKey,
      Buffer.from(other.publicKey).toString("base64url"),
    ),
  ]) {
    writeFileSync(file, text);
    await expect(loadOrCreateE2eeKey(hoorseHome)).rejects.toThrow(E2eeKeyFileError);
    expect(readFileSync(file, "utf8")).toBe(text);
  }
  expect(original.publicKey).not.toEqual(other.publicKey);
});

test("an exclusive private file keeps whichever writer got there first", async () => {
  const hoorseHome = freshHome();
  const file = path.join(hoorseHome, "exclusive.json");
  expect(await createPrivateFileExclusive(file, "first")).toBe(true);
  expect(await createPrivateFileExclusive(file, "second")).toBe(false);
  expect(readFileSync(file, "utf8")).toBe("first");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  // No temporary file is left behind.
  expect(Bun.spawnSync(["ls", "-A", hoorseHome]).stdout.toString().trim()).toBe("exclusive.json");
});
