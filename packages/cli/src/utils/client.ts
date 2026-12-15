import { createHostClient } from "@hoorse/client/node";

import {
  waitForDaemonReady,
  type CliIdentity,
  type DaemonInstance,
  readLocalCredentialForTarget,
} from "@hoorse/server/daemon-control";

import { describeDaemonTarget, type DaemonTarget } from "./daemon-target.js";

import { DaemonClient } from "@hoorse/client/internal/daemon-client";

import { getOrCreateCliClientId } from "./client-id.js";

import { resolveCliVersion } from "../version.js";

export interface ConnectOptions {
  target: DaemonTarget;
  /** The identity the CLI runs as (`commandIdentity`): its home and its advice. */
  identity: CliIdentity;
  timeout?: number;
  instance?: DaemonInstance;
}

const DEFAULT_TIMEOUT = 15000;

export function buildDaemonConnectionCommandError(options: ConnectOptions & { error: unknown }) {
  const error = options.error;
  let message = error instanceof Error ? error.message : String(error);
  if (error && typeof error === "object" && "message" in error) message = String(error.message);
  let code = "DAEMON_UNREACHABLE";
  if (typeof error === "object" && error !== null && "code" in error) code = String(error.code);
  else if (message === "Password required") code = "AUTH_REQUIRED";
  else if (message === "Incorrect password") code = "AUTH_FAILED";
  return {
    code,
    message: message.startsWith("Cannot connect to daemon at ")
      ? message
      : `Cannot connect to daemon at ${describeDaemonTarget(options.target)}: ${message}`,
    details: describeConnectionRemedy(code, options.target, options.identity),
  };
}

function describeConnectionRemedy(
  code: string,
  target: DaemonTarget,
  identity: CliIdentity,
): string {
  if (code === "AUTH_REQUIRED")
    return "The daemon requires a password. Set HOORSE_PASSWORD and retry.";
  if (code === "AUTH_FAILED")
    return "The daemon rejected the password. Check HOORSE_PASSWORD and retry.";
  return `Start with: ${identity.name} daemon start --home ${JSON.stringify(target.home)}`;
}

/** The password comes from HOORSE_PASSWORD. */
export function resolveDaemonPassword(): string | undefined {
  const fromEnv = process.env.HOORSE_PASSWORD?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : undefined;
}

export function resolveDaemonCredential(
  host: string,
  home: string,
): { kind: "password"; password: string } | { kind: "localCredential"; token: string } | null {
  const password = resolveDaemonPassword();
  if (password) return { kind: "password", password };
  const token = readLocalCredentialForTarget(home, host);
  return token ? { kind: "localCredential", token } : null;
}

async function connectSelectedDaemon(options: ConnectOptions): Promise<DaemonClient> {
  const timeout = options.timeout ?? DEFAULT_TIMEOUT;
  const home = options.target.home;
  const { listen: host } = await waitForDaemonReady(home, {
    timeoutMs: timeout,
    instance: options.instance,
  });
  const credential = resolveDaemonCredential(host, home);
  const client = createHostClient(host, {
    clientId: await getOrCreateCliClientId(home),
    clientType: "cli",
    appVersion: resolveCliVersion(),
    ...(credential?.kind === "password" ? { password: credential.password } : {}),
    ...(credential?.kind === "localCredential"
      ? { localCredential: () => readLocalCredentialForTarget(home, host) ?? undefined }
      : {}),
    connectTimeoutMs: timeout,
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
    return client;
  } catch (error) {
    await client.close();
    throw error;
  }
}

export async function connectToDaemon(options: ConnectOptions): Promise<DaemonClient> {
  try {
    return await connectSelectedDaemon(options);
  } catch (error) {
    throw buildDaemonConnectionCommandError({ ...options, error });
  }
}
