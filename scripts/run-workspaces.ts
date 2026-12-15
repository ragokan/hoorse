// Keep the manifest's workspace order and continue after ordinary script failures.
// Bun's sequential workspace runner sorts by package name.
import { readFileSync } from "node:fs";
import { constants } from "node:os";
import { resolve } from "node:path";
import { workspaces } from "../package.json";

const [script, ...args] = process.argv.slice(2);
if (!script) throw new Error("Expected a workspace script name");

let child: Bun.Subprocess<"inherit", "inherit", "inherit"> | undefined;
let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    interrupted = true;
    if (!child) {
      process.exitCode = 128 + constants.signals[signal];
      return;
    }
    try {
      // A workspace script can start a shell and further commands.
      process.kill(-child.pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  });
}

for (const workspace of workspaces) {
  const cwd = resolve(import.meta.dir, "..", workspace);
  const { scripts = {} }: { scripts?: Record<string, string> } = JSON.parse(
    readFileSync(resolve(cwd, "package.json"), "utf8"),
  );
  // --if-present can still resolve an executable with the same name on PATH.
  if (!Object.hasOwn(scripts, script) || !scripts[script]) continue;

  child = Bun.spawn([process.execPath, "run", script, ...args], {
    cwd,
    detached: true,
    stdio: ["inherit", "inherit", "inherit"],
  });
  const status = await child.exited;
  const terminated = child.signalCode !== null;
  child = undefined;
  if (interrupted || terminated) {
    process.exitCode = status;
    break;
  }
  if (status !== 0) process.exitCode = status;
}
