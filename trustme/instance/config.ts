// The Trustme OpenCode instance's files on its host (docs/trustme.md#opencode-instance): a second OpenCode service
// beside the coding one, with its own HOME, XDG roots, database, config, port and launchd label, loading
// the host's live opencode-improved and Trustme's plugin from Trustme's own Hoorse checkout. It never owns a Claude pool: it reaches the host's
// pool as a remote client.
//
//   bun trustme/instance/config.ts --root <dir> --checkout <Trustme's Hoorse checkout> [--oc-plugin <dir>] [--opencode <binary>]
//
// writes the files (folders 0700, files 0600), keeps the password of an existing service.json, and prints how to load the
// launchd agent. It starts and stops nothing.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const TRUSTME_OPENCODE_PORT = 49375;
export const TRUSTME_OPENCODE_LABEL = "com.ragokan.trustme-opencode";
/** The host's Claude pool, which its coding OpenCode serves (docs/accounts.md). */
export const HOST_POOL_URL = "http://127.0.0.1:7476";
/** The host's live opencode-improved, under the login home: the plugin of the checkout its coding OpenCode loads. */
export const LIVE_OC_PLUGIN = ["coding", "hoorse-live", "packages", "oc-plugin"];

export interface InstanceOptions {
  /** The instance's root, e.g. ~/.trustme. */
  root: string;
  /** Trustme's Hoorse checkout, which Trustme's plugin loads from. */
  checkout: string;
  /**
   * The opencode-improved the host's coding OpenCode loads (LIVE_OC_PLUGIN). Both services run the same one, and a Trustme
   * update never moves it.
   */
  ocPlugin: string;
  /** The OpenCode binary, the one the coding service runs. */
  opencode: string;
  /** The service's reviewed PATH: launchd passes nothing else. */
  path: string;
  /** The service password (service.json). */
  password: string;
  poolUrl?: string;
  ccProxyPath?: string;
  claudePath?: string;
}

/** Where everything of an instance at `root` lives. */
export function instancePaths(root: string) {
  const opencode = join(root, "opencode");
  return {
    home: join(root, "home"),
    config: join(opencode, "config"),
    data: join(opencode, "data"),
    state: join(opencode, "state"),
    cache: join(opencode, "cache"),
    /** OPENCODE_CONFIG_DIR, and XDG_CONFIG_HOME/opencode: opencode.json and the native launch settings. */
    configDir: join(opencode, "config", "opencode"),
    db: join(opencode, "data", "opencode.db"),
    ccProxyRoot: join(root, "cc-proxy"),
    plist: join(root, "launchd", `${TRUSTME_OPENCODE_LABEL}.plist`),
  };
}

/**
 * The service's environment: OpenCode's tested isolation (opencode-improved's openCodeEnvironment) for a long-lived
 * service. OPENCODE_IMPROVED_CC_PROXY_OWNER=0 keeps the plugin from starting a cc-proxy of its own whatever the
 * config says, so the host's coding OpenCode stays the one pool owner.
 */
export function instanceEnvironment(options: InstanceOptions): Record<string, string> {
  const paths = instancePaths(options.root);
  return {
    HOME: paths.home,
    XDG_CONFIG_HOME: paths.config,
    XDG_DATA_HOME: paths.data,
    XDG_STATE_HOME: paths.state,
    XDG_CACHE_HOME: paths.cache,
    OPENCODE_CONFIG_DIR: paths.configDir,
    OPENCODE_DB: paths.db,
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_IMPROVED_CC_PROXY_OWNER: "0",
    PATH: options.path,
    LANG: "en_US.UTF-8",
    OPENCODE_LOG_LEVEL: "WARN",
    BUN_CONFIG_MAX_HTTP_REQUESTS: "1024",
    NODE_ENV: "production",
    ...(options.claudePath ? { OPENCODE_CLAUDE_PATH: options.claudePath } : {}),
    ...(options.ccProxyPath ? { OPENCODE_IMPROVED_CC_PROXY_PATH: options.ccProxyPath } : {}),
  };
}

/** The instance's opencode.json: opencode-improved with its own cc-proxy root, and Trustme's plugin. */
export function openCodeConfig(options: InstanceOptions) {
  const paths = instancePaths(options.root);
  return {
    websearch: { provider: "exa" },
    permissions: [{ action: "websearch", resource: "*", effect: "allow" }],
    plugins: [
      {
        package: options.ocPlugin,
        options: {
          ccProxyRoot: paths.ccProxyRoot,
          ...(options.ccProxyPath ? { ccProxyPath: options.ccProxyPath } : {}),
        },
      },
      { package: join(options.checkout, "trustme", "opencode-plugin") },
    ],
    experimental: { todo: true },
  };
}

const escapeXml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The launchd agent (gui domain) that runs the service, as UPDATE.md's plain launchd service. */
export function launchdPlist(options: InstanceOptions): string {
  const environment = Object.entries(instanceEnvironment(options))
    .map(([key, value]) => `  <key>${escapeXml(key)}</key><string>${escapeXml(value)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${TRUSTME_OPENCODE_LABEL}</string>
<key>ProgramArguments</key><array>
  <string>${escapeXml(options.opencode)}</string><string>serve</string><string>--service</string>
</array>
<key>EnvironmentVariables</key><dict>
${environment}
</dict>
<key>WorkingDirectory</key><string>${escapeXml(instancePaths(options.root).home)}</string>
<key>Umask</key><integer>63</integer>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>10</integer>
</dict></plist>
`;
}

/** Every file of the instance, by absolute path. The pool key (cc-proxy/secrets) is copied at install, never here. */
export function instanceFiles(options: InstanceOptions): Record<string, string> {
  for (const [name, path] of [
    ["root", options.root],
    ["checkout", options.checkout],
    ["ocPlugin", options.ocPlugin],
    ["opencode", options.opencode],
  ]) {
    if (!isAbsolute(path!))
      throw new Error(`trustme instance: ${name} must be an absolute path, got ${path}`);
  }
  const paths = instancePaths(options.root);
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  return {
    [join(paths.configDir, "opencode.json")]: json(openCodeConfig(options)),
    [join(paths.configDir, "service.json")]: json({
      hostname: "127.0.0.1",
      port: TRUSTME_OPENCODE_PORT,
      password: options.password,
    }),
    [join(paths.ccProxyRoot, "config.json")]: json({
      remotePool: { url: options.poolUrl ?? HOST_POOL_URL },
    }),
    [paths.plist]: launchdPlist(options),
  };
}

/** Write the instance's folders and files; the password of an existing service.json is kept. */
export function writeInstance(options: Omit<InstanceOptions, "password">): Record<string, string> {
  const paths = instancePaths(options.root);
  const service = join(paths.configDir, "service.json");
  const password = existsSync(service)
    ? (JSON.parse(readFileSync(service, "utf8")) as { password: string }).password
    : randomBytes(32).toString("base64url");
  const files = instanceFiles({ ...options, password });
  for (const dir of [
    options.root,
    paths.home,
    paths.config,
    paths.data,
    paths.state,
    paths.cache,
    paths.configDir,
    join(paths.ccProxyRoot, "secrets"),
  ]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, content, { mode: 0o600 });
  }
  return files;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const home = homedir();
  const root = flag("root");
  const checkout = flag("checkout");
  if (!root || !checkout) {
    console.error(
      "usage: bun trustme/instance/config.ts --root <dir> --checkout <Trustme's Hoorse checkout> [--oc-plugin <dir>] [--opencode <binary>]",
    );
    process.exit(2);
  }
  const ocPlugin = flag("oc-plugin");
  const files = writeInstance({
    root: resolve(root),
    checkout: resolve(checkout),
    ocPlugin: ocPlugin ? resolve(ocPlugin) : join(home, ...LIVE_OC_PLUGIN),
    opencode: resolve(flag("opencode") ?? join(home, ".opencode", "bin", "opencode")),
    path: [".local/bin", ".opencode/bin", ".bun/bin", ".cargo/bin"]
      .map((dir) => join(home, dir))
      .concat(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"])
      .join(":"),
  });
  for (const path of Object.keys(files)) console.log(`wrote ${path}`);
  const plist = instancePaths(resolve(root)).plist;
  console.log(
    `load: cp ${plist} ~/Library/LaunchAgents/ && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/${TRUSTME_OPENCODE_LABEL}.plist`,
  );
}
