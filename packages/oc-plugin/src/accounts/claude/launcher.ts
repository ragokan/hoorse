import { readFileSync, readSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { proxyInvocation } from "./invocation";
import { sweepStaleReplays } from "./replay";
import { isEnoent, REMOTE_RELAY_ENV } from "cc-proxy/control";
import { rememberTransport } from "./transport";

// launcher-binary.ts asks a compiled launcher which source it was built from, and runs it from source
// when that is not this checkout's. scripts/build-binaries.ts defines the stamp; source has none.
declare const HOORSE_LAUNCHER_STAMP: string | undefined;
if (process.argv[2] === "--hoorse-launcher-stamp") {
  writeSync(1, typeof HOORSE_LAUNCHER_STAMP === "string" ? HOORSE_LAUNCHER_STAMP : "source");
  process.exit(0);
}

// OpenCode's startup model probe can launch before plugin setup has published ccProxyPath.
function published() {
  const file = process.env.OPENCODE_IMPROVED_CC_PROXY_OPTIONS;
  if (!file) return undefined;
  const end = Date.now() + (Number(process.env.OPENCODE_IMPROVED_CC_PROXY_WAIT_MS) || 20_000);
  for (;;) {
    try {
      return readFileSync(file, "utf8");
    } catch (error) {
      if (!isEnoent(error)) throw error;
    }
    if (Date.now() >= end) break;
    Bun.sleepSync(50);
  }
  // Tells the plugin's model list check that this launch ran without setup's path.
  try {
    writeFileSync(`${file}.missed`, "");
  } catch {}
  return undefined;
}
const saved = published();
const options: { path: string; root?: string; relay?: string } = saved?.startsWith("{")
  ? JSON.parse(saved)
  : {
      path: saved ?? process.env.OPENCODE_IMPROVED_CC_PROXY_PATH ?? "cc-proxy",
      root: process.env.OPENCODE_IMPROVED_CC_PROXY_ROOT,
    };
const configured = options.path;
const executable = Bun.which(configured);
if (!executable)
  throw new Error(
    `cc-proxy executable not found: ${configured}. Install cc-proxy or set ccProxyPath.`,
  );
const chunks: Buffer[] = [];
let size = 0;
let newline = -1;
let prefix = Buffer.alloc(0);
while (newline < 0) {
  const chunk = Buffer.alloc(4096);
  const length = readSync(0, chunk, 0, chunk.length, null);
  if (length === 0) break;
  size += length;
  if (size > 2 * 1024 * 1024) throw new Error("Claude initialization message too large");
  chunks.push(chunk.subarray(0, length));
  prefix = Buffer.concat(chunks);
  newline = prefix.indexOf(10);
}
const initialize = newline < 0 ? prefix.toString() : prefix.subarray(0, newline).toString();
const remaining = newline < 0 ? Buffer.alloc(0) : prefix.subarray(newline + 1);
const reply = proxyInvocation(process.argv.slice(2), initialize, {
  ...process.env,
  OPENCODE_IMPROVED_CC_PROXY_ROOT: options.root,
  // Only this process's own relay: an inherited one may belong to another OpenCode.
  [REMOTE_RELAY_ENV]: options.relay,
});
const optionsPath = process.env.OPENCODE_IMPROVED_CC_PROXY_OPTIONS;
if (optionsPath && reply.sessionID) rememberTransport(optionsPath, reply.sessionID, reply.env);
if (!process.execve) throw new Error("Claude launcher requires execve support");
if (prefix.length === 0) process.execve(executable, [executable, ...reply.argv], reply.env);
const bash = Bun.which("bash");
if (!bash) throw new Error("Claude launcher requires Bash on PATH");
const dir = tmpdir();
sweepStaleReplays(dir);
const replay = join(dir, `cc-proxy-${process.pid}-${crypto.randomUUID()}.init`);
const firstLine = Buffer.from(reply.initialize + "\n");
// The feeder retains the SDK's input pipe; the main PID becomes cc-proxy, then Claude through exec.
// Bun ignores SIGPIPE. Catch it before exec so execve resets it to the default for the
// shell's feeder: a consumer exiting early ends cat quietly, without hiding other errors.
process.on("SIGPIPE", () => {});
// The feeder opens the replay and unlinks it at once, so a slow or exited consumer cannot keep it
// on disk. Until then only this process holds the path: any failure here removes it.
const script =
  'exec 3<&0; prefix=$1; shift; exec "$@" < <(exec 4<"$prefix" || exit 1; rm -f -- "$prefix"; cat <&4; cat <&3)';
try {
  writeFileSync(replay, Buffer.concat([firstLine, remaining]), { mode: 0o600, flag: "wx" });
  process.execve(
    bash,
    [bash, "-c", script, "claude-launcher", replay, executable, ...reply.argv],
    reply.env,
  );
} catch (error) {
  rmSync(replay, { force: true });
  throw error;
}
