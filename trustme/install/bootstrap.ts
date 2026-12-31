// trustme/install/bootstrap.ts — generate the Trustme OpenCode instance's files with the checkout's
// trustme/instance/config.ts, install its launchd agent and start it. A second run with the same
// inputs is a no-op: no file is rewritten and launchd is not touched when the agent is already
// running. Last, it pulls the agents' computers' image (computers.ts --pull).
//
//   bun trustme/install/bootstrap.ts [--root DIR] [--checkout DIR] [--oc-plugin DIR] [--opencode BIN]
//        [--cc-proxy-path BIN] [--claude-path BIN] [--browser-person ID]
//        [--pool-key-source FILE] [--restart] [--dry-run] [--json]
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
  ocPlugin: string;
  opencode: string;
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
  "usage: bun trustme/install/bootstrap.ts [--root DIR] [--checkout DIR] [--oc-plugin DIR] [--opencode BIN] [--cc-proxy-path BIN] [--claude-path BIN] [--browser-person ID] [--pool-key-source FILE] [--restart] [--dry-run] [--json]";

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
    ],
    switches: ["restart", "dry-run", "json"],
  });
  if (args.has("help")) throw new UsageError(USAGE);
  if (args.positionals.length) throw new UsageError(`unexpected argument ${args.positionals[0]}`);
  const root = resolve(expandHome(args.get("root", join(home, ".trustme"))!));
  const ccProxy = join(home, ".local/bin/cc-proxy");
  const claude = join(home, ".local/bin/claude");
  const ccProxyFlag = args.get("cc-proxy-path");
  const claudeFlag = args.get("claude-path");
  let ccProxyPath: string | undefined;
  if (ccProxyFlag) ccProxyPath = resolve(expandHome(ccProxyFlag));
  else if (existsSync(ccProxy)) ccProxyPath = ccProxy;
  let claudePath: string | undefined;
  if (claudeFlag) claudePath = resolve(expandHome(claudeFlag));
  else if (existsSync(claude)) claudePath = claude;
  const checkout = resolve(expandHome(args.get("checkout", join(root, "hoorse"))!));
  return {
    root,
    checkout,
    ocPlugin: resolve(expandHome(args.get("oc-plugin", join(checkout, "packages/oc-plugin"))!)),
    opencode: resolve(expandHome(args.get("opencode", join(root, "opencode/bin/opencode"))!)),
    ccProxyPath,
    claudePath,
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
 * The reviewed PATH of the instance's launchd agent: the live agent on the Trustme host. ~/.bun/bin stays: an AOT
 * OpenCode needs `bun` on PATH, and so does oc-plugin's Claude launcher run from source, since BUN_BE_BUN can't
 * turn an AOT OpenCode into Bun.
 */
function reviewedPath(home: string, opencode: string): string {
  return [
    dirname(opencode),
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
  ].join(":");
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
  return {
    root: options.root,
    checkout: options.checkout,
    ocPlugin: options.ocPlugin,
    opencode: options.opencode,
    path: reviewedPath(options.home, options.opencode),
    password,
    ...(options.ccProxyPath ? { ccProxyPath: options.ccProxyPath } : {}),
    ...(options.claudePath ? { claudePath: options.claudePath } : {}),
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

function planLines(up: boolean, label: string, differences: string[], dry: boolean): string[] {
  const action = dry ? "would" : "will";
  const lines: string[] = [];
  if (up) lines.push(`${dry ? "would stop" : "stopping"} ${label} (--restart)`);
  for (const line of differences) lines.push(`${action} ${verbLine(line)}`);
  lines.push(
    `${action} write the instance files under this root, install the launch agent and launchctl bootstrap ${label}`,
  );
  return lines;
}

export async function bootstrapInstance(options: BootstrapOptions): Promise<BootstrapResult> {
  // First, so the plugin's first load finds it; a running instance takes it at its next start or plugin reload.
  const env = { ...(options.env ?? process.env), HOME: options.home };
  const generator = await loadGenerator(options.checkout);
  const bun = checkoutBun(options.checkout, env);
  const launcher = await installLauncher({
    ocPlugin: options.ocPlugin,
    checkout: options.checkout,
    instanceHome: generator.instancePaths(options.root).home,
    home: options.home,
    ...(bun ? { bun } : {}),
    dryRun: options.dryRun,
    env,
  });
  const result = await installInstance(options);
  if (result.code !== EXIT_OK) return { ...result, lines: [launcher.line, ...result.lines] };
  // So a new install's first agent command doesn't wait for the image; a failed pull only warns.
  const pull = await pullComputerImage(options.root, options.dryRun);
  return { ...result, lines: [launcher.line, ...result.lines, pull.line] };
}

async function installInstance(options: BootstrapOptions): Promise<BootstrapResult> {
  const generator = await loadGenerator(options.checkout);
  const paths = generator.instancePaths(options.root);
  const label = generator.TRUSTME_OPENCODE_LABEL || INSTANCE_LABEL;
  if (!existsSync(options.checkout)) throw new Error(`checkout not found: ${options.checkout}`);
  if (!existsSync(options.ocPlugin)) {
    throw new Error(`oc-plugin not found: ${options.ocPlugin} (install Trustme's checkout first)`);
  }
  if (!existsSync(options.opencode)) {
    throw new Error(
      `OpenCode not found: ${options.opencode} (copy the host's binary there first: Trustme runs its own copy)`,
    );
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
  const agentPlist = join(options.launchAgentsDir, `${label}.plist`);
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
        ...differences.map((line) => `  ${line}`),
      ],
    };
  }

  const plan = planLines(up, label, differences, options.dryRun);
  if (options.dryRun) return { code: EXIT_OK, lines: plan };
  const lines = [
    ...plan.filter((line) => line.startsWith("stopping")),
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
