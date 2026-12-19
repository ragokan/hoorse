import type { Command } from "commander";
import type { CommandError, OutputOptions, SingleResult } from "./types.js";
import { render, renderError, toCommandError, defaultOutputOptions } from "./render.js";
import { withGlobalOptions } from "../utils/command-options.js";

export interface CommandOptions extends Partial<OutputOptions> {
  daemonTarget: import("../utils/daemon-target.js").DaemonTarget;
  /** The identity the program runs as (`commandIdentity`). */
  identity: import("@hoorse/server/daemon-control").CliIdentity;
  home?: string;
  host?: string;
  json?: boolean;
  [key: string]: unknown;
}

function normalizeFormat(raw: unknown): OutputOptions["format"] {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";

  // Common user expectation: "cli" means "table/human"
  if (value === "cli") return "table";

  if (value === "table" || value === "json") return value;

  const error: CommandError = {
    code: "INVALID_FORMAT",
    message: `Unsupported output format: ${String(raw)}`,
    details: "Supported formats: table, json",
  };
  throw error;
}

/** What `withGlobalOptions` puts in front of the Command. */
function isCommandOptions(value: unknown): value is CommandOptions {
  return (
    typeof value === "object" && value !== null && "daemonTarget" in value && "identity" in value
  );
}

function extractOutputOptions(options: CommandOptions): OutputOptions {
  return {
    format: options.json ? "json" : normalizeFormat(options.format ?? defaultOutputOptions.format),
    noColor: options.color === false, // Commander uses --no-color -> color: false
  };
}

/** A result printed as indented JSON in every format. */
export function jsonSingleResult(data: object) {
  return {
    type: "single" as const,
    data,
    schema: { columns: [], renderHuman: () => JSON.stringify(data, null, 2) },
  };
}

export function withOutput<T, Args extends unknown[]>(
  handler: (...args: [...Args, CommandOptions, Command]) => Promise<SingleResult<T>>,
): (...args: [...Args, CommandOptions, Command]) => Promise<void> {
  return withGlobalOptions(async (...args) => {
    const options = args[args.length - 2];
    if (!isCommandOptions(options))
      throw new TypeError("An action receives its options before its Command");
    const outputOptions = extractOutputOptions(options);

    try {
      const result = await handler(...args);
      const output = render(result, outputOptions);

      if (output) {
        process.stdout.write(output + "\n");
      }
    } catch (error) {
      const commandError = toCommandError(error);
      const errorOutput = renderError(commandError, outputOptions);
      process.stderr.write(errorOutput + "\n");
      process.exit(1);
    }
  });
}
