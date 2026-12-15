import { styleText } from "node:util";
import type { CommandError, OutputOptions, SingleResult } from "./types.js";

export const defaultOutputOptions: OutputOptions = {
  format: "table",
  noColor: false,
};

export function render<T>(result: SingleResult<T>, options: Partial<OutputOptions> = {}): string {
  const opts: OutputOptions = { ...defaultOutputOptions, ...options };

  switch (opts.format) {
    case "json":
      return JSON.stringify(result.data, null, 2);
    case "table":
    default:
      return result.schema.renderHuman(result, opts);
  }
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
    typeof (error as CommandError).code === "string" &&
    typeof (error as CommandError).message === "string"
  );
}

export function renderError(error: CommandError, options: Partial<OutputOptions> = {}): string {
  const opts: OutputOptions = { ...defaultOutputOptions, ...options };

  if (opts.format === "json") {
    return JSON.stringify({ error }, null, 2);
  }

  // The error goes to stderr, so decide on colour from stderr, not stdout.
  const prefix = opts.noColor ? "Error: " : styleText("red", "Error: ", { stream: process.stderr });
  const message = error.message;

  if (error.details && typeof error.details === "string") {
    return `${prefix}${message}\n${error.details}`;
  }

  return `${prefix}${message}`;
}
