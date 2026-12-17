// Resolves which mcp-supervise command an MCP server should run: the compiled binary when one is
// shipped beside the Hoorse binary (or in the checkout's artifacts), else the bun + source command
// from the user's config. OpenCode embeds Bun 1.4.4, so this module only uses Node APIs.
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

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

export interface SupervisorOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: string;
  arch?: string;
}

function isExecutableFile(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function isBunBinary(file: string): boolean {
  return basename(file) === "bun" || basename(file) === "bunx";
}

function binaryNames(platform: string, arch: string): string[] {
  return ["mcp-supervise", `mcp-supervise-${platform}-${arch}`];
}

export function supervisorBinaryCandidates(
  scriptPath: string,
  options: SupervisorOptions = {},
): string[] {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const override = env.HOORSE_MCP_SUPERVISE_BINARY;
  // An explicit override is authoritative: if it is missing, the caller falls back to source
  // rather than picking an unexpected installed binary (and tests can force either path).
  if (typeof override === "string" && override.length > 0) return [override];
  const names = binaryNames(platform, arch);
  const candidates: string[] = [];
  // Installed next to `~/.local/bin/hoorse`.
  for (const name of names) candidates.push(join(home, ".local", "bin", name));
  // Bundled next to the Hoorse Beta or Hoorse app executable.
  for (const app of ["Hoorse Beta.app", "Hoorse.app"]) {
    for (const root of ["/Applications", join(home, "Applications")]) {
      for (const name of names) {
        candidates.push(join(root, app, "Contents", "MacOS", name));
      }
    }
  }
  // Built in the checkout's artifacts directory beside hoorse-<target>.
  if (scriptPath.includes("packages/oc-plugin/src/mcp-supervise/")) {
    const checkout = resolve(dirname(scriptPath), "../../../..");
    for (const name of names) candidates.push(join(checkout, "artifacts", name));
  }
  return candidates;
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
