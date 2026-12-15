// Run only by 49-test-cleanup-interrupted.test.ts. It runs one CLI command and passes, so the run ends on its
// own: no signal and no exit call. The CLI's temporary HOME must still be gone when that run has ended.
import { test } from "bun:test";
import assert from "node:assert";
import { runLocalHoorse } from "../helpers/local-cli.ts";

test("runs the CLI and passes", async () => {
  const help = await runLocalHoorse(["--help"]);
  assert.strictEqual(help.exitCode, 0, help.stderr.toString());
});
