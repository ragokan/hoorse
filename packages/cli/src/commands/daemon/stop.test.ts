import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Command } from "commander";
import { runStopCommand } from "./stop.js";
import { removeAfter } from "../../../../../test-utils/remove-after.js";

test.each([
  { expectedPid: "500" },
  { expectedStartedAt: "2026-10-30T09:00:00.000Z" },
  { expectedPid: "0", expectedStartedAt: "2026-10-30T09:00:00.000Z" },
  { expectedPid: "1.5", expectedStartedAt: "2026-10-30T09:00:00.000Z" },
  { expectedPid: "not-a-pid", expectedStartedAt: "2026-10-30T09:00:00.000Z" },
  { expectedPid: "500", expectedStartedAt: "not-a-time" },
])("rejects an incomplete or invalid expected identity: %j", async (identity) => {
  const home = await mkdtemp(path.join(tmpdir(), "hoorse-stop-"));
  using _removal = removeAfter(home);
  await expect(
    runStopCommand(
      {
        daemonTarget: { home },
        identity: { name: "hoorse", channel: "stable" } as const,
        ...identity,
      },
      new Command("stop"),
    ),
  ).rejects.toMatchObject({ code: "INVALID_OPTIONS" });
});
test("stopping an empty local home needs no network connection", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "hoorse-stop-"));
  using _removal = removeAfter(home);
  const result = await runStopCommand(
    { daemonTarget: { home }, identity: { name: "hoorse", channel: "stable" } as const },
    new Command("stop"),
  );
  expect(result.data.action).toBe("not_running");
});
