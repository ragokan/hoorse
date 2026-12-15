// Run only by 49-test-cleanup-interrupted.test.ts. Its test makes a home as test 22 does and waits to be
// interrupted. Its signal listener starts a status poll's CLI at the moment of the signal, as that poll does while a
// daemon starts: a CLI a test starts as its run is interrupted must not outlive the run. The listener is
// removed when it runs, so the cleanup's re-sent signal ends the process as it would without this listener.
import { test } from "bun:test";
import { testDirectory } from "../helpers/cleanup.ts";
import { readDaemonStatus } from "../helpers/process.ts";

test("polls a daemon's status until the run is interrupted", async () => {
  const home = await testDirectory("hoorse-stop-daemon-");
  // The preload's listener is registered first, so the cleanup has begun when this one runs.
  process.once("SIGTERM", () => {
    readDaemonStatus(home).catch(() => {});
  });
  console.log("STARTED []");
  await new Promise(() => {});
}, 60_000);
