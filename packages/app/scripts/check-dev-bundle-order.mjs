// Check the dev bundle evaluates src/core/intl.js before the shared
// session-notification (builds Intl.Segmenter at load; NSH has none). The dev
// bundle resolves imports through re-exporters to their source module, skipping
// the re-exporter's `import "./intl"`; production bundles don't, so no nsh test
// catches it. Usage: bun scripts/check-dev-bundle-order.mjs [entry] [--port N]
//   entry  dev entry to bundle (default App.tsx, e.g. dev/FixtureApp.tsx)
// Exit: 0 = intl evaluates first, 1 = session-notification evaluates first (or the
// bundle failed to build), 2 = could not check (timeout/internal). Hard cap 150 s;
// kills only the nsh dev child it started.
import { spawn } from "node:child_process";
import { createServer, connect } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CAP_MS = 150_000;
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
let entry = "App.tsx";
let portArg = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--port") portArg = Number(args[++i]);
  else entry = args[i];
}
if (portArg === 3737) { console.log("--port 3737 is the local daemon's port; refusing"); process.exit(2); }
let child = null;
let ws = null;
let settled = false;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p === 3737 ? p + 1 : p));
    });
  });
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function waitListening(p, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const ok = await new Promise((resolve) => {
      const sock = connect(p, "127.0.0.1");
      sock.once("connect", () => { sock.destroy(); resolve(true); });
      sock.once("error", () => resolve(false));
    });
    if (ok) return true;
    if (child.exitCode !== null) return false;
    await sleep(250);
  }
  return false;
}
async function finish(code, message) {
  if (settled) return;
  settled = true;
  console.log(message);
  try { ws?.close(); } catch { /* already closed */ }
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await sleep(3000);
    if (child.exitCode === null) child.kill("SIGKILL");
    await sleep(300);
  }
  console.log(code === 0 ? "PASS: intl evaluates before session-notification" : "FAIL: check-dev-bundle-order");
  process.exit(code);
}

// Evaluation order: depth-first post-order over emitted requires (lazy require).
function analyze(bundleText, entryId) {
  const defs = [];
  let cur = null;
  for (const line of bundleText.split("\n")) {
    const m = line.match(/^__nsh_hot\.define\("([^"]+)"/);
    if (m) { if (cur) defs.push(cur); cur = { id: m[1], lines: [] }; }
    if (cur) cur.lines.push(line);
  }
  if (cur) defs.push(cur);
  const byId = new Map(defs.map((d) => [d.id, d]));
  const resolve = (from, spec) => {
    const parts = from.split("/");
    parts.pop();
    for (const p of spec.split("/")) { if (p === "..") parts.pop(); else if (p !== ".") parts.push(p); }
    return parts.join("/");
  };
  for (const d of defs) {
    d.requires = [];
    for (const l of d.lines) {
      // Top-level requires only: lazy requires inside functions are not eager.
      const m = l.match(/^(?:(?:const|let|var)\s+[\w$]+\s*=\s*)?require\("(\.[^"]+)"\)/);
      if (m) d.requires.push(resolve(d.id, m[1]));
    }
  }
  const startId = byId.has(entryId) ? entryId : (defs.find((d) => d.id.endsWith("/" + entryId))?.id ?? entryId);
  const seen = new Set();
  const post = [];
  const visit = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    const d = byId.get(id);
    if (d) for (const r of d.requires) visit(r);
    post.push(id);
  };
  visit(startId);
  const intlId = defs.map((d) => d.id).find((id) => id.endsWith("src/core/intl.js")) ?? "src/core/intl.js";
  const notifId = defs.map((d) => d.id).find((id) => id.endsWith("/src/session-notification.js"));
  return { intlAt: post.indexOf(intlId), notifAt: post.indexOf(notifId), reached: post.length };
}

async function main() {
  const port = portArg ?? (await freePort());
  console.log(`entry=${entry} port=${port} cap=${CAP_MS / 1000}s`);
  const serverLog = [];
  child = spawn("nsh", ["dev", entry, "--server-only", "--host", "127.0.0.1", "--port", String(port)],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  console.log(`server pid ${child.pid}`);
  const keep = (chunk) => { for (const l of String(chunk).split("\n")) { serverLog.push(l); if (serverLog.length > 40) serverLog.shift(); } };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  child.on("exit", (c) => { if (!settled) finish(2, `server exited early rc=${c}\n${serverLog.slice(-12).join("\n")}`); });
  const hardCap = setTimeout(() => finish(2, "timeout: no verdict within 150 s"), CAP_MS);

  if (!(await waitListening(port, 60_000)))
    return finish(2, `server did not listen on ${port}\n${serverLog.slice(-12).join("\n")}`);

  ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  ws.binaryType = "arraybuffer";
  let awaitingBundle = false;
  ws.onerror = (e) => finish(2, `websocket error: ${e?.message ?? e}`);
  ws.onclose = () => { if (!settled) finish(2, "websocket closed before bundle"); };
  ws.onopen = () => ws.send(JSON.stringify({ type: "hello", protocol: 2, bytecode_version: "", device: "check-dev-bundle-order" }));
  ws.onmessage = (ev) => {
    if (typeof ev.data === "string") {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === "bundle") awaitingBundle = true;
      else if (m.type === "build_failed") finish(1, `build_failed: ${ev.data.slice(0, 500)}`);
      return;
    }
    if (!awaitingBundle) return;
    awaitingBundle = false;
    const text = Buffer.from(ev.data).toString("utf8");
    const entryId = entry.replace(/^\.\//, "").replace(/\.tsx$/, ".js").replace(/\.ts$/, ".js");
    const { intlAt, notifAt, reached } = analyze(text, entryId);
    console.log(`modules reached: ${reached}, intl at ${intlAt}, session-notification at ${notifAt}`);
    if (intlAt < 0 || notifAt < 0) return finish(2, "could not find intl/session-notification in the dev bundle order");
    if (notifAt < intlAt) return finish(1, `session-notification (${notifAt}) evaluates before intl (${intlAt})`);
    return finish(0, `intl (${intlAt}) evaluates before session-notification (${notifAt})`);
  };
  hardCap.unref?.();
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => finish(2, `killed by ${sig}`));
process.on("exit", () => { if (child && child.exitCode === null) child.kill("SIGKILL"); });
main().catch((e) => finish(2, `internal error: ${e?.stack ?? e}`));
