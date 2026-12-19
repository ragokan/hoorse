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
import type {
  CommandError,
  CommandOptions,
  OutputSchema,
  SingleResult,
} from "../../output/index.js";

const CONFIG_FILENAME = "config.json";

interface SetPasswordResult {
  action: "password_set";
  configPath: string;
  restartCommand: string;
  message: string;
}

/** Resolves `null` when the user cancels. */
export type PromptPassword = (message: string) => Promise<string | null>;

export interface SetPasswordOptions {
  home?: string;
  promptPassword?: PromptPassword;
  /** The identity the CLI runs as; the executable's unless the program names another. */
  identity?: CliIdentity;
}

const setPasswordResultSchema: OutputSchema<SetPasswordResult> = {
  renderHuman: (result) => {
    const data = result.data;
    const rows = [
      `Password written to ${data.configPath}`,
      "Restart the daemon for the change to take effect.",
      `Run: ${data.restartCommand}`,
    ];
    return rows.join("\n");
  },
};

function createCommandError(code: string, message: string, details?: string): CommandError {
  return { code, message, ...(details ? { details } : {}) };
}

function terminalPasswordPrompt(identity: CliIdentity): PromptPassword {
  if (!process.stdin.isTTY) {
    throw createCommandError(
      "PASSWORD_TTY_REQUIRED",
      `${identity.name} daemon set-password needs a terminal to read the password`,
      "Run it in an interactive terminal, or set HOORSE_PASSWORD in the daemon's environment instead.",
    );
  }
  return hiddenLineReader(process.stdin, process.stdout);
}

/** What the reader uses of a terminal input. Their `this` returns are widened so a test can stand in for it. */
interface HiddenInput {
  setRawMode(mode: boolean): unknown;
  setEncoding(encoding: BufferEncoding): unknown;
  resume(): unknown;
  pause(): unknown;
  on(event: "data", listener: (chunk: string) => void): unknown;
  off(event: "data", listener: (chunk: string) => void): unknown;
}

/**
 * Reads lines without echoing them. Ctrl+C, Ctrl+D or Escape cancels. Input after an Enter (a
 * pasted or fast-typed confirmation) carries over to the next prompt.
 */
export function hiddenLineReader(
  input: HiddenInput,
  output: Pick<NodeJS.WriteStream, "write">,
): PromptPassword {
  let pending = "";
  return (message) =>
    new Promise((resolve) => {
      let value = "";
      let done = false;
      const finish = (result: string | null) => {
        done = true;
        input.off("data", onData);
        input.setRawMode(false);
        input.pause();
        output.write("\n");
        resolve(result);
      };
      const onData = (chunk: string) => {
        const chars = Array.from(chunk);
        for (let i = 0; i < chars.length; i++) {
          const char = chars[i];
          if (char === "\r" || char === "\n") {
            pending = chars.slice(char === "\r" && chars[i + 1] === "\n" ? i + 2 : i + 1).join("");
            return finish(value);
          }
          if (char === "\u0003" || char === "\u0004" || char === "\u001b") {
            pending = "";
            return finish(null);
          }
          value =
            char === "\u007f" || char === "\b"
              ? Array.from(value).slice(0, -1).join("")
              : value + char;
        }
      };
      output.write(`${message}: `);
      input.setRawMode(true);
      input.setEncoding("utf8");
      input.on("data", onData);
      const carried = pending;
      pending = "";
      if (carried) onData(carried);
      if (!done) input.resume();
    });
}

function normalizeDaemonPassword(value: string): string {
  const password = value.trim();
  if (!password) {
    throw createCommandError("PASSWORD_REQUIRED", "Password cannot be empty");
  }
  return password;
}

async function promptForPassword(promptPassword: PromptPassword): Promise<string> {
  const first = await promptPassword("New daemon password");
  if (first === null) {
    throw createCommandError("PASSWORD_CANCELLED", "Password update cancelled");
  }
  const password = normalizeDaemonPassword(first);

  const second = await promptPassword("Confirm daemon password");
  if (second === null) {
    throw createCommandError("PASSWORD_CANCELLED", "Password update cancelled");
  }
  if (password !== second.trim()) {
    throw createCommandError("PASSWORD_MISMATCH", "Passwords do not match");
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

export async function runSetPasswordCommand(
  options: CommandOptions & Pick<SetPasswordOptions, "promptPassword">,
  _command: Command,
): Promise<SingleResult<SetPasswordResult>> {
  const promptPassword = options.promptPassword ?? terminalPasswordPrompt(options.identity);
  const newPassword = await promptForPassword(promptPassword);
  const result = await setDaemonPasswordInConfig(newPassword, {
    home: options.daemonTarget.home,
    identity: options.identity,
  });

  return {
    type: "single",
    data: result,
    schema: setPasswordResultSchema,
  };
}
