import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFileAtomicSync } from "cc-proxy/control";
import { closeTransport } from "./transport";

// OpenCode imports every plugin module before it starts any plugin, and its claude-agent provider
// reads OPENCODE_CLAUDE_PATH only when it launches Claude. Assigning the launcher at import puts
// the provider's startup model probe on cc-proxy too; setup runs after that probe has begun.
// A launch that starts before setup waits in the launcher for setup's ccProxyPath.
const key = Symbol.for("opencode-improved.cc-proxy.wrapper.v1");
const globals = globalThis as typeof globalThis & {
  [key]?: { path: string; options: string; launcher: string };
};
const launcher = join(import.meta.dir, "launcher.ts");

function create() {
  const directory = mkdtempSync(join(tmpdir(), "oc-cc-proxy-"));
  const path = join(directory, "claude");
  const options = join(directory, "cc-proxy-path");
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  const bun = Bun.which("bun");
  const command = bun ? `exec ${quote(bun)}` : `BUN_BE_BUN=1 exec ${quote(process.execPath)}`;
  writeFileSync(
    path,
    [
      "#!/usr/bin/env bash",
      `export OPENCODE_IMPROVED_CC_PROXY_OPTIONS=${quote(options)}`,
      `${command} ${quote(launcher)} "$@"`,
      "",
    ].join("\n"),
    { mode: 0o700 },
  );
  return { path, options, launcher };
}

// Hot reloads keep the process's wrapper; a removed temporary directory or a moved plugin gets a new one.
function wrapper() {
  const current = globals[key];
  if (current && current.launcher === launcher && existsSync(current.path)) return current;
  const created = create();
  globals[key] = created;
  process.env.OPENCODE_CLAUDE_PATH = created.path;
  return created;
}
process.env.OPENCODE_CLAUDE_PATH = wrapper().path;

/**
 * Hands setup's cc-proxy executable to launches waiting for it; returns the wrapper path. `relay`
 * is this process's loopback relay to a remote pool host, which launches hand to cc-proxy.
 */
export function publishProxyPath(path: string, root?: string, relay?: string) {
  const current = wrapper();
  const published =
    root === undefined && relay === undefined ? path : JSON.stringify({ path, root, relay });
  writeFileAtomicSync(current.options, published, { mode: 0o600 });
  return current.path;
}

/** Whether a launch gave up waiting for publishProxyPath since the last call. */
export function takeMissedLaunch() {
  const mark = `${wrapper().options}.missed`;
  if (!existsSync(mark)) return false;
  rmSync(mark, { force: true });
  return true;
}

export function closeClaudeTransport(sessionID: string) {
  const options = globals[key]?.options;
  if (options) return closeTransport(options, sessionID);
}
