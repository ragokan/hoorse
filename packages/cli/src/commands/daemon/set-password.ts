import path from "node:path";
import type { Command } from "commander";
import { hashDaemonPassword } from "@hoorse/server/auth";
import {
  readPersistedConfig,
  savePersistedConfig,
  type PersistedConfig,
} from "@hoorse/server/configuration";
import { resolveHoorseHome } from "@hoorse/server/daemon-control";
import { cliIdentity, type CliIdentity } from "@hoorse/server/daemon-control";
import { environmentHome } from "../../utils/daemon-target.js";
import type { CommandError, CommandOptions } from "../../output.js";

const CONFIG_FILENAME = "config.json";

interface SetPasswordResult {
  action: "password_set";
  configPath: string;
  restartCommand: string;
  message: string;
}

export interface SetPasswordOptions {
  home?: string;
  /** The identity the CLI runs as; the executable's unless the program names another. */
  identity?: CliIdentity;
}

function createCommandError(code: string, message: string, details?: string): CommandError {
  return { code, message, ...(details ? { details } : {}) };
}

function normalizeDaemonPassword(value: string): string {
  const password = value.trim();
  if (!password) {
    throw createCommandError("PASSWORD_REQUIRED", "Password cannot be empty");
  }
  return password;
}

export async function setDaemonPasswordInConfig(
  newPassword: string,
  options: SetPasswordOptions = {},
): Promise<SetPasswordResult> {
  const password = normalizeDaemonPassword(newPassword);
  const identity = options.identity ?? cliIdentity();
  const hoorseHome = resolveHoorseHome({
    HOORSE_HOME: options.home ?? environmentHome(process.env, identity),
  });
  const configPath = path.join(hoorseHome, CONFIG_FILENAME);
  // A home with no config.json starts from what the daemon would write there.
  const persisted = readPersistedConfig(hoorseHome, { defaultsIfMissing: true });
  const nextConfig: PersistedConfig = {
    ...persisted,
    daemon: {
      ...persisted.daemon,
      auth: { ...persisted.daemon?.auth, password: hashDaemonPassword(password) },
    },
  };
  savePersistedConfig(hoorseHome, nextConfig);

  return {
    action: "password_set",
    configPath,
    restartCommand: `${identity.name} daemon restart --home ${JSON.stringify(hoorseHome)}`,
    message: `Password written to ${configPath}\nRestart the daemon for the change to take effect.\nRun: ${identity.name} daemon restart --home ${JSON.stringify(hoorseHome)}`,
  };
}

/**
 * Reads the password from standard input, so a script or an agent can set it without putting it in
 * an argument. Surrounding whitespace is dropped, as the app and the CLI drop it from what they send.
 */
export async function runSetPasswordCommand(
  options: CommandOptions,
  _command: Command,
): Promise<SetPasswordResult> {
  const { identity, daemonTarget } = options;
  if (process.stdin.isTTY)
    throw createCommandError(
      "PASSWORD_STDIN_REQUIRED",
      `Pipe the new password to set-password: printf '%s\\n' "$PASSWORD" | ${identity.name} daemon set-password --home ${JSON.stringify(daemonTarget.home)}`,
      "It is not typed at a prompt. Or set HOORSE_PASSWORD in the daemon's environment instead.",
    );
  return setDaemonPasswordInConfig(await Bun.stdin.text(), {
    home: daemonTarget.home,
    identity,
  });
}
