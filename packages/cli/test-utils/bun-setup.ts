// oxlint-disable-next-line import/no-unassigned-import -- Apply the shared Bun preload.
import "../../../test-utils/bun-setup";
import { afterAll, afterEach, beforeEach, setDefaultTimeout } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, resolve, join } from "node:path";
import {
  beginTest,
  cleanUpAfterTest,
  cleanUpOnInterruption,
  removeFileDirectories,
  removeWhenFileEnds,
} from "../tests/helpers/cleanup.ts";

// CLI tests may invoke commands without selectors. Give each isolated file its
// own home so discovery and subprocesses cannot reach a developer's daemon.
// Every CLI test starts the CLI or a daemon as a child process, as the server's tests do, so it gets
// the server's 30 s default: the root's 5 s covers a quiet machine and not a busy runner.
setDefaultTimeout(30_000);
const home = mkdtempSync(join(tmpdir(), "hoorse-cli-bun-test-"));
removeWhenFileEnds(home);
for (const key of Object.keys(process.env)) {
  if (key.startsWith("HOORSE_")) delete process.env[key];
}
process.env.HOME = home;
process.env.HOORSE_HOME = home;
process.env.PATH = [resolve(import.meta.dir, "../../../node_modules/.bin"), process.env.PATH]
  .filter(Boolean)
  .join(delimiter);
afterAll(removeFileDirectories);
// Nothing a test starts outlives it, whether it passes, fails, times out or is interrupted.
beforeEach(beginTest);
afterEach(cleanUpAfterTest);
cleanUpOnInterruption();
