import { fileURLToPath } from "node:url";
import { expect, test } from "bun:test";
import { ARKTYPE_PRELOAD, daemonLaunchCommand } from "./runtime.js";

test("source mode launches the daemon with the running Bun, not the bun on PATH", () => {
  expect(daemonLaunchCommand()).toEqual({
    command: process.execPath,
    args: [
      "--preload",
      ARKTYPE_PRELOAD,
      fileURLToPath(new URL("./daemon-process.ts", import.meta.url)),
    ],
  });
});

test("source mode preloads a file that exists", () => {
  expect(Bun.file(ARKTYPE_PRELOAD).size).toBeGreaterThan(0);
});
