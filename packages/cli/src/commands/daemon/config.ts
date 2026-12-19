import { addLocalDaemonOptions } from "../../utils/command-options.js";
import { Command } from "commander";
import { readDaemonInstance } from "@hoorse/server/daemon-control";
import {
  readPersistedConfig,
  getPersistedConfigValue,
  editPersistedConfig,
} from "@hoorse/server/configuration";
import { connectToDaemon } from "../../utils/client.js";
import { jsonSingleResult, withOutput, type CommandOptions } from "../../output/index.js";

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      /password|(?:api|private|access)[_-]?key|token|secret|authorization/i.test(key)
        ? "[redacted]"
        : redact(item),
    ]),
  );
}

async function applySaved(home: string, options: CommandOptions) {
  const cli = options.identity.name;
  const nextCommand = `${cli} daemon start --home ${JSON.stringify(home)}`;
  const instance = await readDaemonInstance(home);
  if (!instance?.listen)
    return jsonSingleResult({
      action: "saved",
      applied: false,
      message: "Saved; not applied to a running daemon",
      nextCommand,
    });
  let client;
  try {
    client = await connectToDaemon({
      target: options.daemonTarget,
      identity: options.identity,
      timeout: 1_500,
    });
  } catch {
    return jsonSingleResult({
      action: "saved",
      applied: false,
      message: "Saved; not applied to a running daemon",
      nextCommand: `${cli} daemon restart --home ${JSON.stringify(home)}`,
    });
  }
  try {
    const reload = await client.reloadDaemonConfig();
    return jsonSingleResult({ action: "saved", ...reload });
  } catch (error) {
    const userMessage =
      error instanceof Error && "userMessage" in error ? error.userMessage : undefined;
    throw {
      code: "CONFIG_SAVED_RELOAD_FAILED",
      message: `Saved; reload failed: ${typeof userMessage === "string" ? userMessage : String(error)}`,
    };
  } finally {
    await client.close();
  }
}

export function daemonConfigCommand(): Command {
  const config = new Command("config").description(
    "Read or edit persistent local configuration (local operation)",
  );
  addLocalDaemonOptions(config.command("get [path]")).action(
    withOutput(async (field: string | undefined, options: CommandOptions, _command: Command) => {
      const persisted = readPersistedConfig(options.daemonTarget.home);
      const value = field ? getPersistedConfigValue(persisted, field) : persisted;
      return jsonSingleResult({
        source: "configured",
        path: field ?? null,
        set: value !== undefined,
        value:
          field && /password|(?:api|private|access)[_-]?key|token|secret|authorization/i.test(field)
            ? "[redacted]"
            : redact(value),
      });
    }),
  );
  addLocalDaemonOptions(config.command("set <path> <value>"))
    .option("--string", "Interpret value literally as a string")
    .action(
      withOutput(async (field: string, raw: string, options: CommandOptions, _command: Command) => {
        let value: unknown = raw;
        if (!options.string) {
          try {
            value = JSON.parse(raw);
          } catch {
            /* Unquoted input is a string. */
          }
        }
        editPersistedConfig(options.daemonTarget.home, field, { value });
        return applySaved(options.daemonTarget.home, options);
      }),
    );
  addLocalDaemonOptions(config.command("unset <path>")).action(
    withOutput(async (field: string, options: CommandOptions, _command: Command) => {
      editPersistedConfig(options.daemonTarget.home, field, { unset: true });
      return applySaved(options.daemonTarget.home, options);
    }),
  );
  return config;
}
