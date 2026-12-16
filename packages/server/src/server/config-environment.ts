const DAEMON_ENVIRONMENT = {
  HOORSE_CORS_ORIGINS: "setting",
  HOORSE_ENCRYPTED_HOSTNAMES: "setting",
  HOORSE_EXPO_ACCESS_TOKEN: "secret",
  HOORSE_HOSTNAMES: "setting",
  HOORSE_LISTEN: "setting",
  HOORSE_LOG: "setting",
  HOORSE_LOG_CONSOLE_LEVEL: "setting",
  HOORSE_LOG_LEVEL: "setting",
  HOORSE_LOG_ROTATE_COUNT: "setting",
  HOORSE_LOG_ROTATE_SIZE: "setting",
  HOORSE_PASSWORD: "secret",
  PORT: "setting",
  HOORSE_NODE_ENV: "context",
} as const;

type DaemonEnvironmentKey = keyof typeof DAEMON_ENVIRONMENT;
export type DaemonConfigEnvironment = Partial<Record<DaemonEnvironmentKey, string>>;
const daemonEnvironmentKeys = Object.keys(DAEMON_ENVIRONMENT) as DaemonEnvironmentKey[];

/** Removes the daemon's secrets once config has read them. Reload reads `configReload.env`. */
export function removeDaemonSecretsFromEnvironment(env: NodeJS.ProcessEnv): void {
  for (const key of daemonEnvironmentKeys)
    if (DAEMON_ENVIRONMENT[key] === "secret") delete env[key];
}

export function configurationEnvironment(env: NodeJS.ProcessEnv): DaemonConfigEnvironment {
  return Object.fromEntries(daemonEnvironmentKeys.map((key) => [key, env[key]]));
}

export function daemonLaunchEnvironment(input: {
  env: NodeJS.ProcessEnv;
  home: string;
  mode: "managed" | "deployment";
}): NodeJS.ProcessEnv {
  const env = { ...input.env };
  if (input.mode === "managed") {
    for (const key of daemonEnvironmentKeys)
      if (DAEMON_ENVIRONMENT[key] !== "context") delete env[key];
  }
  env.HOORSE_HOME = input.home;
  // A daemon started by the CLI or an app is a Bun 1.5 AOT process: keep first connects from
  // waiting 250 ms on a black-holed IPv6 path (Bun Happy Eyeballs); an explicit value wins.
  env.BUN_CONFIG_CONNECT_ATTEMPT_DELAY_MS ??= "0";
  return env;
}
