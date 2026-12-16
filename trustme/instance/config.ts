// The Trustme OpenCode instance's files on its host (docs/trustme.md#opencode-instance): a second OpenCode service
// beside the coding one, with its own HOME, XDG roots, database, config, port and launchd label, loading
// the host's live opencode-improved and Trustme's plugin from Trustme's own Hoorse checkout. It never owns a Claude pool: it reaches the host's
// pool as a remote client.
//
//   bun trustme/instance/config.ts --root <dir> --checkout <Trustme's Hoorse checkout> [--oc-plugin <dir>] [--opencode <binary>]
//     [--browser-person <person id>] [--ardia-binary <path>] [--ardia-home <dir>]
//
// writes the files (folders 0700, files 0600), keeps the password of an existing service.json, and prints how to load the
// launchd agent. It starts and stops nothing. The optional <root>/providers.json (host config, 0600) connects Neon and the image
// model: { "google": { "apiKey": "..." }, "bifrost": { "baseURL": "http://127.0.0.1:8080/v1", "apiKey": "...",
// "model": "mai-image-2.7" } }.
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

/**
 * Image models come from the host's model gateway, Bifrost: an OpenAI-compatible API (its address in providers.json) that
 * picks the upstream and records each request's cost. New images use MAI-Image 2.7 (the user, 2026-12-15). MAI can't take
 * an image upload, so edits go to GPT Image 2.6 Sunburst: the image model declares text input only, and OpenCode's
 * generate_image moves a request with images to an image model that takes them.
 */
export const IMAGE_PROVIDER_ID = "bifrost";
export const IMAGE_MODEL_ID = "mai-image-2.7";
export const EDIT_IMAGE_MODEL_ID = "gpt-image-2.6-sunburst";
export const IMAGE_MODEL = IMAGE_PROVIDER_ID + "/" + IMAGE_MODEL_ID;
/** OpenCode's OpenAI-compatible images provider package (Bearer auth, /images/generations): what the gateway speaks. */
export const IMAGE_PROVIDER_PACKAGE = "@opencode/ai/providers/openai-compatible/images";
/** Neon: OpenCode's own Google Gemini provider (gemini-4-neon is in its catalog), with the old Trustme's key. */
export const NEON_PROVIDER_ID = "google";
/** The only chat providers (the user, 2026-12-15): Claude through the host's pool, and Neon. */
export const CHAT_PROVIDER_IDS = ["claude-agent", NEON_PROVIDER_ID] as const;
/** Google tools that act through OpenCode's permission prompt (ask, never silently allowed by the instance). */
export const CONFIRM_TOOL_ACTIONS = [
  "gmail_send_draft",
  "gmail_send_message",
  "calendar_create_event",
] as const;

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
  /** Person id of the browser's owner; Ardia tools run only in turns by this person. */
  browserPerson?: string;
  /** The ardia command; the CLI defaults it to <login home>/.local/bin/ardia. */
  ardiaBinary?: string;
  /** The login home Ardia children use as HOME; the CLI defaults it to the login home. */
  ardiaHome?: string;
  /** Default model for OpenCode's generate_image tool (default bifrost/mai-image-2.7). */
  imageModel?: string;
  /** The image provider settings from host config; absent leaves image generation unwired. */
  imageProvider?: ImageProviderOptions;
  /** Neon's Gemini API key from host config; absent leaves the Neon agents without a model. */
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

/** The instance's opencode.json: opencode-improved with its own cc-proxy root, Trustme's plugin with its options, and image generation. */
export function openCodeConfig(options: InstanceOptions) {
  const paths = instancePaths(options.root);
  const provider = options.imageProvider;
  const imageModelId = provider?.model ?? IMAGE_MODEL_ID;
  const pluginOptions: Record<string, unknown> = { root: options.root };
  // The plugin hides every other provider's image models (Neon's Google catalog has some), so edits stay on the gateway.
  if (provider) pluginOptions.imageProvider = IMAGE_PROVIDER_ID;
  if (options.browserPerson) pluginOptions.browserPerson = options.browserPerson;
  if (options.ardiaBinary) pluginOptions.ardiaBinary = options.ardiaBinary;
  if (options.ardiaHome) pluginOptions.ardiaHome = options.ardiaHome;
  return {
    websearch: { provider: "exa" },
    permissions: [
      { action: "websearch", resource: "*", effect: "allow" },
      ...CONFIRM_TOOL_ACTIONS.map((action) => ({ action, resource: "*", effect: "ask" })),
    ],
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
    ],
    experimental: {
      todo: true,
      image_generate: {
        model: options.imageModel ?? IMAGE_PROVIDER_ID + "/" + imageModelId,
      },
    },
    // Models come only from Trustme's providers, whatever else OpenCode's catalog or the environment offers.
    enabled_providers: [...CHAT_PROVIDER_IDS, ...(provider ? [IMAGE_PROVIDER_ID] : [])],
    ...(provider || options.neon
      ? {
          providers: {
            ...(options.neon
              ? { [NEON_PROVIDER_ID]: { name: "Neon", settings: { apiKey: options.neon.apiKey } } }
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
  const deployment = provider.modelID;
  const image = (input: string[]) => ({
    tools: false,
    input,
    output: ["image"],
    temperature: false,
  });
  return {
    package: provider.package ?? IMAGE_PROVIDER_PACKAGE,
    name: provider.name ?? "Bifrost",
    settings: { baseURL: provider.baseURL, apiKey: provider.apiKey },
    models: {
      [id]: {
        ...(deployment ? { modelID: deployment } : {}),
        type: "image",
        name: provider.modelName ?? (provider.model ? id : "MAI Image 2.7"),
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

/** Host config <root>/providers.json's google (Neon) entry, when present. */
export function readNeonProvider(root: string): { apiKey: string } | undefined {
  const path = join(root, "providers.json");
  if (!existsSync(path)) return undefined;
  const entry = (JSON.parse(readFileSync(path, "utf8")) as { google?: unknown }).google;
  if (!entry || typeof entry !== "object") return undefined;
  const apiKey = (entry as Record<string, unknown>).apiKey;
  if (typeof apiKey !== "string" || !apiKey)
    throw new Error("trustme instance: providers.json google needs apiKey");
  return { apiKey };
}

/** Host config <root>/providers.json's bifrost entry, when present. */
export function readImageProvider(root: string): ImageProviderOptions | undefined {
  const path = join(root, "providers.json");
  if (!existsSync(path)) return undefined;
  const parsed = JSON.parse(readFileSync(path, "utf8")) as { bifrost?: unknown };
  const entry = parsed.bifrost;
  if (!entry || typeof entry !== "object") return undefined;
  const value = entry as Record<string, unknown>;
  if (
    typeof value.baseURL !== "string" ||
    !value.baseURL ||
    typeof value.apiKey !== "string" ||
    !value.apiKey
  )
    throw new Error("trustme instance: providers.json bifrost needs baseURL and apiKey");
  const optional = (key: string) =>
    typeof value[key] === "string" && value[key] ? (value[key] as string) : undefined;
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
  const neon = readNeonProvider(resolve(root));
  const files = writeInstance({
    root: resolve(root),
    checkout: resolve(checkout),
    ocPlugin: ocPlugin ? resolve(ocPlugin) : join(home, ...LIVE_OC_PLUGIN),
    opencode: resolve(flag("opencode") ?? join(home, ".opencode", "bin", "opencode")),
    path: [".local/bin", ".opencode/bin", ".bun/bin", ".cargo/bin"]
      .map((dir) => join(home, dir))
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
