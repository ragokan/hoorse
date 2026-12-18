// Hoorse used to start a local MCP server behind a supervisor: `bun … mcp-supervise.ts <server…>`, or the
// compiled `mcp-supervise <server…>`. OpenCode 2.6 brings back a local server that exited, so the supervisor is
// gone, and a config that still names it starts the server directly.
import { basename } from "node:path";

/** The server's own command when `config` is a local server behind the old supervisor, else undefined. */
export function unwrapSupervisor(config: { type?: unknown; command?: unknown }) {
  const { command } = config;
  if (config.type !== "local" || !Array.isArray(command)) return undefined;
  if (!command.every((part): part is string => typeof part === "string")) return undefined;
  const launcher = basename(command[0] ?? "");
  let rest: string[] | undefined;
  if (/^mcp-supervise(-\w+-\w+)?$/.test(launcher)) rest = command.slice(1);
  else if (launcher === "bun" || launcher === "bunx") {
    const script = command.findIndex((part) => basename(part) === "mcp-supervise.ts");
    if (script > 0) rest = command.slice(script + 1);
  }
  return rest?.length ? rest : undefined;
}
