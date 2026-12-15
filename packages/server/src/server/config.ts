import type { HostnamesConfig } from "./hostnames.js";
import { BETA_DAEMON_PORT, DEFAULT_DAEMON_PORT } from "@hoorse/protocol/daemon-endpoints";
import { configurationEnvironment, type DaemonConfigEnvironment } from "./config-environment.js";
import { type } from "arktype";
import type { HoorseDaemonConfig } from "./bootstrap.js";
import { loadPersistedConfig, LogLevelSchema, type PersistedConfig } from "./persisted-config.js";
import { hashDaemonPassword } from "./auth.js";
import { mergeEncryptedHostnames, mergeHostnames, parseHostnamesEnv } from "./hostnames.js";
import { cliIdentity } from "./cli-identity.js";

function normalizeLogEnv(value: string | undefined): string | undefined {
  return value?.trim().toLowerCase();
}

function parseLogLevelEnv(value: string | undefined): typeof LogLevelSchema.infer | undefined {
  const parsed = LogLevelSchema(normalizeLogEnv(value));
  return parsed instanceof type.errors ? undefined : parsed;
}

function nonEmptyEnv(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function resolveEnvironmentOverrides(env: DaemonConfigEnvironment) {
  return {
    "daemon.listen":
      cliIdentity().channel === "beta" ? `127.0.0.1:${BETA_DAEMON_PORT}` : env.HOORSE_LISTEN,
    "daemon.auth.password": nonEmptyEnv(env.HOORSE_PASSWORD),
    "daemon.push.expoAccessToken": nonEmptyEnv(env.HOORSE_EXPO_ACCESS_TOKEN),
    "log.level": parseLogLevelEnv(env.HOORSE_LOG_LEVEL ?? env.HOORSE_LOG),
    "log.console.level": parseLogLevelEnv(env.HOORSE_LOG_CONSOLE_LEVEL),
  };
}

type EnvironmentOverrides = ReturnType<typeof resolveEnvironmentOverrides>;

function overrideControlledPaths(overrides: EnvironmentOverrides): string[] {
  return Object.entries(overrides)
    .filter(([, value]) => value !== undefined)
    .map(([path]) => path)
    .sort();
}

function resolveLogConfig(
  overrides: EnvironmentOverrides,
  persisted: PersistedConfig["log"],
): PersistedConfig["log"] {
  const level = overrides["log.level"];
  const consoleLevel = overrides["log.console.level"];
  if (level === undefined && consoleLevel === undefined) return persisted;
  return {
    ...persisted,
    ...(level !== undefined ? { level } : {}),
    ...(consoleLevel !== undefined
      ? { console: { ...persisted?.console, level: consoleLevel } }
      : {}),
  };
}

function resolveCorsAllowedOrigins(
  env: DaemonConfigEnvironment,
  persisted: PersistedConfig,
): string[] {
  const envCorsOrigins = env.HOORSE_CORS_ORIGINS
    ? env.HOORSE_CORS_ORIGINS.split(",").map((s) => s.trim())
    : [];
  return Array.from(
    new Set(
      [...(persisted.daemon?.cors?.allowedOrigins ?? []), ...envCorsOrigins].filter(
        (s) => s.length > 0,
      ),
    ),
  );
}

interface ResolveConfigFromPersistedOptions {
  env?: NodeJS.ProcessEnv;
}

export interface ResolvedDaemonSettings {
  corsAllowedOrigins: string[];
  hostnames?: HostnamesConfig;
}

function resolveMutableSettings(persisted: PersistedConfig, env: DaemonConfigEnvironment) {
  const fields = {
    "daemon.cors.allowedOrigins": resolveCorsAllowedOrigins(env, persisted),
    "daemon.hostnames": mergeHostnames([
      persisted.daemon?.hostnames,
      parseHostnamesEnv(env.HOORSE_HOSTNAMES),
    ]),
  };
  return {
    corsAllowedOrigins: fields["daemon.cors.allowedOrigins"],
    hostnames: fields["daemon.hostnames"],
    // Machine reads `machines` from config.json itself whenever a client lists machines.
    reloadablePaths: [...Object.keys(fields), "machines"],
  };
}

/**
 * The listen address without daemon.listen: loopback, or with a password also the LAN and Tailscale
 * (a network listener needs one, daemonStartProblem), so phones reach a home once its password is set.
 */
function defaultListen(port: string | undefined, password: string | undefined): string {
  return `${password ? "auto" : "127.0.0.1"}:${port ?? DEFAULT_DAEMON_PORT}`;
}

export function resolveConfigFromPersisted(
  hoorseHome: string,
  persisted: PersistedConfig,
  options?: ResolveConfigFromPersistedOptions,
): HoorseDaemonConfig {
  const env = configurationEnvironment(options?.env ?? process.env);
  const beta = cliIdentity().channel === "beta";
  const overrides = resolveEnvironmentOverrides(env);
  const { reloadablePaths: _, ...settings } = resolveMutableSettings(persisted, env);
  const envPassword = overrides["daemon.auth.password"];
  const password = envPassword ? hashDaemonPassword(envPassword) : persisted.daemon?.auth?.password;
  return {
    ...settings,
    listen:
      overrides["daemon.listen"] ?? persisted.daemon?.listen ?? defaultListen(env.PORT, password),
    encryptedHostnames: mergeEncryptedHostnames(
      persisted.daemon?.encryptedHostnames,
      env.HOORSE_ENCRYPTED_HOSTNAMES,
    ),
    hoorseHome,
    auth: password ? { password } : undefined,
    allowNetworkWithoutPassword: persisted.daemon?.allowNetworkWithoutPassword === true,
    expoPushAccessToken:
      overrides["daemon.push.expoAccessToken"] ?? persisted.daemon?.push?.expoAccessToken,
    log: resolveLogConfig(overrides, persisted.log),
    opencode:
      beta && persisted.opencode?.service?.mode !== "external"
        ? { service: { mode: "external", passwordSource: "native" } }
        : persisted.opencode,
    configReload: {
      env: { ...env },
      overrideControlledPaths: overrideControlledPaths(overrides),
      startupPersisted: persisted,
    },
  };
}

export function resolveReloadableConfig(
  persisted: PersistedConfig,
  options?: ResolveConfigFromPersistedOptions,
): ResolvedDaemonSettings & { overrideControlledPaths: string[]; reloadablePaths: string[] } {
  const env = configurationEnvironment(options?.env ?? process.env);
  return {
    ...resolveMutableSettings(persisted, env),
    overrideControlledPaths: overrideControlledPaths(resolveEnvironmentOverrides(env)),
  };
}

export function loadConfig(
  hoorseHome: string,
  options?: ResolveConfigFromPersistedOptions,
): HoorseDaemonConfig {
  return resolveConfigFromPersisted(hoorseHome, loadPersistedConfig(hoorseHome), options);
}

export {
  loadPersistedConfig,
  readPersistedConfig,
  savePersistedConfig,
  getPersistedConfigValue,
  editPersistedConfig,
  type PersistedConfig,
} from "./persisted-config.js";
