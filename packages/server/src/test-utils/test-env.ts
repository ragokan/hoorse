import path from "node:path";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";

/**
 * Points the test file at its own HOORSE_HOME and returns the cleanup that removes it. The Bun
 * preload runs once per `--isolate` file and registers the cleanup as an `afterAll`: Bun's test
 * runner never emits process "exit", so an exit hook left every file's home behind.
 */
export function applyServerTestEnv(): () => void {
  const hoorseHome = mkdtempSync(path.join(os.tmpdir(), "hoorse-server-test-"));
  process.env.HOORSE_HOME = hoorseHome;
  for (const kind of ["CONFIG", "DATA", "STATE", "CACHE"]) {
    const directory = path.join(hoorseHome, `xdg-${kind.toLowerCase()}`);
    mkdirSync(directory, { recursive: true });
    process.env[`XDG_${kind}_HOME`] = directory;
  }
  process.env.GIT_TERMINAL_PROMPT = "0";
  process.env.GIT_SSH_COMMAND = "ssh -oBatchMode=yes";
  process.env.SSH_ASKPASS = "/usr/bin/false";
  process.env.SSH_ASKPASS_REQUIRE = "force";
  process.env.DISPLAY = process.env.DISPLAY ?? "1";
  return () => rmSync(hoorseHome, { recursive: true, force: true });
}
