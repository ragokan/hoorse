// trustme/install/bootstrap.ts — generate the Trustme OpenCode instance's files with the checkout's
// trustme/instance/config.ts, install its launchd agent and start it. A second run with the same
// inputs is a no-op: no file is rewritten and launchd is not touched when the agent is already
// running. Last, it pulls the agents' computers' image (computers.ts --pull).
//
//   bun trustme/install/bootstrap.ts [--root DIR] [--checkout DIR] [--oc-plugin DIR] [--opencode BIN]
//        [--cc-proxy-path BIN] [--claude-path BIN] [--browser-person ID]
//        [--pool-key-source FILE] [--from DIR] [--restart] [--dry-run] [--json]
//
// What the installed files name stays when a run doesn't name it: the OpenCode, cc-proxy and claude binaries, the PATH, the
// pool's address and the browser settings. Every other value that differs is printed before it is replaced. An OpenCode
// older than the tested version is refused.
//
// Exit codes: 0 ok, 1 failed, 2 usage, 3 refused (files changed while the instance is running).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  Args,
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
  isRecord,
  isRunning,
  readJsonFile,
  sameMode,
  uid,
  verbLine,
  waitUntil,
  writePrivateFile,
} from "./lib";
import { pullComputerImage } from "./computers";
import { acceptedOpenCode, fileChanges, readInstalled, type Installed } from "./installed";
import { installLauncher } from "./launcher";

export interface InstancePaths {
  home: string;
  config: string;
  data: string;
  state: string;
  cache: string;
  configDir: string;
  db: string;
  ccProxyRoot: string;
  plist: string;
}

export interface InstanceGenerator {
  TRUSTME_OPENCODE_LABEL: string;
  instancePaths(root: string): InstancePaths;
  instanceFiles(options: Record<string, unknown>): Record<string, string>;
  writeInstance(options: Record<string, unknown>): Record<string, string>;
  readImageProvider?(root: string): unknown;
  readNeonProvider?(root: string): unknown;
}

/** The model providers <root>/providers.json connects (image generation, Gemini AI), as the generator reads them. */
function providerOptions(generator: InstanceGenerator, root: string): Record<string, unknown> {
  const imageProvider = generator.readImageProvider?.(root);
  const neon = generator.readNeonProvider?.(root);
  return { ...(imageProvider ? { imageProvider } : {}), ...(neon ? { neon } : {}) };
}

export interface BootstrapOptions {
  root: string;
  checkout: string;
  /** Where the code is read from while `checkout` still holds another commit (update.sh rehearse). */
  from?: string;
  ocPlugin: string;
  /** This and the next two: undefined keeps what the installed plist names. */
  opencode?: string;
  ccProxyPath?: string;
  claudePath?: string;
  browserPerson?: string;
  poolKeySource: string;
  restart: boolean;
  dryRun: boolean;
  json?: boolean;
  home: string;
  launchAgentsDir: string;
  env?: NodeJS.ProcessEnv;
}

export interface BootstrapResult {
  code: number;
  lines: string[];
}

const USAGE =
  "usage: bun trustme/install/bootstrap.ts [--root DIR] [--checkout DIR] [--oc-plugin DIR] [--opencode BIN] [--cc-proxy-path BIN] [--claude-path BIN] [--browser-person ID] [--pool-key-source FILE] [--from DIR] [--restart] [--dry-run] [--json]";

export function parseBootstrapArgs(argv: string[], home: string): BootstrapOptions {
  const args = new Args(argv, {
    values: [
      "root",
      "checkout",
      "oc-plugin",
      "opencode",
      "cc-proxy-path",
      "claude-path",
      "browser-person",
      "pool-key-source",
      "from",
    ],
    switches: ["restart", "dry-run", "json"],
  });
  if (args.has("help")) throw new UsageError(USAGE);
  if (args.positionals.length) throw new UsageError(`unexpected argument ${args.positionals[0]}`);
  const root = resolve(expandHome(args.get("root", join(home, ".trustme"))!));
  const named = (name: string) => {
    const value = args.get(name);
    return value ? resolve(expandHome(value)) : undefined;
  };
  const checkout = resolve(expandHome(args.get("checkout", join(root, "hoorse"))!));
  return {
    root,
    checkout,
    ocPlugin: resolve(expandHome(args.get("oc-plugin", join(checkout, "packages/oc-plugin"))!)),
    from: named("from"),
    opencode: named("opencode"),
    ccProxyPath: named("cc-proxy-path"),
    claudePath: named("claude-path"),
    browserPerson: args.get("browser-person"),
    poolKeySource: resolve(
      expandHome(args.get("pool-key-source", join(home, ".cc-proxy/secrets/remote-key"))!),
    ),
    restart: args.has("restart"),
    dryRun: args.has("dry-run"),
    json: args.has("json"),
    home,
    launchAgentsDir: join(home, "Library/LaunchAgents"),
  };
}

export async function loadGenerator(checkout: string): Promise<InstanceGenerator> {
  const file = join(checkout, "trustme/instance/config.ts");
  if (!existsSync(file))
    throw new Error(`${file} is missing; the checkout must contain the Trustme instance generator`);
  const module: Partial<InstanceGenerator> = await import(pathToFileURL(file).href);
  const { TRUSTME_OPENCODE_LABEL, instancePaths, instanceFiles, writeInstance } = module;
  if (TRUSTME_OPENCODE_LABEL === undefined)
    throw new Error(`${file} does not export TRUSTME_OPENCODE_LABEL`);
  if (instancePaths === undefined) throw new Error(`${file} does not export instancePaths`);
  if (instanceFiles === undefined) throw new Error(`${file} does not export instanceFiles`);
  if (writeInstance === undefined) throw new Error(`${file} does not export writeInstance`);
  return { ...module, TRUSTME_OPENCODE_LABEL, instancePaths, instanceFiles, writeInstance };
}

/**
 * The PATH of the instance's launchd agent: the installed one in its order, then what it lacks of the reviewed one.
 * ~/.bun/bin stays: an AOT OpenCode needs `bun` on PATH, and so does oc-plugin's Claude launcher run from source, since
 * BUN_BE_BUN can't turn an AOT OpenCode into Bun.
 */
function servicePath(home: string, opencode: string, installed = ""): string {
  const kept = installed.split(":").filter(Boolean);
  const own = dirname(opencode);
  const reviewed = [
    own,
    join(home, ".local/bin"),
    join(home, ".bun/bin"),
    join(home, ".cargo/bin"),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ];
  return [...new Set([...(kept.includes(own) ? kept : [own, ...kept]), ...reviewed])].join(":");
}

/** The binaries this run installs: the named one, else the installed one, else the host's usual one. */
function binaries(options: BootstrapOptions, installed: Installed) {
  const existing = (file: string | undefined) => (file && existsSync(file) ? file : undefined);
  const local = (name: string) => existing(join(options.home, ".local/bin", name));
  return {
    opencode: options.opencode ?? installed.opencode ?? join(options.root, "opencode/bin/opencode"),
    ccProxyPath: options.ccProxyPath ?? existing(installed.ccProxyPath) ?? local("cc-proxy"),
    claudePath: options.claudePath ?? existing(installed.claudePath) ?? local("claude"),
  };
}

const agentPlistOf = (options: BootstrapOptions, generator: InstanceGenerator) =>
  join(options.launchAgentsDir, `${generator.TRUSTME_OPENCODE_LABEL || INSTANCE_LABEL}.plist`);

function installedFiles(options: BootstrapOptions, generator: InstanceGenerator): Installed {
  const paths = generator.instancePaths(options.root);
  const agent = agentPlistOf(options, generator);
  const plist = existsSync(agent) ? agent : paths.plist;
  return readInstalled(plist, join(paths.ccProxyRoot, "config.json"));
}

/**
 * The browser settings of the installed opencode.json's Trustme plugin. A run that doesn't name them keeps them: without
 * one, no agent could use the browser any more.
 */
function installedBrowser(paths: InstancePaths): Record<string, string> {
  const config = readJsonFile(join(paths.configDir, "opencode.json"));
  const plugins = isRecord(config) && Array.isArray(config.plugins) ? config.plugins : [];
  const kept: Record<string, string> = {};
  for (const plugin of plugins) {
    const options = isRecord(plugin) && isRecord(plugin.options) ? plugin.options : {};
    for (const name of ["browserPerson", "ardiaHome", "ardiaBinary"]) {
      const value = options[name];
      if (typeof value === "string" && value) kept[name] = value;
    }
  }
  return kept;
}

export function instanceOptionsFrom(
  options: BootstrapOptions,
  generator: InstanceGenerator,
  password: string,
): Record<string, unknown> {
  const installed = installedFiles(options, generator);
  const { opencode, ccProxyPath, claudePath } = binaries(options, installed);
  return {
    root: options.root,
    checkout: options.checkout,
    ocPlugin: options.ocPlugin,
    opencode,
    path: servicePath(options.home, opencode, installed.path),
    password,
    ...(installed.poolUrl ? { poolUrl: installed.poolUrl } : {}),
    ...(ccProxyPath ? { ccProxyPath } : {}),
    ...(claudePath ? { claudePath } : {}),
    ...installedBrowser(generator.instancePaths(options.root)),
    ...(options.browserPerson === undefined ? {} : { browserPerson: options.browserPerson }),
    ...providerOptions(generator, options.root),
  };
}

interface BootstrapContext {
  options: BootstrapOptions;
  generator: InstanceGenerator;
  paths: InstancePaths;
  agentPlist: string;
  /** Whether an existing service.json already carries a password. */
  configured: boolean;
  password: string;
  serviceFile: string;
  env: NodeJS.ProcessEnv;
  running: (name: string) => boolean;
}

function poolKeyPath(paths: InstancePaths): string {
  return join(paths.ccProxyRoot, "secrets", "pool-key");
}

function differencesFor(context: BootstrapContext, expected: Record<string, string>): string[] {
  const { options, paths, serviceFile, agentPlist, configured } = context;
  const differences: string[] = [];
  for (const [path, content] of Object.entries(expected)) {
    if (path === serviceFile && !configured) continue;
    if (!existsSync(path)) differences.push(`missing ${path}`);
    else if (readFileSync(path, "utf8") !== content) differences.push(`differs ${path}`);
    else if (!sameMode(path, 0o600)) differences.push(`mode ${path} (want 0600)`);
  }
  if (!configured) differences.push(`missing ${serviceFile} (password will be generated)`);
  const poolKey = poolKeyPath(paths);
  if (!existsSync(poolKey)) {
    differences.push(
      existsSync(options.poolKeySource)
        ? `missing ${poolKey} (will copy ${options.poolKeySource})`
        : `missing ${poolKey} and no pool key at ${options.poolKeySource}`,
    );
  }
  if (!existsSync(agentPlist) || readFileSync(agentPlist, "utf8") !== expected[paths.plist]) {
    differences.push(`${agentPlist} ${existsSync(agentPlist) ? "differs" : "missing"}`);
  }
  return differences;
}

/** Every value the run changes in the installed files. */
function changesIn(context: BootstrapContext, expected: Record<string, string>): string[] {
  const { paths, agentPlist, configured, serviceFile } = context;
  return Object.entries(expected).flatMap(([file, content]) => {
    if (file === serviceFile && !configured) return [];
    return fileChanges(file === paths.plist ? agentPlist : file, content);
  });
}

async function ensureStarted(
  context: BootstrapContext,
  label: string,
  agentPlist: string,
  timeoutMs: number,
): Promise<void> {
  bootstrap(agentPlist, context.env);
  if (!(await waitUntil(() => context.running(label), timeoutMs))) {
    throw new Error(
      `${label} did not start within ${timeoutMs / 1000} s (launchctl print gui/${uid()}/${label}; logs under ${context.paths.home})`,
    );
  }
}

async function applyBootstrap(context: BootstrapContext, label: string): Promise<string[]> {
  const { password, options, paths, generator, agentPlist, env, running } = context;
  const lines: string[] = [];
  if (running(label)) {
    bootout(label, env);
    if (!(await waitUntil(() => !running(label), 20_000))) {
      throw new Error(`${label} did not stop within 20 s`);
    }
  }

  // It keeps an existing service.json's password.
  generator.writeInstance(instanceOptionsFrom(options, generator, password));

  const poolKey = poolKeyPath(paths);
  if (!existsSync(poolKey)) {
    if (existsSync(options.poolKeySource)) {
      // Byte-for-byte copy, mode 0600: the pool key is compared verbatim by cc-proxy.
      writePrivateFile(poolKey, readFileSync(options.poolKeySource, "utf8"));
      lines.push(`copied pool key to ${poolKey}`);
    } else {
      lines.push(
        `warning: no pool key at ${options.poolKeySource}; copy the host's remote key to ${poolKey} (0600) before a Claude turn`,
      );
    }
  }
  ensurePrivateDir(paths.ccProxyRoot);
  const plistText = readFileSync(paths.plist, "utf8");
  if (!existsSync(agentPlist) || readFileSync(agentPlist, "utf8") !== plistText) {
    writePrivateFile(agentPlist, plistText);
    lines.push(`installed ${agentPlist}`);
  }
  await ensureStarted(context, label, agentPlist, 30_000);
  lines.push(`started ${label}`);
  return lines;
}

function planLines(
  up: boolean,
  label: string,
  differences: string[],
  changed: string[],
  dry: boolean,
): string[] {
  const action = dry ? "would" : "will";
  const lines: string[] = [];
  if (up) lines.push(`${dry ? "would stop" : "stopping"} ${label} (--restart)`);
  for (const line of differences) lines.push(`${action} ${verbLine(line)}`);
  for (const line of changed) lines.push(`${dry ? "would change" : "changed"} ${line}`);
  lines.push(
    `${action} write the instance files under this root, install the launch agent and launchctl bootstrap ${label}`,
  );
  return lines;
}

export async function bootstrapInstance(options: BootstrapOptions): Promise<BootstrapResult> {
  const env = { ...(options.env ?? process.env), HOME: options.home };
  const source = options.from ?? options.checkout;
  const generator = await loadGenerator(source);
  const { opencode } = binaries(options, installedFiles(options, generator));
  if (!existsSync(opencode)) {
    throw new Error(
      `OpenCode not found: ${opencode} (copy the host's binary there first: Trustme runs its own copy)`,
    );
  }
  const version = acceptedOpenCode(opencode, env);
  // First, so the plugin's first load finds it; a running instance takes it at its next start or plugin reload.
  const bun = checkoutBun(source, env);
  const launcher = await installLauncher({
    ocPlugin: options.ocPlugin.startsWith(`${options.checkout}/`)
      ? join(source, options.ocPlugin.slice(options.checkout.length))
      : options.ocPlugin,
    checkout: source,
    instanceHome: generator.instancePaths(options.root).home,
    home: options.home,
    ...(bun ? { bun } : {}),
    dryRun: options.dryRun,
    env,
  });
  const result = await installInstance(options, generator);
  const first = [launcher.line, `OpenCode ${version}: ${opencode}`];
  if (result.code !== EXIT_OK) return { ...result, lines: [...first, ...result.lines] };
  // So a new install's first agent command doesn't wait for the image; a failed pull only warns.
  const pull = await pullComputerImage(options.root, options.dryRun);
  return { ...result, lines: [...first, ...result.lines, pull.line] };
}

async function installInstance(
  options: BootstrapOptions,
  generator: InstanceGenerator,
): Promise<BootstrapResult> {
  const paths = generator.instancePaths(options.root);
  const label = generator.TRUSTME_OPENCODE_LABEL || INSTANCE_LABEL;
  if (!existsSync(options.checkout)) throw new Error(`checkout not found: ${options.checkout}`);
  if (!existsSync(options.ocPlugin)) {
    throw new Error(`oc-plugin not found: ${options.ocPlugin} (install Trustme's checkout first)`);
  }

  const env = options.env ?? process.env;
  const serviceFile = join(paths.configDir, "service.json");
  const existingService = readJsonFile(serviceFile);
  const existingPassword =
    isRecord(existingService) && typeof existingService.password === "string"
      ? existingService.password
      : undefined;
  const configured = existsSync(serviceFile) && existingPassword !== undefined;
  // With a service.json the generator keeps its password; without one the placeholder only lets
  // instanceFiles render the other files for comparison (writeInstance generates the real one).
  const password = configured ? existingPassword : "dry-run-placeholder";
  const expected = generator.instanceFiles(instanceOptionsFrom(options, generator, password));
  const agentPlist = agentPlistOf(options, generator);
  const context: BootstrapContext = {
    options,
    generator,
    paths,
    agentPlist,
    configured,
    password,
    serviceFile,
    env,
    running: (name: string) => isRunning(name, env),
  };
  const differences = differencesFor(context, expected);
  const changed = changesIn(context, expected);
  const up = context.running(label);

  if (differences.length === 0 && up) {
    return { code: EXIT_OK, lines: [`bootstrap: up to date (${label} running)`] };
  }
  if (differences.length === 0 && !up) {
    if (options.dryRun) {
      return {
        code: EXIT_OK,
        lines: [
          `files match; ${label} is not loaded: would run launchctl bootstrap gui/${uid()} ${agentPlist}`,
        ],
      };
    }
    await ensureStarted(context, label, agentPlist, 20_000);
    return { code: EXIT_OK, lines: [`started ${label}`] };
  }
  if (up && !options.restart && !options.dryRun) {
    return {
      code: EXIT_REFUSED,
      lines: [
        `refused: ${label} is running and the instance files changed; pass --restart to stop, regenerate and start`,
        ...[...differences, ...changed].map((line) => `  ${line}`),
      ],
    };
  }

  const plan = planLines(up, label, differences, changed, options.dryRun);
  if (options.dryRun) return { code: EXIT_OK, lines: plan };
  const lines = [
    ...plan.filter((line) => line.startsWith("stopping") || line.startsWith("changed")),
    ...(await applyBootstrap(context, label)),
  ];
  return { code: EXIT_OK, lines };
}

if (import.meta.main) {
  const home = homeDir();
  try {
    const options = parseBootstrapArgs(process.argv.slice(2), home);
    const result = await bootstrapInstance(options);
    emitResult(result, { json: options.json ?? false, dryRun: options.dryRun });
    process.exit(result.code);
  } catch (error) {
    if (error instanceof UsageError) {
      fail(error.message);
      process.exit(EXIT_USAGE);
    }
    fail(`bootstrap: ${errorMessage(error)}`);
    process.exit(EXIT_FAIL);
  }
}
