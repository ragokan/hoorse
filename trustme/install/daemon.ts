// trustme/install/daemon.ts — install and start the Trustme Hoorse daemon:
//   ~/.trustme/daemon/config.json (loopback port 3739, or with --network Hoorse's auto mode: loopback, LAN and
//   Tailscale behind the password; tunnel host encrypted-only, bcrypt password,
//   external OpenCode service with native credentials), the plain password file (0600) the acceptance
//   checks read, the generated plist (~/.trustme/launchd/com.ragokan.trustme-daemon.plist) and its
//   launchd agent (RunAtLoad, KeepAlive, Umask 63, logs under ~/.trustme/daemon/).
//
//   bun trustme/install/daemon.ts --hostname <tunnel host> [--root DIR] [--checkout DIR] [--entry FILE]
//        [--bun BIN | --binary FILE] [--port 3739] [--network] [--password-file FILE] [--reset-password]
//        [--restart] [--dry-run] [--json]
//
// Exit codes: 0 ok, 1 failed, 2 usage, 3 refused (files changed while the daemon is running, or a
// password hash exists without its plain file).
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  Args,
  DAEMON_LABEL,
  DAEMON_PORT,
  EXIT_FAIL,
  EXIT_OK,
  EXIT_REFUSED,
  EXIT_USAGE,
  UsageError,
  bootstrap,
  bootout,
  emitResult,
  ensurePrivateDir,
  expandHome,
  fail,
  homeDir,
  isRunning,
  readJsonFile,
  uid,
  waitUntil,
  writePrivateFile,
} from "./lib";

export interface DaemonOptions {
  root: string;
  checkout: string;
  entry: string;
  bun: string;
  /** A compiled Trustme daemon binary; when set it runs without Bun or the checkout entry. */
  binary: string;
  hostname: string;
  port: number;
  /** Listen in Hoorse's auto mode (loopback, LAN and Tailscale) so devices can connect directly with the password. */
  network?: boolean;
  passwordFile: string;
  resetPassword: boolean;
  restart: boolean;
  dryRun: boolean;
  json?: boolean;
  home: string;
  launchAgentsDir: string;
  launchdSourceDir: string;
  /** Overrides for tests. */
  label?: string;
  env?: NodeJS.ProcessEnv;
  running?: (label: string) => boolean;
}

export interface DaemonResult {
  code: number;
  lines: string[];
}

const USAGE =
  "usage: bun trustme/install/daemon.ts --hostname <tunnel host> [--root DIR] [--checkout DIR] [--entry FILE] [--bun BIN | --binary FILE] [--port 3739] [--network] [--password-file FILE] [--reset-password] [--restart] [--dry-run] [--json]";

export function parseDaemonArgs(argv: string[], home: string): DaemonOptions {
  const args = new Args(argv, {
    values: ["hostname", "root", "checkout", "entry", "bun", "binary", "port", "password-file"],
    switches: ["network", "reset-password", "restart", "dry-run", "json"],
  });
  if (args.has("help")) throw new UsageError(USAGE);
  if (args.positionals.length) throw new UsageError(`unexpected argument ${args.positionals[0]}`);
  const root = resolve(expandHome(args.get("root", join(home, ".trustme"))!));
  const checkout = resolve(expandHome(args.get("checkout", join(root, "hoorse"))!));
  const portText = args.get("port", String(DAEMON_PORT))!;
  if (!/^\d+$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535) {
    throw new UsageError(`--port must be a TCP port, got ${portText}`);
  }
  return {
    root,
    checkout,
    entry: resolve(expandHome(args.get("entry", join(checkout, "trustme/daemon/main.ts"))!)),
    bun: args.get("bun") ? resolve(expandHome(args.get("bun")!)) : "",
    binary: args.get("binary") ? resolve(expandHome(args.get("binary")!)) : "",
    hostname: args.need("hostname"),
    port: Number(portText),
    network: args.has("network"),
    passwordFile: resolve(expandHome(args.get("password-file", join(root, "daemon/password"))!)),
    resetPassword: args.has("reset-password"),
    restart: args.has("restart"),
    dryRun: args.has("dry-run"),
    json: args.has("json"),
    home,
    launchAgentsDir: join(home, "Library/LaunchAgents"),
    launchdSourceDir: join(root, "launchd"),
  };
}

/** `auto` binds loopback first, so the tunnel's loopback route works either way. */
function listenAddress(options: DaemonOptions): string {
  return `${options.network ? "auto" : "127.0.0.1"}:${options.port}`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function reviewedPath(home: string): string {
  return [
    join(home, ".local/bin"),
    join(home, ".opencode/bin"),
    join(home, ".bun/bin"),
    join(home, ".cargo/bin"),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ].join(":");
}

export type DaemonPaths = ReturnType<typeof daemonPaths>;

export function daemonPaths(
  options: Pick<
    DaemonOptions,
    "root" | "checkout" | "launchdSourceDir" | "launchAgentsDir" | "label"
  >,
) {
  const home = join(options.root, "daemon");
  const label = options.label ?? DAEMON_LABEL;
  return {
    home,
    config: join(home, "config.json"),
    password: join(home, "password"),
    outLog: join(home, "launchd.out.log"),
    errLog: join(home, "launchd.err.log"),
    plist: join(options.launchdSourceDir, `${label}.plist`),
    agentPlist: join(options.launchAgentsDir, `${label}.plist`),
  };
}

// The daemon runs from packages/server, whose bunfig preloads ArkType's precompiler (trustme/daemon/main.ts).
export function daemonPlist(options: DaemonOptions): string {
  const paths = daemonPaths(options);
  const label = options.label ?? DAEMON_LABEL;
  const env: [string, string][] = [
    ["HOME", options.home],
    ["HOORSE_HOME", paths.home],
    ["XDG_STATE_HOME", join(options.root, "opencode", "state")],
    ["PATH", reviewedPath(options.home)],
    ["LANG", "en_US.UTF-8"],
    ["NODE_ENV", "production"],
    // Bun 1.5 waits 250 ms before trying the next address (Happy Eyeballs); a black-holed IPv6
    // path (AdGuard VPN) would stall every first connect by that much. 0 restores immediate fallback.
    ["BUN_CONFIG_CONNECT_ATTEMPT_DELAY_MS", "0"],
  ];
  const environment = env
    .map(([key, value]) => `  <key>${key}</key><string>${escapeXml(value)}</string>`)
    .join("\n");
  const program = options.binary
    ? `
  <string>${escapeXml(options.binary)}</string>`
    : `
  <string>${escapeXml(options.bun)}</string><string>${escapeXml(options.entry)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${program}
</array>
<key>EnvironmentVariables</key><dict>
${environment}
</dict>
<key>WorkingDirectory</key><string>${escapeXml(join(options.checkout, "packages", "server"))}</string>
<key>Umask</key><integer>63</integer>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>10</integer>
<key>StandardOutPath</key><string>${escapeXml(paths.outLog)}</string>
<key>StandardErrorPath</key><string>${escapeXml(paths.errLog)}</string>
</dict></plist>
`;
}

export interface DaemonConfig {
  version: number;
  daemon: {
    listen: string;
    hostnames: string[];
    encryptedHostnames: string[];
    auth: { password: string };
    [key: string]: unknown;
  };
  opencode: { service: { mode: "external"; passwordSource: "native" }; [key: string]: unknown };
  [key: string]: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Canonical JSON (sorted keys) for comparing without depending on key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function hashPassword(password: string): string {
  // Same as @hoorse/server's hashDaemonPassword: bcrypt cost 12, 72-byte prefix.
  return Bun.password.hashSync(Buffer.from(password).subarray(0, 72), {
    algorithm: "bcrypt",
    cost: 12,
  });
}

function verifyPassword(password: string, hash: string): boolean {
  try {
    return Bun.password.verifySync(Buffer.from(password).subarray(0, 72), hash, "bcrypt");
  } catch {
    // A malformed or truncated hash never verifies.
    return false;
  }
}

function sameMode(path: string, mode: number): boolean {
  try {
    return (statSync(path).mode & 0o777) === mode;
  } catch {
    // A missing file is a difference the caller reports.
    return false;
  }
}

function desiredConfig(existing: unknown, options: DaemonOptions, hash: string): DaemonConfig {
  const base = isRecord(existing) ? existing : {};
  const daemon = isRecord(base.daemon) ? base.daemon : {};
  const auth = isRecord(daemon.auth) ? daemon.auth : {};
  const opencode = isRecord(base.opencode) ? base.opencode : {};
  const service = isRecord(opencode.service) ? opencode.service : {};
  return {
    ...base,
    version: typeof base.version === "number" ? base.version : 1,
    daemon: {
      ...daemon,
      listen: listenAddress(options),
      hostnames: [options.hostname],
      encryptedHostnames: [options.hostname],
      auth: { ...auth, password: hash },
    },
    opencode: {
      ...opencode,
      service: { ...service, mode: "external", passwordSource: "native" },
    },
  };
}

interface DaemonPlan {
  options: DaemonOptions;
  effective: DaemonOptions;
  label: string;
  paths: ReturnType<typeof daemonPaths>;
  env: NodeJS.ProcessEnv;
  running: (name: string) => boolean;
  configText: string;
  plistText: string;
  configSame: boolean;
  newPassword?: string;
  password?: string;
  existingConfig?: Record<string, unknown>;
  differences: string[];
}

/**
 * The daemon's Bun: `--bun`, else the user's install at ~/.bun/bin/bun. Not the CI Bun under ~/.cache: where
 * that cache sits on an external volume, a launchd job can't open it without a privacy prompt nobody sees, and the
 * daemon hangs before it starts.
 */
function resolveBun(options: DaemonOptions): string {
  if (options.bun) return options.bun;
  const installed = join(options.home, ".bun/bin/bun");
  if (existsSync(installed)) return installed;
  throw new Error(`Bun is not installed at ${installed}; install it, or pass --bun`);
}

interface PasswordState {
  password?: string;
  newPassword?: string;
  hash?: string;
}

function passwordState(options: DaemonOptions, paths: DaemonPaths): PasswordState | DaemonResult {
  const plainExists = existsSync(options.passwordFile);
  const plain = plainExists ? readFileSync(options.passwordFile, "utf8").trim() : undefined;
  const existingConfig = readJsonFile(paths.config) as Record<string, unknown> | undefined;
  const existingHash = readHash(existingConfig);
  if (!plainExists && typeof existingHash === "string" && !options.resetPassword) {
    return {
      code: EXIT_REFUSED,
      lines: [
        `refused: ${paths.config} has a password hash but ${options.passwordFile} is missing: restore that file, or pass --reset-password to generate a new one`,
      ],
    };
  }
  if (plain && !options.resetPassword) {
    const hash =
      typeof existingHash === "string" && verifyPassword(plain, existingHash)
        ? existingHash
        : hashPassword(plain);
    return { password: plain, hash };
  }
  const password = randomBytes(32).toString("base64url");
  return { password, newPassword: password, hash: hashPassword(password) };
}

function readHash(config: unknown): string | undefined {
  if (!isRecord(config) || !isRecord(config.daemon) || !isRecord(config.daemon.auth))
    return undefined;
  return typeof config.daemon.auth.password === "string" ? config.daemon.auth.password : undefined;
}

function plistProblem(path: string, plistText: string): string | undefined {
  if (!existsSync(path)) return `missing ${path}`;
  if (readFileSync(path, "utf8") !== plistText) return `differs ${path}`;
  return undefined;
}

function daemonDifferences(options: DaemonOptions, plan: DaemonPlan): string[] {
  const { paths } = plan;
  const differences: string[] = [];
  if (plan.newPassword !== undefined)
    differences.push(`write password file ${options.passwordFile}`);
  else if (!sameMode(options.passwordFile, 0o600))
    differences.push(`mode ${options.passwordFile} (want 0600)`);
  if (!plan.configSame) {
    differences.push(`${existsSync(paths.config) ? "differs" : "missing"} ${paths.config}`);
  }
  for (const path of [paths.plist, paths.agentPlist]) {
    const problem = plistProblem(path, plan.plistText);
    if (problem) differences.push(problem);
  }
  return differences;
}

function writeDaemonFiles(plan: DaemonPlan): void {
  const { options, paths, configText, plistText } = plan;
  const lines: string[] = [];
  ensurePrivateDir(paths.home);
  if (plan.newPassword !== undefined || !sameMode(options.passwordFile, 0o600)) {
    writePrivateFile(
      options.passwordFile,
      `${plan.password}
`,
    );
    lines.push(`wrote ${options.passwordFile} (0600)`);
    if (paths.password !== options.passwordFile && !existsSync(paths.password)) {
      writePrivateFile(
        paths.password,
        `${plan.password}
`,
      );
    }
  }
  if (!plan.configSame) {
    writePrivateFile(paths.config, configText);
    lines.push(`wrote ${paths.config}`);
  }
  if (plistProblem(paths.plist, plistText)) {
    writePrivateFile(paths.plist, plistText);
    lines.push(`wrote ${paths.plist}`);
  }
  if (plistProblem(paths.agentPlist, plistText)) {
    writePrivateFile(paths.agentPlist, plistText);
    lines.push(`installed ${paths.agentPlist}`);
  }
  plan.differences = lines;
}

function verbLine(line: string): string {
  if (line.startsWith("missing ")) return `write ${line.slice(8)}`;
  if (line.startsWith("differs ")) return `rewrite ${line.slice(8)}`;
  if (line.startsWith("mode ")) return `chmod 0600 ${line.split(" ")[1]}`;
  return line;
}

function planSummary(
  options: DaemonOptions,
  plan: DaemonPlan,
  up: boolean,
  dry: boolean,
): string[] {
  const prefix = dry ? "would" : "will";
  const lines: string[] = [];
  if (up) lines.push(`${dry ? "would stop" : "stopping"} ${plan.label} (--restart)`);
  for (const line of plan.differences) lines.push(`${prefix} ${verbLine(line)}`);
  lines.push(
    `${prefix} write config for ${options.hostname} on ${listenAddress(options)}, install ${plan.paths.agentPlist} and launchctl bootstrap ${plan.label}`,
  );
  return lines;
}

async function startStopped(plan: DaemonPlan): Promise<void> {
  bootstrap(plan.paths.agentPlist, plan.env);
  if (!(await waitUntil(() => plan.running(plan.label), 30_000))) {
    throw new Error(
      `${plan.label} did not start within 30 s (launchctl print gui/${uid()}/${plan.label}; logs under ${plan.paths.home})`,
    );
  }
}

async function applyDaemon(plan: DaemonPlan, up: boolean): Promise<string[]> {
  if (up) {
    bootout(plan.label, plan.env);
    if (!(await waitUntil(() => !plan.running(plan.label), 20_000))) {
      throw new Error(`${plan.label} did not stop within 20 s`);
    }
  }
  writeDaemonFiles(plan);
  await startStopped(plan);
  return [...plan.differences, `started ${plan.label}`];
}

function entryWarning(options: DaemonOptions, dry: boolean): string {
  const message = `daemon entry not found: ${options.entry} (track 2 delivers trustme/daemon/main.ts)`;
  if (!dry) throw new Error(message);
  return `warning: ${message}`;
}

function validateOptions(options: DaemonOptions): void {
  if (!/^[a-z0-9.-]+$/i.test(options.hostname)) {
    throw new UsageError(`--hostname must be one tunnel hostname, got ${options.hostname}`);
  }
  if (!existsSync(options.checkout)) throw new Error(`checkout not found: ${options.checkout}`);
  if (options.binary && !existsSync(options.binary)) {
    throw new Error(`daemon binary not found: ${options.binary}`);
  }
}

export async function installDaemon(options: DaemonOptions): Promise<DaemonResult> {
  validateOptions(options);
  const label = options.label ?? DAEMON_LABEL;
  const env = options.env ?? process.env;
  const running = options.running ?? ((name: string) => isRunning(name, env));
  const paths = daemonPaths(options);
  const bun = options.binary ? "" : resolveBun(options);
  const effective = { ...options, bun };
  const dry = options.dryRun;
  const lines: string[] = [];
  if (!options.binary && !existsSync(options.entry)) lines.push(entryWarning(options, dry));
  const password = passwordState(options, paths);
  if ("code" in password) return password;
  const existingConfig = readJsonFile(paths.config) as Record<string, unknown> | undefined;
  const config = desiredConfig(existingConfig, effective, password.hash ?? "");
  const plistText = daemonPlist(effective);
  const plan: DaemonPlan = {
    options,
    effective,
    label,
    paths,
    env,
    running,
    configText: `${JSON.stringify(config, null, 2)}
`,
    plistText,
    configSame: existingConfig !== undefined && canonical(existingConfig) === canonical(config),
    newPassword: password.newPassword,
    password: password.password,
    existingConfig,
    differences: [],
  };
  plan.differences = daemonDifferences(options, plan);
  const up = running(label);
  if (plan.differences.length === 0 && up) {
    return { code: EXIT_OK, lines: [`daemon: up to date (${label} running)`] };
  }
  if (plan.differences.length === 0 && !up) {
    if (dry) {
      lines.push(
        `files match; ${label} is not loaded: would run launchctl bootstrap gui/${uid()} ${paths.agentPlist}`,
      );
      return { code: EXIT_OK, lines };
    }
    await startStopped(plan);
    return { code: EXIT_OK, lines: [...lines, `started ${label}`] };
  }
  if (up && !options.restart && !dry) {
    return {
      code: EXIT_REFUSED,
      lines: [
        `refused: ${label} is running and its configuration changed; pass --restart to stop, rewrite and start`,
        ...plan.differences.map((line) => `  ${line}`),
      ],
    };
  }
  const summary = planSummary(options, plan, up, dry);
  if (dry) return { code: EXIT_OK, lines: [...lines, ...summary] };
  const applied = await applyDaemon(plan, up);
  const stopped = summary.filter((line) => line.startsWith("stopping"));
  return { code: EXIT_OK, lines: [...lines, ...stopped, ...applied] };
}

if (import.meta.main) {
  const home = homeDir();
  try {
    const options = parseDaemonArgs(process.argv.slice(2), home);
    const result = await installDaemon(options);
    emitResult(result, { json: options.json ?? false, dryRun: options.dryRun });
    process.exit(result.code);
  } catch (error) {
    if (error instanceof UsageError) {
      fail(error.message);
      process.exit(EXIT_USAGE);
    }
    fail(`daemon: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(EXIT_FAIL);
  }
}
