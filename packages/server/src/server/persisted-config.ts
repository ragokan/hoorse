import "@hoorse/protocol/arktype.config";
import { existsSync, readFileSync } from "node:fs";

import path from "node:path";

import { type, type ArkErrors, type Out } from "arktype";
import { MACHINE_DESTINATION } from "@hoorse/protocol/machine";

import {
  ensurePrivateFile,
  ensurePrivateFileAsync,
  writePrivateFileAtomic,
  writePrivateFileAtomicSync,
} from "./private-files.js";
import { betaInitialConfig, productionDaemonHome } from "./beta-config.js";
import { cliIdentity } from "./cli-identity.js";
import { isNotFound } from "../utils/errno.js";

export const LogLevelSchema = type("'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal'");

const NonArrayObject = type("object").narrow(
  (value, ctx) => !Array.isArray(value) || ctx.mustBe("an object"),
);

// These plain definitions also supply the CLI's dotted configuration paths.
function configObject<const Fields extends object>(fields: Fields) {
  return [{ ...fields, "+": "reject" }, "&", NonArrayObject] as const;
}

const BcryptHashSchema = type.string.matching(
  /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/,
  "Expected a bcrypt hash",
);
// SSH destinations Machine reads, from the daemon user's own ~/.ssh/config and keys.
const MachineDestinations = type(MACHINE_DESTINATION).array().atMostLength(16);

const OpenCodeUrl = type("string.trim")
  .narrow((url, ctx) => URL.canParse(url) || ctx.reject({ message: "Invalid URL" }))
  .pipe((url) => url.replace(/[\t\n\r]/g, ""));

const configDefinition = configObject({
  "$schema?": "string",
  "version?": "1",
  "machines?": MachineDestinations,
  "daemon?": configObject({
    "listen?": "string",
    "hostnames?": "true | string[]",
    // Each encrypted hostname must also appear in hostnames. HOORSE_ENCRYPTED_HOSTNAMES adds
    // more; both settings apply on restart.
    "encryptedHostnames?": "string[]",
    "cors?": configObject({ "allowedOrigins?": "string[]" }),
    "auth?": configObject({ "password?": BcryptHashSchema }),
    // Without a password, anyone who can reach a non-loopback listen address controls the daemon.
    "allowNetworkWithoutPassword?": "boolean",
    // Needed only with Expo enhanced push security. HOORSE_EXPO_ACCESS_TOKEN overrides it.
    "push?": configObject({ "expoAccessToken?": "string > 0" }),
  }),
  "opencode?": configObject({
    "service?": configObject({
      "mode?": "'external'",
      // Manual external endpoints pin URL/auth; native mode discovers both from registration.
      "url?": OpenCodeUrl,
      "password?": "string > 0",
      "passwordSource?": "'native'",
    }),
  }),
  "log?": configObject({
    "level?": LogLevelSchema,
    "console?": configObject({ "level?": LogLevelSchema }),
    "file?": configObject({
      "path?": "string > 0",
      "rotate?": configObject({
        "maxSize?": "string > 0",
        "maxFiles?": "number.integer & number.safe & number > 0",
      }),
    }),
  }),
});

export const PersistedConfigSchema = type(configDefinition).narrow(({ opencode }, ctx) => {
  const service = opencode?.service;
  return (
    service?.passwordSource === undefined ||
    (service.mode === "external" && service.password === undefined) ||
    ctx.reject({
      message: "Native password source requires external mode and no inline password",
      relativePath: ["opencode", "service"],
    })
  );
});

// ArkType 3.0.10 infers a morph in a tuple expression nested in another, like `service.url`, as
// the morph rather than its output. Drop Distilled once `.infer` gives `url?: string`.
type Distilled<T> = T extends (input: never) => Out<infer Output>
  ? Output
  : T extends readonly unknown[]
    ? T
    : T extends object
      ? { [Key in keyof T]: Distilled<T[Key]> }
      : T;
export type PersistedConfig = Distilled<typeof PersistedConfigSchema.infer>;

const CONFIG_FILENAME = "config.json";

// No daemon.listen: the default follows the password (resolveConfigFromPersisted in config.ts).
const DEFAULT_PERSISTED_CONFIG = PersistedConfigSchema.assert({ version: 1 });

/**
 * What a home with no config.json starts with: the defaults, or for `hoorse-beta` a copy of
 * production's config without its secrets (beta-config.ts), so the beta never starts on
 * production's port or with an OpenCode of its own.
 */
function initialConfig(): PersistedConfig {
  if (cliIdentity().channel !== "beta") return structuredClone(DEFAULT_PERSISTED_CONFIG);
  let production: unknown = null;
  try {
    production = JSON.parse(readFileSync(getConfigPath(productionDaemonHome()), "utf8"));
  } catch {
    // No readable production config: the beta starts from its own defaults.
  }
  const copied = PersistedConfigSchema(betaInitialConfig(production));
  return copied instanceof type.errors
    ? PersistedConfigSchema.assert(betaInitialConfig(null))
    : copied;
}

export interface LoggerLike {
  child(bindings: Record<string, unknown>): LoggerLike;
  info(...args: unknown[]): void;
  warn?(...args: unknown[]): void;
}

function getConfigPath(hoorseHome: string): string {
  return path.join(hoorseHome, CONFIG_FILENAME);
}

function getLogger(logger: LoggerLike | undefined): LoggerLike | undefined {
  return logger?.child({ module: "config" });
}

export function loadPersistedConfig(hoorseHome: string, logger?: LoggerLike): PersistedConfig {
  const log = getLogger(logger);
  const configPath = getConfigPath(hoorseHome);

  if (!existsSync(configPath)) {
    try {
      writePrivateFileAtomicSync(configPath, JSON.stringify(initialConfig(), null, 2) + "\n");
      log?.info(`Initialized config file at ${configPath}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`[Config] Failed to initialize ${configPath}: ${message}`, { cause: err });
    }
  }

  let raw: string;
  try {
    ensurePrivateFile(configPath);
    raw = readFileSync(configPath, "utf-8");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`[Config] Failed to read ${configPath}: ${message}`, {
      cause: err,
    });
  }

  const config = parseConfigFile(configPath, raw);
  log?.info(`Loaded from ${configPath}`);
  return config;
}

/** Runtime IO; startup and offline CLI consumers retain synchronous entry points. */
export async function loadPersistedConfigAsync(
  hoorseHome: string,
  logger?: LoggerLike,
): Promise<PersistedConfig> {
  const log = getLogger(logger);
  const configPath = getConfigPath(hoorseHome);
  let raw: string;
  await ensurePrivateFileAsync(configPath);
  try {
    raw = await Bun.file(configPath).text();
  } catch (error) {
    if (!isNotFound(error)) {
      throw new Error(
        `[Config] Failed to read ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    try {
      raw = JSON.stringify(initialConfig(), null, 2) + "\n";
      await writePrivateFileAtomic(configPath, raw);
      log?.info(`Initialized config file at ${configPath}`);
    } catch (initializationError) {
      throw new Error(
        `[Config] Failed to initialize ${configPath}: ${initializationError instanceof Error ? initializationError.message : String(initializationError)}`,
        { cause: initializationError },
      );
    }
  }
  const config = parseConfigFile(configPath, raw);
  log?.info(`Loaded from ${configPath}`);
  return config;
}

/** Observe the file without initializing a home, identity or defaults. */
export function readPersistedConfig(
  hoorseHome: string,
  options: { defaultsIfMissing?: boolean } = {},
): PersistedConfig {
  const configPath = getConfigPath(hoorseHome);
  let raw: string;
  try {
    raw = readFileSync(configPath, "utf8");
  } catch (error) {
    if (isNotFound(error)) return options.defaultsIfMissing ? initialConfig() : {};
    throw error;
  }
  return parseConfigFile(configPath, raw);
}

function parseConfigFile(configPath: string, raw: string): PersistedConfig {
  let parsed: unknown;
  try {
    parsed = parseConfigText(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`[Config] Invalid JSON in ${configPath}: ${message}`, {
      cause: err,
    });
  }

  const result = PersistedConfigSchema(parsed);
  if (result instanceof type.errors) {
    throw new Error(`[Config] Invalid config in ${configPath}:\n${formatConfigIssues(result)}`);
  }
  return result;
}

/** Windows Notepad may save a UTF-8 BOM, which JSON.parse rejects. */
function parseConfigText(raw: string): unknown {
  return JSON.parse(raw.replace(/^\uFEFF/, ""));
}

function configPathParts(field: string): string[] {
  const parts = field.split(".");
  let definition: unknown = configDefinition;
  for (const part of parts) {
    if (!part || ["__proto__", "prototype", "constructor"].includes(part)) {
      throw new Error(`Invalid configuration path: ${field}`);
    }
    const fields: unknown = Array.isArray(definition) ? definition[0] : undefined;
    const key = `${part}?`;
    if (typeof fields !== "object" || fields === null || !(key in fields)) {
      throw new Error(
        `Unknown configuration path: ${field}. Replace its containing object with JSON for dynamic keys.`,
      );
    }
    definition = (fields as Record<string, unknown>)[key];
  }
  return parts;
}

/** The value at a dotted path, or undefined where a step is missing. */
export function valueAt(config: unknown, dottedPath: string): unknown {
  return dottedPath
    .split(".")
    .reduce<unknown>(
      (value, key) =>
        value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined,
      config,
    );
}

export function getPersistedConfigValue(config: PersistedConfig, field: string): unknown {
  configPathParts(field); // Rejects an unknown path; valueAt does not check.
  return valueAt(config, field);
}

export function editPersistedConfig(
  hoorseHome: string,
  field: string,
  edit: { value: unknown } | { unset: true },
): PersistedConfig {
  const parts = configPathParts(field);
  if (field === "daemon.auth" || field.startsWith("daemon.auth.")) {
    throw new Error("Use daemon set-password to change the daemon password.");
  }
  const config = readPersistedConfig(hoorseHome, { defaultsIfMissing: true });
  let object = config as Record<string, unknown>;
  for (const part of parts.slice(0, -1)) {
    object[part] ??= {};
    object = object[part] as Record<string, unknown>;
  }
  const key = parts.at(-1)!;
  if (field === "daemon") {
    const previousAuth = config.daemon?.auth;
    const nextAuth =
      "value" in edit && edit.value && typeof edit.value === "object"
        ? (edit.value as Record<string, unknown>).auth
        : undefined;
    if (!Bun.deepEquals(previousAuth, nextAuth))
      throw new Error("Use daemon set-password to change the daemon password.");
  }
  if ("unset" in edit) delete object[key];
  else object[key] = edit.value;
  savePersistedConfig(hoorseHome, config);
  return config;
}

export function savePersistedConfig(
  hoorseHome: string,
  config: PersistedConfig,
  logger?: LoggerLike,
): void {
  const log = getLogger(logger);
  const configPath = getConfigPath(hoorseHome);

  const data = serializePersistedConfig(config);

  try {
    writePrivateFileAtomicSync(configPath, data);
    log?.info(`Saved to ${configPath}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`[Config] Failed to write ${configPath}: ${message}`, {
      cause: err,
    });
  }
}

function serializePersistedConfig(config: PersistedConfig): string {
  const result = PersistedConfigSchema(config);
  if (result instanceof type.errors) {
    throw new Error(`[Config] Invalid config to save:\n${formatConfigIssues(result)}`);
  }
  return JSON.stringify(result, null, 2) + "\n";
}

function formatConfigIssues(errors: ArkErrors): string {
  return errors.issues
    .map(({ path: issuePath, message }) => `  - ${issuePath.join(".")}: ${message}`)
    .join("\n");
}
