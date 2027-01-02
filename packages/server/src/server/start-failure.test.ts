import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, onTestFinished } from "bun:test";
import { clearStartFailure, readStartFailure, recordStartFailure } from "./start-failure.js";

test("keeps the last start failure as redacted text until a start clears it", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "hoorse-start-failure-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  expect(await readStartFailure(home)).toBeNull();
  await recordStartFailure(home, new Error("Refusing: --password hunter2 was rejected"));
  const recorded = await readStartFailure(home);
  expect(recorded?.reason).toContain("Refusing");
  expect(recorded?.reason).not.toContain("hunter2");
  await clearStartFailure(home);
  expect(await readStartFailure(home)).toBeNull();
});
