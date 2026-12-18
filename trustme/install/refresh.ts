// trustme/install/refresh.ts — move Trustme's Hoorse checkout (~/.trustme/hoorse) to a commit, install
// with the CI Bun and refresh the web shell. Refuses while the Trustme daemon or OpenCode instance is
// running unless --restart (stop both, refresh, start both). When the daemon's agent runs the compiled
// <root>/bin/trustme-daemon, it builds (or, with --daemon-binary, copies) the binary for the new checkout before the
// services start. Last, it pulls the agents' computers' image.
//
//   bun trustme/install/refresh.ts --sha <40-hex> [--checkout DIR] [--remote origin] [--web DIR]
//        [--daemon-binary FILE] [--restart] [--dry-run] [--json]
//
// Exit codes: 0 ok, 1 failed, 2 usage, 3 refused (running services / dirty checkout).
import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pullComputerImage } from "./computers";
import { daemonBinaryPath, installDaemonBinary, runsCompiledDaemon } from "./daemon-binary";
import { installLauncher, launcherPath } from "./launcher";
import {
  Args,
  DAEMON_LABEL,
  EXIT_FAIL,
  EXIT_OK,
  EXIT_REFUSED,
  EXIT_USAGE,
  INSTANCE_LABEL,
  UsageError,
  bootstrap,
  bootout,
  checkoutBun,
  emitResult,
  ensurePrivateDir,
  errorMessage,
  expandHome,
  fail,
  homeDir,
  isRunning,
  requireSuccess,
  run,
  uid,
  waitUntil,
} from "./lib";

export interface RefreshOptions {
  checkout: string;
  sha: string;
  remote: string;
  /** The built web shell directory to copy to <root>/web. Default: <checkout>/packages/app/artifacts/web/trustme. */
  web?: string;
  /** A Trustme daemon binary built and signed elsewhere (a Developer ID build), placed instead of building one here. */
  daemonBinary?: string;
  webRoot: string;
  /** Trustme's root: its computers.json names the image to pull. */
  root: string;
  restart: boolean;
  dryRun: boolean;
  json?: boolean;
  home?: string;
  env?: NodeJS.ProcessEnv;
  /** Overrides for tests. */
  labels?: { daemon: string; instance: string };
  installAgentPlist?: (name: string) => string;
  running?: (label: string) => boolean;
}

export interface RefreshResult {
  code: number;
  lines: string[];
}

const USAGE =
  "usage: bun trustme/install/refresh.ts --sha <40-hex> [--checkout DIR] [--remote origin] [--web DIR] [--daemon-binary FILE] [--restart] [--dry-run] [--json]";

export function parseRefreshArgs(argv: string[], home: string): RefreshOptions {
  const args = new Args(argv, {
    values: ["sha", "checkout", "remote", "web", "root", "daemon-binary"],
    switches: ["restart", "dry-run", "json"],
  });
  if (args.has("help")) throw new UsageError(USAGE);
  if (args.positionals.length) throw new UsageError(`unexpected argument ${args.positionals[0]}`);
  const root = resolve(expandHome(args.get("root", join(home, ".trustme"))!));
  const sha = args.need("sha");
  return {
    checkout: resolve(expandHome(args.get("checkout", join(root, "hoorse"))!)),
    sha,
    remote: args.get("remote", "origin")!,
    web: args.get("web") ? resolve(expandHome(args.get("web")!)) : undefined,
    daemonBinary: args.get("daemon-binary")
      ? resolve(expandHome(args.get("daemon-binary")!))
      : undefined,
    webRoot: join(root, "web"),
    root,
    restart: args.has("restart"),
    dryRun: args.has("dry-run"),
    json: args.has("json"),
    home,
  };
}

/** Validates the checkout, remote and commit before touching anything. */
function inspect(
  options: RefreshOptions,
  env: NodeJS.ProcessEnv,
): { head?: string; clean: boolean; hasCommit: boolean } {
  if (!/^[a-f0-9]{40}$/.test(options.sha))
    throw new UsageError("--sha must be a full 40-character hex commit");
  if (!existsSync(join(options.checkout, ".git"))) {
    throw new Error(
      `${options.checkout} is not a Git checkout (git clone ragokan/hoorse there first)`,
    );
  }
  const hasCommit =
    run(["git", "-C", options.checkout, "cat-file", "-e", `${options.sha}^{commit}`], { env })
      .code === 0;
  const remotes = requireSuccess(
    run(["git", "-C", options.checkout, "config", "--get-regexp", String.raw`^remote\..*\.url$`], {
      env,
    }),
    "git config remotes",
  ).stdout;
  const remoteLine = remotes
    .split("\n")
    .find((line) => line.startsWith(`remote.${options.remote}.url `));
  if (!remoteLine) throw new Error(`${options.checkout} has no remote named ${options.remote}`);
  if (!/ragokan\/hoorse(\.git)?/.test(remoteLine)) {
    throw new Error(`remote ${options.remote} of ${options.checkout} is not ragokan/hoorse`);
  }
  const head =
    run(["git", "-C", options.checkout, "rev-parse", "HEAD"], { env }).stdout.trim() || undefined;
  const status = requireSuccess(
    run(["git", "-C", options.checkout, "status", "--porcelain"], { env }),
    "git status",
  ).stdout;
  return { head, clean: status.trim() === "", hasCommit };
}

function copyWebShell(source: string, target: string, dryRun: boolean, lines: string[]): void {
  if (!existsSync(join(source, "index.html"))) {
    lines.push(`web shell: ${source} has no index.html, keeping ${target} as is`);
    return;
  }
  if (dryRun) {
    lines.push(`would copy web shell ${source} -> ${target}`);
    return;
  }
  const staging = `${target}.new-${process.pid}`;
  ensurePrivateDir(staging);
  const copy = run(["cp", "-R", `${source}/.`, staging]);
  requireSuccess(copy, "copy web shell");
  const old = `${target}.old-${process.pid}`;
  if (existsSync(target)) renameSync(target, old);
  renameSync(staging, target);
  if (existsSync(old)) rmSync(old, { recursive: true, force: true });
  const files = readdirSync(target).length;
  lines.push(`copied web shell ${source} -> ${target} (${files} entries)`);
}

interface RefreshState {
  lines: string[];
  dry: boolean;
  home: string;
  env: NodeJS.ProcessEnv;
  labels: { daemon: string; instance: string };
  running: (label: string) => boolean;
  daemonPlist: string;
  instancePlist: string;
}

function plistPath(home: string, name: string): string {
  return join(home, "Library/LaunchAgents", `${name}.plist`);
}

function stateFor(options: RefreshOptions): RefreshState {
  const home = options.home ?? homeDir();
  const labels = options.labels ?? { daemon: DAEMON_LABEL, instance: INSTANCE_LABEL };
  const env = options.env ?? process.env;
  return {
    lines: [],
    dry: options.dryRun,
    home,
    env,
    labels,
    running: options.running ?? ((label: string) => isRunning(label, env)),
    daemonPlist: options.installAgentPlist?.(labels.daemon) ?? plistPath(home, labels.daemon),
    instancePlist: options.installAgentPlist?.(labels.instance) ?? plistPath(home, labels.instance),
  };
}

/** Validates and inspects the checkout, returning the commit state or a refusal result. */
function inspectCheckout(
  options: RefreshOptions,
  state: RefreshState,
): { head?: string; clean: boolean; hasCommit: boolean } | RefreshResult {
  let inspected: { head?: string; clean: boolean; hasCommit: boolean };
  try {
    inspected = inspect(options, state.env);
  } catch (error) {
    if (error instanceof UsageError) return { code: EXIT_USAGE, lines: [error.message] };
    return { code: EXIT_FAIL, lines: [errorMessage(error)] };
  }
  if (!inspected.clean) {
    return { code: EXIT_REFUSED, lines: [`refused: ${options.checkout} has uncommitted changes`] };
  }
  return inspected;
}

function runningProblems(state: RefreshState): { daemonUp: boolean; instanceUp: boolean } {
  return {
    daemonUp: state.running(state.labels.daemon),
    instanceUp: state.running(state.labels.instance),
  };
}

function refuseWhileRunning(
  state: RefreshState,
  daemonUp: boolean,
  instanceUp: boolean,
): RefreshResult | undefined {
  if (!daemonUp && !instanceUp) return undefined;
  const names = [daemonUp ? state.labels.daemon : "", instanceUp ? state.labels.instance : ""]
    .filter(Boolean)
    .join(" and ");
  return {
    code: EXIT_REFUSED,
    lines: [`refused: ${names} running; pass --restart to stop, refresh and start`],
  };
}

function ciBunFor(options: RefreshOptions, state: RefreshState): { bun?: string; version: string } {
  return checkoutBun(options.checkout, { ...state.env, HOME: state.home });
}

function missingBunResult(state: RefreshState, version: string): RefreshResult {
  const dir = version === "canary" ? "bun-canary" : `bun-${version}`;
  const where = join(state.home, ".cache/hoorse/tools", dir, "bun");
  return {
    code: EXIT_FAIL,
    lines: [
      `CI Bun ${version || "(unknown)"} is not installed at ${where}; run the CI tool setup or pass HOORSE_CACHE_DIR`,
    ],
  };
}

function planLines(
  options: RefreshOptions,
  state: RefreshState,
  info: { head?: string; hasCommit: boolean },
  bun: string,
  version: string,
  daemonUp: boolean,
  instanceUp: boolean,
): string[] {
  const lines: string[] = [];
  lines.push(`checkout ${options.checkout}: ${info.head ?? "(unknown)"} -> ${options.sha}`);
  if (info.head === options.sha) lines.push("already at the requested commit");
  lines.push(`bun install --frozen-lockfile with ${bun} (${version})`);
  if (options.restart && (daemonUp || instanceUp)) {
    const names = [daemonUp ? state.labels.daemon : "", instanceUp ? state.labels.instance : ""]
      .filter(Boolean)
      .join(", ");
    lines.push(`${state.dry ? "would stop" : "stopping"} ${names}`);
  }
  return lines;
}

function dryRunLines(
  options: RefreshOptions,
  state: RefreshState,
  info: { head?: string; hasCommit: boolean },
  bun: string,
): string[] {
  if (info.head !== options.sha && !info.hasCommit)
    state.lines.push(
      `would run: git -C ${options.checkout} fetch ${options.remote} ${options.sha}`,
    );
  if (info.head !== options.sha)
    state.lines.push(`would run: git -C ${options.checkout} checkout --detach ${options.sha}`);
  state.lines.push(`would run: ${bun} install --frozen-lockfile (in ${options.checkout})`);
  const webSource = options.web ?? join(options.checkout, "packages/app/artifacts/web/trustme");
  copyWebShell(webSource, options.webRoot, true, state.lines);
  if (options.restart) {
    state.lines.push(
      `would run: launchctl bootstrap gui/${uid()} ${state.instancePlist} then ${state.daemonPlist}`,
    );
  }
  return state.lines;
}

async function stopServices(
  state: RefreshState,
  daemonUp: boolean,
  instanceUp: boolean,
): Promise<void> {
  for (const [up, label] of [
    [daemonUp, state.labels.daemon],
    [instanceUp, state.labels.instance],
  ] as const) {
    if (up) bootout(label, state.env);
  }
  const down = await waitUntil(
    () => !state.running(state.labels.daemon) && !state.running(state.labels.instance),
    20_000,
  );
  if (!down) throw new Error("services did not stop within 20 s after launchctl bootout");
}

function updateCheckout(
  options: RefreshOptions,
  state: RefreshState,
  info: { head?: string; hasCommit: boolean },
): void {
  if (info.head === options.sha) return;
  if (!info.hasCommit) {
    requireSuccess(
      run(["git", "-C", options.checkout, "fetch", options.remote, options.sha], {
        cwd: options.checkout,
        env: state.env,
      }),
      "git fetch",
    );
  }
  requireSuccess(
    run(["git", "-C", options.checkout, "checkout", "--detach", options.sha], {
      cwd: options.checkout,
      env: state.env,
    }),
    "git checkout",
  );
}

function runInstall(options: RefreshOptions, state: RefreshState, bun: string): void {
  const installed = run([bun, "install", "--frozen-lockfile"], {
    cwd: options.checkout,
    env: {
      ...state.env,
      HOME: state.home,
      BUN_INSTALL_CACHE_DIR: join(state.home, ".cache/hoorse/bun-install-cache"),
    },
  });
  if (installed.code !== 0) {
    const tail = (installed.stderr || installed.stdout).trim().split("\n").slice(-8).join("\n");
    throw new Error(`bun install --frozen-lockfile failed (exit ${installed.code}):\n${tail}`);
  }
}

function restartServices(state: RefreshState): void {
  for (const [label, plist] of [
    [state.labels.instance, state.instancePlist],
    [state.labels.daemon, state.daemonPlist],
  ] as const) {
    if (existsSync(plist) && !state.running(label)) bootstrap(plist, state.env);
    else if (!existsSync(plist)) state.lines.push(`not started: ${plist} is missing`);
  }
}

/** oc-plugin's compiled Claude launcher for the checkout's plugin, in the instance's home (launcher.ts). */
async function launcherLine(
  options: RefreshOptions,
  state: RefreshState,
  bun: string,
): Promise<string> {
  const result = await installLauncher({
    ocPlugin: join(options.checkout, "packages/oc-plugin"),
    checkout: options.checkout,
    instanceHome: join(options.root, "home"),
    home: state.home,
    bun,
    dryRun: false,
    env: { ...state.env, HOME: state.home },
  });
  return result.line;
}

/** The compiled daemon for the new checkout, when the daemon's agent runs one; a failure stops the refresh. */
function daemonBinaryLine(
  options: RefreshOptions,
  state: RefreshState,
  bun: string,
  dryRun: boolean,
): string | undefined {
  if (!runsCompiledDaemon(state.daemonPlist, options.root)) {
    return options.daemonBinary
      ? `--daemon-binary ignored: ${state.daemonPlist} does not run ${daemonBinaryPath(options.root)}`
      : undefined;
  }
  const result = installDaemonBinary({
    root: options.root,
    checkout: options.checkout,
    bun,
    ...(options.daemonBinary ? { prebuilt: options.daemonBinary } : {}),
    dryRun,
    env: { ...state.env, HOME: state.home },
  });
  if (!result.ok) throw new Error(result.line);
  return result.line;
}

export async function refresh(options: RefreshOptions): Promise<RefreshResult> {
  const state = stateFor(options);
  const info = inspectCheckout(options, state);
  if ("code" in info) return info;
  const { daemonUp, instanceUp } = runningProblems(state);
  if (!options.restart) {
    const refused = refuseWhileRunning(state, daemonUp, instanceUp);
    if (refused) return refused;
  }
  const { bun, version } = ciBunFor(options, state);
  if (!bun) return missingBunResult(state, version);
  state.lines.push(...planLines(options, state, info, bun, version, daemonUp, instanceUp));
  if (state.dry) {
    const lines = dryRunLines(options, state, info, bun);
    lines.push(
      `would put a claude-launcher built from the new checkout in ${launcherPath(join(options.root, "home"))}`,
    );
    const daemonLine = daemonBinaryLine(options, state, bun, true);
    if (daemonLine) lines.push(daemonLine);
    return { code: EXIT_OK, lines: [...lines, (await pullComputerImage(options.root, true)).line] };
  }

  if (options.restart) await stopServices(state, daemonUp, instanceUp);
  try {
    updateCheckout(options, state, info);
    runInstall(options, state, bun);
    state.lines.push(`installed dependencies at ${options.sha.slice(0, 9)}`);
    // Before the services start again, so the plugin's first load finds it.
    state.lines.push(await launcherLine(options, state, bun));
    const daemonLine = daemonBinaryLine(options, state, bun, false);
    if (daemonLine) state.lines.push(daemonLine);
    const webSource = options.web ?? join(options.checkout, "packages/app/artifacts/web/trustme");
    copyWebShell(webSource, options.webRoot, false, state.lines);
  } finally {
    if (options.restart) restartServices(state);
  }
  // After the restart, so it adds nothing to the time the services are down; a failed pull only warns.
  state.lines.push((await pullComputerImage(options.root)).line);
  return { code: EXIT_OK, lines: state.lines };
}

if (import.meta.main) {
  const home = homeDir();
  try {
    const options = parseRefreshArgs(process.argv.slice(2), home);
    const result = await refresh(options);
    emitResult(result, { json: options.json ?? false, dryRun: options.dryRun });
    process.exit(result.code);
  } catch (error) {
    if (error instanceof UsageError) {
      fail(error.message);
      process.exit(EXIT_USAGE);
    }
    fail(`refresh: ${errorMessage(error)}`);
    process.exit(EXIT_FAIL);
  }
}
