import type { Command } from "commander";
import type { CliIdentity } from "@hoorse/server/daemon-control";
import { withGlobalOptions } from "./utils/command-options.js";
import type { DaemonTarget } from "./utils/daemon-target.js";

export interface CommandOptions {
  daemonTarget: DaemonTarget;
  /** The identity the program runs as (`createCli`). */
  identity: CliIdentity;
  [key: string]: unknown;
}

export interface CommandError {
  code: string;
  message: string;
  details?: unknown;
}

export function toCommandError(error: unknown): CommandError {
  if (isCommandError(error)) {
    // Annotated, so ArkType's precompiler can tell no Type is read.
    const failure: CommandError = error;
    // Error.message and class getters are not enumerable; materialize the output contract.
    return { ...failure, code: failure.code, message: failure.message, details: failure.details };
  }

  if (error instanceof Error) {
    const failure: { message: string; stack?: string } = error;
    return {
      code: "UNKNOWN_ERROR",
      message: failure.message,
      details: failure.stack,
    };
  }

  return {
    code: "UNKNOWN_ERROR",
    message: String(error),
  };
}

function isCommandError(error: unknown): error is CommandError {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    "message" in error &&
    typeof error.code === "string" &&
    typeof error.message === "string"
  );
}

/** A failure as the CLI reports it: `{ "error": … }` on stderr. */
export function printError(error: unknown): void {
  process.stderr.write(JSON.stringify({ error: toCommandError(error) }, null, 2) + "\n");
}

/** Prints what a command returns as indented JSON. One that returns nothing prints nothing. */
export function withOutput<Args extends unknown[]>(
  handler: (...args: [...Args, CommandOptions, Command]) => Promise<object | void>,
): (...args: [...Args, CommandOptions, Command]) => Promise<void> {
  return withGlobalOptions(async (...args: [...Args, CommandOptions, Command]) => {
    try {
      const result = await handler(...args);
      if (result) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    } catch (error) {
      printError(error);
      process.exit(1);
    }
  });
}
