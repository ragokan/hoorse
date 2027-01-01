// Runs the gate's app sweep on another Mac (docs/testing.md#the-app-sweep-on-another-mac): HOORSE_APP_SWEEP_HOST names it and
// rb.sh (RB_SH) mirrors the commit there, so this Mac's CPU is left to the jobs that boot OpenCode.
import * as fs from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { loadDevicesEnv } from "./devices-env";

/**
 * A checkout of the commit beside the gate's tree, which is not fit to mirror while jobs write in it. rb.sh names the mirror,
 * and the lane it waits in, by this folder.
 */
const twinOf = (tree: string) => join(dirname(tree), "gate-sweep");

/** The Mac to run this gate's sweep on; undefined runs it here: no such setting, this is that Mac, or rb.sh has no slot there now. */
export function sweepHost(tree: string, env: NodeJS.ProcessEnv = process.env) {
  const { RB_SH: rb, HOORSE_APP_SWEEP_HOST: host } = env;
  if (!rb || !host || !fs.existsSync(rb) || hostname().split(".")[0] === host) return undefined;
  const run = (command: string[], cwd: string, extra = {}) =>
    Bun.spawnSync(command, { cwd, env: { ...env, ...extra }, stderr: "ignore", timeout: 30_000 });
  const twin = twinOf(tree);
  if (!fs.existsSync(twin)) run(["git", "worktree", "add", "--detach", "-q", twin, "HEAD"], tree);
  if (!fs.existsSync(twin)) return undefined;
  const plan = run([rb, "--host", host, "--", "true"], twin, { RB_PLAN: "2" });
  return plan.stdout.toString().includes(`${host} ok=1 `) ? host : undefined;
}

/** What the sweep needs from this run's environment, as the shell on the other Mac reads it. */
export function sweepCommand(host: string, report: string, env: NodeJS.ProcessEnv = process.env) {
  const tools = (env.PATH ?? "")
    .split(":")
    .filter((dir) => /\/tools\/(?:bun-|node-)/.test(dir))
    .map((dir) => `${dir.replace(homedir(), "$HOME")}:`);
  // The results this Mac shares may be a folder on the other one.
  const shared = env.HOORSE_TEST_RESULTS_REMOTE?.startsWith(`${host}:`)
    ? env.HOORSE_TEST_RESULTS_REMOTE.slice(host.length + 1)
    : undefined;
  const settings = {
    PATH: `${tools.join("")}$PATH`,
    HOORSE_SWEEP_REPORT: report,
    HOORSE_CI_SHA: env.HOORSE_CI_SHA,
    HOORSE_SWEEP_NO_CACHE: env.HOORSE_SWEEP_NO_CACHE,
    HOORSE_TEST_RESULTS_SHARED: env.HOORSE_TEST_RESULTS_SHARED ?? shared,
  };
  const exports = Object.entries(settings).flatMap(([name, value]) =>
    value ? [`${name}="${value}"`] : [],
  );
  // A Rust target of its own: rb.sh's are shared by every checkout on that Mac, and NSH builds the runner again for each path.
  const target = 'CARGO_TARGET_DIR="${CARGO_TARGET_DIR%/*}/gate-sweep"';
  return `export ${target} ${exports.join(" ")}; rm -f ${report}; exec sh scripts/test-headless.sh`;
}

/** rb.sh's exits when the sweep never ran: rsync could not copy (12, 23, 24, 30, 35), the Mac has no such NSH (96), setup (97), ssh (255). */
const NOT_RUN = new Set([12, 23, 24, 30, 35, 96, 97, 255]);

if (import.meta.main) {
  loadDevicesEnv();
  const [host = ""] = process.argv.slice(2);
  const tree = resolve(import.meta.dirname, "..");
  const env = process.env;
  const stdio: ["ignore", "inherit", "inherit"] = ["ignore", "inherit", "inherit"];
  const report = ".nsh/sweep-report.json";
  const cwd = join(twinOf(tree), "packages/app");
  console.log(`app sweep on ${host}`);
  const remote = Bun.spawn(
    // Fifteen minutes: a stuck Mac must not hold the gate for rb.sh's hour.
    [
      env.RB_SH!,
      "--host",
      host,
      "--timeout",
      "900",
      "--pull",
      report,
      "--",
      "sh",
      "-c",
      sweepCommand(host, report),
    ],
    { cwd, env, stdio },
  );
  const code = await remote.exited;
  if (!NOT_RUN.has(code)) {
    const pulled = join(cwd, report);
    if (env.HOORSE_SWEEP_REPORT && fs.existsSync(pulled))
      fs.copyFileSync(pulled, env.HOORSE_SWEEP_REPORT);
    process.exit(code);
  }
  console.log(`rb.sh could not run it on ${host} (exit ${code}); the sweep runs here`);
  const here = Bun.spawn(["sh", "scripts/test-headless.sh"], {
    cwd: join(tree, "packages/app"),
    stdio,
  });
  process.exit(await here.exited);
}
