// Resolves which mcp-supervise command an MCP server should run: the compiled binary when one is
// shipped beside the Hoorse binary (or in the checkout's artifacts), else the bun + source command
// from the user's config. OpenCode embeds Bun 1.4.4, so this module only uses Node APIs.
import { basename, dirname, resolve } from "node:path";
import {
  installedBinaryCandidates,
  isExecutableFile,
  type InstalledBinaryOptions,
} from "../shared/installed-binary";

export interface SupervisorConfig {
  type?: unknown;
  command?: unknown;
}

export type SupervisorUsed = "binary" | "source" | "none";

export interface SupervisorChoice {
  /** Whether the command array was rewritten. */
  changed: boolean;
  command: string[];
  used: SupervisorUsed;
  binary?: string;
  source?: string;
}

export type SupervisorOptions = InstalledBinaryOptions;

function isBunBinary(file: string): boolean {
  return basename(file) === "bun" || basename(file) === "bunx";
}

export function supervisorBinaryCandidates(
  scriptPath: string,
  options: SupervisorOptions = {},
): string[] {
  return installedBinaryCandidates(
    {
      name: "mcp-supervise",
      override: "HOORSE_MCP_SUPERVISE_BINARY",
      checkout: scriptPath.includes("packages/oc-plugin/src/mcp-supervise/")
        ? resolve(dirname(scriptPath), "../../../..")
        : undefined,
    },
    options,
  );
}

/**
 * Rewrites a local MCP server's `[bun, ..., mcp-supervise.ts, ...childArgs]` command to
 * `[mcp-supervise-binary, ...childArgs]` when the compiled binary exists. Other commands are
 * returned unchanged with `used: "none"`.
 */
export function rewriteSupervisorCommand(
  config: SupervisorConfig,
  options: SupervisorOptions = {},
): SupervisorChoice {
  const original = Array.isArray(config.command)
    ? config.command.filter((part): part is string => typeof part === "string")
    : [];
  if (
    config.type !== "local" ||
    original.length !== (Array.isArray(config.command) ? config.command.length : 0)
  ) {
    return { changed: false, command: original, used: "none" };
  }
  const scriptIndex = original.findIndex((part) => basename(part) === "mcp-supervise.ts");
  if (scriptIndex <= 0 || !isBunBinary(original[0]!)) {
    return { changed: false, command: original, used: "none" };
  }
  const scriptPath = original[scriptIndex]!;
  const binary = supervisorBinaryCandidates(scriptPath, options).find(isExecutableFile);
  if (!binary) {
    return { changed: false, command: original, used: "source", source: scriptPath };
  }
  return {
    changed: true,
    command: [binary, ...original.slice(scriptIndex + 1)],
    used: "binary",
    binary,
    source: scriptPath,
  };
}
