// The Trustme OpenCode instance's files on its host (docs/trustme.md#opencode-instance): a second OpenCode service
// beside the coding one, with its own HOME, XDG roots, database, config, port and launchd label, loading
// opencode-improved and Trustme's plugin, both from Trustme's own Hoorse checkout. It never owns a Claude pool: it reaches the host's
// pool as a remote client.
//
//   bun trustme/instance/config.ts --root <dir> --checkout <Trustme's Hoorse checkout> [--oc-plugin <dir>] [--opencode <binary>]
//     [--browser-person <person id>] [--ardia-binary <path>] [--ardia-home <dir>]
//
// writes the files (folders 0700, files 0600), keeps the password of an existing service.json, and prints how to load the
// launchd agent. It starts and stops nothing. The optional <root>/providers.json (host config, 0600) connects Gemini AI and the image
// model: { "google": { "apiKey": "..." }, "aigateway": { "baseURL": "https://aigateway.example.test/v1", "apiKey": "..." } }.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { ACTING_TOOLS } from "../opencode-plugin/src/google/names";

export const TRUSTME_OPENCODE_PORT = 49375;
export const TRUSTME_OPENCODE_LABEL = "com.ragokan.trustme-opencode";
/** The host's Claude pool, which its coding OpenCode serves (docs/accounts.md). */
export const HOST_POOL_URL = "http://127.0.0.1:7476";
/**
 * OpenCode's own plugins the instance does without: the native cross-session tools, which would let any Agent message any
 * session, and the tools that rename and move sessions, make worktrees and list models. The sandbox refuses all of them.
 */
export const OFF_PLUGINS = ["-opencode.tool.cross-session", "-opencode.tools"];
/**
 * More tools the sandbox always refuses (opencode-plugin/src/sandbox/tools.ts), by their permission: Code Mode and the
 * tools reached through it, and opencode-improved's that message any session or link a chat to GitHub. A denied tool is
 * left out of every model request.
 */
const REFUSED_TOOLS = [
  "execute",
  "classify",
  "automation_*",
  "opencode_*",
  "peer_send",
  "peer_status",
  "edit_work_items",
];

/**
 * Image models come from the host's AI Gateway: an OpenAI-compatible API (its address in providers.json) that picks the
 * upstream and records each request's cost. It matches model names case-sensitively, so MAI goes by its gateway name
 * (IMAGE_MODEL_GATEWAY_ID) under a lowercase OpenCode id. New images use MAI-Image 2.7 (the user, 2026-12-15). MAI can't take
 * an image upload, so edits go to GPT Image 2.6 Sunburst: the image model declares text input only, and OpenCode's
 * generate_image moves a request with images to an image model that takes them.
 */
export const IMAGE_PROVIDER_ID = "aigateway";
export const IMAGE_MODEL_ID = "mai-image-2.7";
export const IMAGE_MODEL_GATEWAY_ID = "MAI-Image-2.7";
export const EDIT_IMAGE_MODEL_ID = "gpt-image-2.6-sunburst";
export const IMAGE_MODEL = IMAGE_PROVIDER_ID + "/" + IMAGE_MODEL_ID;
/** OpenCode's OpenAI-compatible images provider package (Bearer auth, /images/generations): what the gateway speaks. */
export const IMAGE_PROVIDER_PACKAGE = "@opencode/ai/providers/openai-compatible/images";
/** Gemini AI: OpenCode's own Google provider, which the plugin narrows to gemini-4-neon, gemini-helium and gemini-4-hydrogen (opencode-plugin/src/gemini.ts), with the old Trustme's key. */
export const NEON_PROVIDER_ID = "google";
/** Gemini AI's entry without its key. Its models are OpenCode's own catalog entries. */
export const GEMINI_AI_PROVIDER = { name: "Gemini AI" };
/** The only chat providers (the user, 2026-12-15): Claude through the host's pool, and Gemini AI. */
export const CHAT_PROVIDER_IDS = ["claude-agent", NEON_PROVIDER_ID] as const;

export interface ImageProviderOptions {
  baseURL: string;
  apiKey: string;
  /** The model's id in OpenCode; defaults to mai-image-2.7. */
  model?: string;
  /** The model name the gateway is asked for when that differs from `model`. */
  modelID?: string;
  /** The model's display name. */
  modelName?: string;
  package?: string;
  name?: string;
}

export interface InstanceOptions {
  /** The instance's root, e.g. ~/.trustme. */
  root: string;
  /** Trustme's Hoorse checkout, which Trustme's plugin loads from. */
  checkout: string;
  /**
   * The opencode-improved the instance loads, by default `packages/oc-plugin` in Trustme's own checkout: the host's live
   * checkout, which its coding OpenCode loads, can move to another commit or OpenCode version without moving Trustme.
   */
  ocPlugin: string;
  /**
   * The OpenCode binary, by default Trustme's own copy (instancePaths().binary): an upgrade of the host's OpenCode would
   * otherwise move the instance too and run its forward-only database migration.
   */
  opencode: string;
  /** The service's reviewed PATH: launchd passes nothing else. */
  path: string;
  /** The service password (service.json). */
  password: string;
  poolUrl?: string;
  ccProxyPath?: string;
  claudePath?: string;
  /** Person id of the browser's owner; Ardia tools run only in turns by this person. */
  browserPerson?: string;
  /** The ardia command; the CLI defaults it to <login home>/.local/bin/ardia. */
  ardiaBinary?: string;
  /** The login home Ardia children use as HOME; the CLI defaults it to the login home. */
  ardiaHome?: string;
  /** Default model for OpenCode's generate_image tool (default aigateway/mai-image-2.7). */
  imageModel?: string;
  /** The image provider settings from host config; absent leaves image generation unwired. */
  imageProvider?: ImageProviderOptions;
  /** Gemini AI's API key from host config; absent leaves the agents that use it without a model. */
  neon?: { apiKey: string };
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
    /** Trustme's own copy of the OpenCode binary: upgrading the host's OpenCode never moves the instance. */
    binary: join(opencode, "bin", "opencode"),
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
    // Bun 1.5 Happy Eyeballs waits 250 ms before trying IPv4 when IPv6 black-holes; 0 restores
    // immediate parallel fallback (harmless for OpenCode's own embedded runtime).
    BUN_CONFIG_CONNECT_ATTEMPT_DELAY_MS: "0",
    NODE_ENV: "production",
    ...(options.claudePath ? { OPENCODE_CLAUDE_PATH: options.claudePath } : {}),
    ...(options.ccProxyPath ? { OPENCODE_IMPROVED_CC_PROXY_PATH: options.ccProxyPath } : {}),
  };
}

/**
 * The instance's opencode.json: opencode-improved with its own cc-proxy root, Trustme's plugin with its options, no
 * cross-session tools, and image generation.
 */
export function openCodeConfig(options: InstanceOptions) {
  const paths = instancePaths(options.root);
  const provider = options.imageProvider;
  const imageModelId = provider?.model ?? IMAGE_MODEL_ID;
  const pluginOptions: Record<string, unknown> = { root: options.root };
  // The plugin hides every other provider's image models (Gemini AI's Google catalog has some), so edits stay on the gateway.
  if (provider) pluginOptions.imageProvider = IMAGE_PROVIDER_ID;
  if (options.browserPerson) pluginOptions.browserPerson = options.browserPerson;
  if (options.ardiaBinary) pluginOptions.ardiaBinary = options.ardiaBinary;
  if (options.ardiaHome) pluginOptions.ardiaHome = options.ardiaHome;
  return {
    websearch: { provider: "exa" },
    // Claude reduces larger images to this; OpenCode resizes them as it stores them (its default is 2000).
    media: { image: { max_width: 1568, max_height: 1568 } },
    // OpenCode adds these after every Agent's own rules, and the last match wins: only what no agent may ever use.
    permissions: REFUSED_TOOLS.map((action) => ({
      action,
      resource: "*",
      effect: "deny" as const,
    })),
    // A policy applies after the rules and never lifts a deny, so these ask whatever a rule allows, with the plugin or
    // without it. The shell is the one that runs in an agent's computer and nowhere else (docs/trustme.md#agent-computers).
    policies: [...ACTING_TOOLS].map((tool) => ({
      action: "experimental.tool.auto",
      resource: `${tool}:*`,
      effect: "deny" as const,
    })),
    shell: join(options.checkout, "trustme", "opencode-plugin", "bin", "sh"),
    plugins: [
      {
        package: options.ocPlugin,
        options: {
          ccProxyRoot: paths.ccProxyRoot,
          ...(options.ccProxyPath ? { ccProxyPath: options.ccProxyPath } : {}),
        },
      },
      {
        package: join(options.checkout, "trustme", "opencode-plugin"),
        options: pluginOptions,
      },
      ...OFF_PLUGINS,
    ],
    experimental: {
      todo: true,
      image_generate: {
        model: options.imageModel ?? IMAGE_PROVIDER_ID + "/" + imageModelId,
      },
      // One level of subagents: OpenCode 2.6.0 allows two by default. OpenCode 2.5.1 ignores the key.
      subagent_depth: 1,
    },
    // Models come only from Trustme's providers, whatever else OpenCode's catalog or the environment offers.
    enabled_providers: [...CHAT_PROVIDER_IDS, ...(provider ? [IMAGE_PROVIDER_ID] : [])],
    ...(provider || options.neon
      ? {
          providers: {
            ...(options.neon
              ? {
                  [NEON_PROVIDER_ID]: {
                    ...GEMINI_AI_PROVIDER,
                    settings: { apiKey: options.neon.apiKey },
                  },
                }
              : {}),
            ...(provider ? { [IMAGE_PROVIDER_ID]: imageProviderEntry(provider) } : {}),
          },
        }
      : {}),
  };
}

/** The image provider: the host's gateway address and key, the image model for new images and the one for edits. */
function imageProviderEntry(provider: ImageProviderOptions) {
  const id = provider.model ?? IMAGE_MODEL_ID;
  const deployment =
    provider.modelID ?? (id === IMAGE_MODEL_ID ? IMAGE_MODEL_GATEWAY_ID : undefined);
  const image = (input: string[]) => ({
    tools: false,
    input,
    output: ["image"],
    temperature: false,
  });
  return {
    package: provider.package ?? IMAGE_PROVIDER_PACKAGE,
    name: provider.name ?? "AI Gateway",
    settings: { baseURL: provider.baseURL, apiKey: provider.apiKey },
    models: {
      [id]: {
        ...(deployment ? { modelID: deployment } : {}),
        type: "image",
        name: provider.modelName ?? (id === IMAGE_MODEL_ID ? "MAI Image 2.7" : id),
        // OpenCode's images package asks for response_format b64_json from every model but GPT Image, and MAI refuses the
        // field; null leaves it out. MAI returns base64 anyway.
        settings: { response_format: null },
        capabilities: image(["text"]),
        limit: { context: 0, output: 0 },
      },
      [EDIT_IMAGE_MODEL_ID]: {
        type: "image",
        name: "GPT Image 2.6 Sunburst",
        capabilities: image(["text", "image"]),
        limit: { context: 0, output: 0 },
      },
    },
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
    if (!isAbsolute(path))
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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Write the instance's folders and files; the password of an existing service.json is kept. */
export function writeInstance(options: Omit<InstanceOptions, "password">): Record<string, string> {
  const paths = instancePaths(options.root);
  const service = join(paths.configDir, "service.json");
  const stored: unknown = existsSync(service)
    ? JSON.parse(readFileSync(service, "utf8"))
    : undefined;
  const password =
    isObject(stored) && typeof stored.password === "string"
      ? stored.password
      : Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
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

/** Host config <root>/providers.json's google (Gemini AI) entry, when present. */
export function readNeonProvider(root: string): { apiKey: string } | undefined {
  const path = join(root, "providers.json");
  if (!existsSync(path)) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  const entry = isObject(parsed) ? parsed.google : undefined;
  if (!isObject(entry)) return undefined;
  const apiKey = entry.apiKey;
  if (typeof apiKey !== "string" || !apiKey)
    throw new Error("trustme instance: providers.json google needs apiKey");
  return { apiKey };
}

/** Host config <root>/providers.json's aigateway entry, when present. */
export function readImageProvider(root: string): ImageProviderOptions | undefined {
  const path = join(root, "providers.json");
  if (!existsSync(path)) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  const value = isObject(parsed) ? parsed[IMAGE_PROVIDER_ID] : undefined;
  if (!isObject(value)) return undefined;
  if (
    typeof value.baseURL !== "string" ||
    !value.baseURL ||
    typeof value.apiKey !== "string" ||
    !value.apiKey
  )
    throw new Error(
      `trustme instance: providers.json ${IMAGE_PROVIDER_ID} needs baseURL and apiKey`,
    );
  const optional = (key: string) =>
    typeof value[key] === "string" && value[key] ? value[key] : undefined;
  return {
    baseURL: value.baseURL,
    apiKey: value.apiKey,
    ...(optional("model") ? { model: optional("model") } : {}),
    ...(optional("modelID") ? { modelID: optional("modelID") } : {}),
    ...(optional("modelName") ? { modelName: optional("modelName") } : {}),
    ...(optional("package") ? { package: optional("package") } : {}),
    ...(optional("name") ? { name: optional("name") } : {}),
  };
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
  const browserPerson = flag("browser-person");
  const ardiaHome = resolve(flag("ardia-home") ?? home);
  const ardiaBinary = resolve(flag("ardia-binary") ?? join(ardiaHome, ".local", "bin", "ardia"));
  const imageProvider = readImageProvider(resolve(root)) ?? undefined;
  const opencode = resolve(flag("opencode") ?? instancePaths(resolve(root)).binary);
  const neon = readNeonProvider(resolve(root));
  const files = writeInstance({
    root: resolve(root),
    checkout: resolve(checkout),
    ocPlugin: resolve(ocPlugin ?? join(checkout, "packages", "oc-plugin")),
    opencode,
    path: [
      join(home, ".local/bin"),
      dirname(opencode),
      join(home, ".bun/bin"),
      join(home, ".cargo/bin"),
    ]
      .concat(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"])
      .join(":"),
    ...(browserPerson ? { browserPerson } : {}),
    ardiaBinary,
    ardiaHome,
    ...(imageProvider ? { imageProvider } : {}),
    ...(neon ? { neon } : {}),
  });
  for (const path of Object.keys(files)) console.log(`wrote ${path}`);
  const plist = instancePaths(resolve(root)).plist;
  console.log(
    `load: cp ${plist} ~/Library/LaunchAgents/ && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/${TRUSTME_OPENCODE_LABEL}.plist`,
  );
}
