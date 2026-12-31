import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shellQuote } from "../../shared/shell-quote";
import { writeFileAtomicSync } from "cc-proxy/control";
import { chooseLauncher, type LauncherChoice } from "./launcher-binary";
import { vanished } from "./replay";
import { closeTransport } from "./transport";

// OpenCode imports every plugin module before it starts any plugin, and its claude-agent provider
// reads OPENCODE_CLAUDE_PATH only when it launches Claude. Assigning the launcher at import puts
// the provider's startup model probe on cc-proxy too; setup runs after that probe has begun.
// A launch that starts before setup waits in the launcher for setup's ccProxyPath.
const key = Symbol.for("opencode-improved.cc-proxy.wrapper.v1");
const globals = globalThis as typeof globalThis & {
  [key]?: { path: string; options: string; launcher: string; text?: string };
};
const launcher = join(import.meta.dir, "launcher.ts");

/**
 * The wrapper script. The launcher is the compiled one when launcher-binary.ts finds a current build, else its source
 * under bun. An app update can take the compiled one away or replace it between two launches: the source runs when it is
 * gone, and when it is newer than the script, as nothing has asked that file for its stamp yet.
 */
function script(options: string, choice: LauncherChoice) {
  const bun = Bun.which("bun");
  const binary = choice.binary && shellQuote(choice.binary);
  return [
    "#!/usr/bin/env bash",
    `# launcher: ${choice.reason.replace(/[\r\n]+/g, " ")}`,
    `export OPENCODE_IMPROVED_CC_PROXY_OPTIONS=${shellQuote(options)}`,
    ...(binary
      ? [
          // A failed exec goes on to the next line instead of ending the script.
          "shopt -s execfail",
          `[ -x ${binary} ] && [ ! ${binary} -nt "$0" ] && exec ${binary} "$@"`,
        ]
      : []),
    `${bun ? "" : "BUN_BE_BUN=1 "}exec ${shellQuote(bun ?? process.execPath)} ${shellQuote(launcher)} "$@"`,
    "",
  ].join("\n");
}

// The folder's name carries the PID of the process that made it, as replay.ts's files do.
const OWNED = /^oc-cc-proxy-(\d+)-/;

/**
 * Remove this user's wrapper folders whose process is provably gone: it was killed, so its own exit
 * did not remove the folder. A folder from before names no PID, so nothing says whose it is and it
 * stays. A reused PID only keeps a stale folder, never removes a live one.
 */
export function sweepStaleWrappers(root: string) {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return;
  }
  const uid = process.getuid?.();
  for (const name of names) {
    const owner = OWNED.exec(name)?.[1];
    if (!owner || !vanished(Number(owner))) continue;
    const path = join(root, name);
    try {
      const stat = lstatSync(path);
      if (stat.isDirectory() && stat.uid === uid) rmSync(path, { recursive: true, force: true });
    } catch {
      // Another start removed it, or it is not ours to remove.
    }
  }
}

function create() {
  const directory = mkdtempSync(join(tmpdir(), `oc-cc-proxy-${process.pid}-`));
  // Launches and transport records are this process's own: nothing reads the folder once it is gone.
  process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "claude");
  const options = join(directory, "cc-proxy-path");
  const text = script(options, chooseLauncher());
  writeFileSync(path, text, { mode: 0o700 });
  return { path, options, launcher, text };
}

// The process keeps one wrapper; a removed temporary directory or a moved plugin gets a new one.
function wrapper() {
  const current = globals[key];
  if (current && current.launcher === launcher && existsSync(current.path)) return current;
  const created = create();
  globals[key] = created;
  process.env.OPENCODE_CLAUDE_PATH = created.path;
  return created;
}
if (!globals[key]) sweepStaleWrappers(tmpdir());
process.env.OPENCODE_CLAUDE_PATH = wrapper().path;

/** Follow the compiled launcher as it is now: installed, gone, or another file. */
function followLauncher(current: ReturnType<typeof wrapper>) {
  const choice = chooseLauncher();
  const text = script(current.options, choice);
  // A replaced binary with the right stamp leaves the text as it was, but the script runs none newer than itself.
  if (text === current.text && !(choice.binary && newer(choice.binary, current.path))) return;
  writeFileAtomicSync(current.path, text, { mode: 0o700 });
  current.text = text;
}

function newer(file: string, than: string) {
  const at = (path: string) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  return at(file) > at(than);
}

/**
 * Hands setup's cc-proxy executable to launches waiting for it; returns the wrapper path. Runs for each folder. `relay`
 * is this process's loopback relay to a remote pool host, which launches hand to cc-proxy.
 */
export function publishProxyPath(path: string, root?: string, relay?: string) {
  const current = wrapper();
  followLauncher(current);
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
  return undefined;
}
