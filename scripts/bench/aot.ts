#!/usr/bin/env bun
// Measures Bun builds of Hoorse's long-lived programs under the same conditions:
// startup to ready, idle RSS after a minute, idle CPU over two minutes, and peak RSS
// plus request latency under a small realistic load. Build commands come from a JSON spec
// ({ "builds": [{ "label", "command", "cwd?", "env?", "binary?" }] }); results are printed as
// tables and written as JSON with --out, which also records host, Bun version and load average.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir, hostname, loadavg } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { dlopen, FFIType, ptr } from "bun:ffi";

type Program = "daemon" | "trustme" | "mcp-supervise";
const PROGRAMS: ReadonlySet<string> = new Set<Program>(["daemon", "trustme", "mcp-supervise"]);

interface BuildSpec {
  label: string;
  command: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** Size to report when the artifact is not command[0], e.g. a source run under bun. */
  binary?: string;
}

interface Options {
  program: Program;
  config: string;
  out?: string;
  runs: number;
  idleSeconds: number;
  cpuSeconds: number;
  startupRuns: number;
  clients: number;
  lists: number;
  burst: number;
  rounds: number;
  requests: number;
}

const NUMBER_OPTIONS = {
  "--runs": "runs",
  "--idle": "idleSeconds",
  "--cpu": "cpuSeconds",
  "--startup": "startupRuns",
  "--clients": "clients",
  "--lists": "lists",
  "--burst": "burst",
  "--rounds": "rounds",
  "--requests": "requests",
} as const;

function usage(): never {
  console.error(
    [
      "usage: bun scripts/bench/aot.ts <daemon|trustme|mcp-supervise> --config <spec.json> [options]",
      "  --runs N          measured runs per build (default 5)",
      "  --idle N          seconds after ready before idle RSS (default 60)",
      "  --cpu N           seconds over which idle CPU is measured (default 120)",
      "  --startup N       startup repetitions per build (default 10)",
      "  --clients N       daemon: concurrent WebSocket clients; trustme: concurrent HTTP clients;",
      "                    mcp-supervise: in-flight requests (default 8)",
      "  --lists N         daemon: session list calls per client (default 4)",
      "  --burst N         daemon: message calls per client in the burst (default 20)",
      "  --rounds N        daemon: repeat each list+burst workload N times per load run (default 1)",
      "  --requests N      trustme: HTTP requests per load run; mcp-supervise: calls per load run (default 80)",
      "  --out FILE        write the JSON result here",
    ].join("\n"),
  );
  process.exit(2);
}

function parseArgs(argv: string[]): Options {
  const [program, ...rest] = argv;
  if (!program || !PROGRAMS.has(program)) usage();
  const opt: Options = {
    program: program as Program,
    config: "",
    runs: 5,
    idleSeconds: 60,
    cpuSeconds: 120,
    startupRuns: 10,
    clients: 8,
    lists: 4,
    burst: 20,
    rounds: 1,
    requests: 80,
  };
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i];
    const value = rest[i + 1];
    if (key === undefined || value === undefined) usage();
    if (key === "--config") {
      opt.config = value;
      continue;
    }
    if (key === "--out") {
      opt.out = value;
      continue;
    }
    const field = NUMBER_OPTIONS[key as keyof typeof NUMBER_OPTIONS];
    if (!field) usage();
    opt[field] = Number(value);
  }
  if (!opt.config) usage();
  for (const key of ["runs", "startupRuns", "clients", "rounds"] as const) {
    if (!Number.isInteger(opt[key]) || opt[key] < 1) usage();
  }
  for (const key of ["idleSeconds", "cpuSeconds", "lists", "burst", "requests"] as const) {
    if (!Number.isFinite(opt[key]) || opt[key] < 0) usage();
  }
  return opt;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function percentile(values: number[], p: number): number {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)]!;
}

function stats(values: number[]) {
  const finite = values.filter((v) => Number.isFinite(v));
  if (!finite.length) return { median: Number.NaN, min: Number.NaN, max: Number.NaN, values };
  return {
    median: median(finite),
    min: Math.min(...finite),
    max: Math.max(...finite),
    values,
  };
}

type Stats = ReturnType<typeof stats>;

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function freeLoopbackPort(): Promise<number> {
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data() {} },
  });
  const port = server.port;
  server.stop(true);
  return port;
}

interface ProcessInfo {
  rssKb: number;
  cpuSeconds: number;
}

function parseCpuTime(text: string): number {
  const trimmed = text.trim();
  const parts = trimmed.split(":");
  if (parts.length === 2) return Number(parts[0]) * 60 + Number(parts[1]);
  if (parts.length === 3) return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  return Number(trimmed);
}

// proc_pid_rusage reports a process's CPU time at nanosecond resolution; ps cputime rounds to
// 10 ms, which is too coarse for one load run. macOS only; elsewhere fall back to ps.
const rusage = (() => {
  if (process.platform !== "darwin") return undefined;
  try {
    const libproc = dlopen("/usr/lib/libproc.dylib", {
      proc_pid_rusage: { args: [FFIType.i32, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
    });
    const libsystem = dlopen("/usr/lib/libSystem.B.dylib", {
      mach_timebase_info: { args: [FFIType.ptr], returns: FFIType.i32 },
    });
    const timebase = new Uint32Array(2);
    if (libsystem.symbols.mach_timebase_info(ptr(timebase)) !== 0) return undefined;
    return { libproc, scale: timebase[0]! / timebase[1]! };
  } catch {
    return undefined;
  }
})();

/** CPU time (user + system) a process has used so far, in milliseconds. */
function processCpuMs(pid: number): number | null {
  if (rusage) {
    // rusage_info_v4: 16-byte uuid, then ri_user_time and ri_system_time (mach absolute units).
    const info = new BigUint64Array(64);
    if (rusage.libproc.symbols.proc_pid_rusage(pid, 4, ptr(info)) !== 0) return null;
    return (Number(info[2]! + info[3]!) * rusage.scale) / 1e6;
  }
  const result = Bun.spawnSync(["ps", "-o", "time=", "-p", String(pid)]);
  const text = result.stdout.toString().trim();
  if (!text) return null;
  return parseCpuTime(text) * 1000;
}

function processInfo(pid: number): ProcessInfo {
  const result = Bun.spawnSync(["ps", "-o", "rss=,time=", "-p", String(pid)]);
  const text = result.stdout.toString().trim();
  if (!text) throw new Error(`process ${pid} is gone`);
  const [rss, time] = text.split(/\s+/, 2);
  return { rssKb: Number(rss), cpuSeconds: parseCpuTime(time ?? "0") };
}

function drainStderr(stream: ReadableStream<Uint8Array> | undefined): () => string {
  let text = "";
  if (!stream) return () => text;
  void (async () => {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && text.length < 8000) text += decoder.decode(value, { stream: true });
      }
    } catch {}
  })();
  return () => text.slice(-4000);
}

async function stopProcess(proc: ReturnType<typeof Bun.spawn>): Promise<void> {
  if (proc.exitCode !== null) return;
  try {
    proc.kill("SIGTERM");
  } catch {}
  const exited = await Promise.race([proc.exited.then(() => true), sleep(5000).then(() => false)]);
  if (!exited) {
    try {
      proc.kill("SIGKILL");
    } catch {}
    await proc.exited;
  }
}

interface Instance {
  pid: number;
  readyMs: number;
  stop(): Promise<void>;
}

interface RawGroup {
  latencies: number[];
  failures: number;
  errors: string[];
}

interface RawLoad {
  requests: number;
  failures: number;
  errors: string[];
  latencies: number[];
  groups: Record<string, RawGroup>;
  peakRssKb: number;
  elapsedMs: number;
}

interface GroupStats {
  requests: number;
  failures: number;
  p50Ms: number;
  p95Ms: number;
  errors?: string[];
}

interface LoadResult {
  requests: number;
  failures: number;
  errors?: string[];
  p50Ms: number;
  p95Ms: number;
  minMs: number;
  maxMs: number;
  groups: Record<string, GroupStats>;
  peakRssKb: number;
  elapsedMs: number;
  /** The program process's own CPU time while serving this run; null when it could not be read. */
  cpuMs: number | null;
}

function newGroup(): RawGroup {
  return { latencies: [], failures: 0, errors: [] };
}

function noteFailure(group: RawGroup, error: unknown) {
  group.failures++;
  if (group.errors.length < 3) group.errors.push(errorText(error));
}

function summarizeLoad(raw: RawLoad): LoadResult {
  const groups: Record<string, GroupStats> = {};
  for (const [name, group] of Object.entries(raw.groups)) {
    groups[name] = {
      requests: group.latencies.length,
      failures: group.failures,
      p50Ms: round(percentile(group.latencies, 50), 3),
      p95Ms: round(percentile(group.latencies, 95), 3),
      ...(group.errors.length ? { errors: group.errors } : {}),
    };
  }
  return {
    requests: raw.requests,
    failures: raw.failures,
    ...(raw.errors.length ? { errors: raw.errors } : {}),
    p50Ms: round(percentile(raw.latencies, 50), 3),
    p95Ms: round(percentile(raw.latencies, 95), 3),
    minMs: round(raw.latencies.length ? Math.min(...raw.latencies) : Number.NaN, 3),
    maxMs: round(raw.latencies.length ? Math.max(...raw.latencies) : Number.NaN, 3),
    groups,
    peakRssKb: raw.peakRssKb,
    elapsedMs: round(raw.elapsedMs, 1),
    cpuMs: null,
  };
}

// Polls RSS every 20 ms while `run` works so the peak is not missed between samples.
async function withPeakRss(pid: number, run: () => Promise<void>): Promise<number> {
  let peak = processInfo(pid).rssKb;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const poll = () => {
    try {
      peak = Math.max(peak, processInfo(pid).rssKb);
    } catch {
      return;
    }
    timer = setTimeout(poll, 20);
  };
  poll();
  try {
    await run();
  } finally {
    clearTimeout(timer);
  }
  return peak;
}

async function fileSize(build: BuildSpec): Promise<number | null> {
  const command = build.binary ?? build.command[0]!;
  if (!build.binary && path.basename(command).startsWith("bun")) return null;
  if (command.startsWith("/") || command.startsWith(".")) {
    try {
      const file = Bun.file(command);
      if (await file.exists()) return file.size;
    } catch {}
  }
  return null;
}

function isolatedEnv(root: string, home: string, extra?: Record<string, string>) {
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...extra,
    HOME: path.join(root, "user"),
    TMPDIR: root,
    HOORSE_HOME: home,
    XDG_CONFIG_HOME: path.join(root, "xdg-config"),
    XDG_DATA_HOME: path.join(root, "xdg-data"),
    XDG_STATE_HOME: path.join(root, "xdg-state"),
    XDG_CACHE_HOME: path.join(root, "xdg-cache"),
  };
  return env as Record<string, string>;
}

interface Driver<InstanceT extends Instance> {
  setup?(): Promise<void>;
  teardown?(): Promise<void>;
  launch(build: BuildSpec): Promise<InstanceT>;
  load(instance: InstanceT): Promise<RawLoad>;
}

// ---------------------------------------------------------------------------------------------
// daemon: Hoorse's daemon binary against a fake OpenCode HTTP API, with raw WebSocket clients.

interface DaemonInstance extends Instance {
  port: number;
}

// A stand-in for OpenCode's HTTP API: enough of it for the daemon's forwarded calls and its
// version check, plus an event stream with heartbeats (the daemon reconnects a stream silent
// for 45 s) so idle has no reconnect loop.
function startFakeOpenCode() {
  const encoder = new TextEncoder();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/api/event") {
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(": connected\n\n"));
            heartbeat = setInterval(() => {
              try {
                controller.enqueue(encoder.encode(": heartbeat\n\n"));
              } catch {
                if (heartbeat) clearInterval(heartbeat);
              }
            }, 10_000);
            heartbeat.unref?.();
          },
          cancel() {
            if (heartbeat) clearInterval(heartbeat);
          },
        });
        return new Response(stream as unknown as BodyInit, {
          headers: {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
            connection: "keep-alive",
          },
        });
      }
      if (url.pathname === "/api/info") {
        return Response.json({ pid: process.pid, version: "2.5.1" });
      }
      if (url.pathname === "/api/session" && request.method === "GET") {
        return Response.json({ data: [], cursor: null });
      }
      if (url.pathname === "/api/session/ses_bench" && request.method === "GET") {
        return Response.json({
          data: {
            id: "ses_bench",
            title: "bench",
            time: { created: 1700000000000, updated: 1700000000000 },
            location: { directory: "/tmp" },
          },
        });
      }
      if (url.pathname.startsWith("/api/session/") && request.method === "POST") {
        await request.arrayBuffer();
        return Response.json({ data: { id: "msg_bench", role: "assistant" } });
      }
      await request.arrayBuffer().catch(() => {});
      return Response.json({ error: "not found", path: url.pathname }, { status: 404 });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
  };
}

async function startDaemon(build: BuildSpec, opencodeUrl: string): Promise<DaemonInstance> {
  const root = await mkdtemp(path.join(tmpdir(), "hoorse-aot-bench-daemon-"));
  const home = path.join(root, "daemon");
  await mkdir(home, { recursive: true, mode: 0o700 });
  await mkdir(path.join(root, "user"), { recursive: true });
  const port = await freeLoopbackPort();
  await writeFile(
    path.join(home, "config.json"),
    JSON.stringify({
      version: 1,
      daemon: { listen: `127.0.0.1:${port}` },
      opencode: {
        service: { mode: "external", url: opencodeUrl, password: "bench-fake-opencode" },
      },
    }),
  );
  const startedAt = performance.now();
  const proc = Bun.spawn(build.command, {
    cwd: build.cwd,
    env: isolatedEnv(root, home, { ...build.env, HOORSE_NODE_ENV: "development" }),
    stdout: "ignore",
    stderr: "pipe",
  });
  const stderr = drainStderr(proc.stderr as ReadableStream<Uint8Array> | undefined);
  const stop = async () => {
    try {
      await stopProcess(proc);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };
  const deadline = Date.now() + 30000;
  for (;;) {
    if (proc.exitCode !== null) {
      await stop();
      throw new Error(`${build.label}: daemon exited ${proc.exitCode}: ${stderr()}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(500),
      });
      await response.arrayBuffer().catch(() => {});
      if (response.status === 200) {
        return { pid: proc.pid, port, readyMs: performance.now() - startedAt, stop };
      }
    } catch {}
    if (Date.now() > deadline) {
      const tail = stderr();
      await stop();
      throw new Error(`${build.label}: daemon not ready in 30 s: ${tail}`);
    }
    await sleep(3);
  }
}

function responseFailure(error: unknown, status: unknown): Error | undefined {
  if (error !== undefined && error !== null) return new Error(JSON.stringify(error));
  if (typeof status === "number" && status >= 400) return new Error("status " + status);
  return undefined;
}

class BenchClient {
  private ws!: WebSocket;
  private pending = new Map<
    string,
    { resolve: (latencyMs: number) => void; reject: (error: Error) => void; startedAt: number }
  >();
  private helloResolve?: () => void;
  private closed = false;

  constructor(
    private url: string,
    private clientId: string,
  ) {}

  async connect(): Promise<void> {
    this.ws = new WebSocket(this.url);
    const opened = new Promise<void>((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve(), { once: true });
      this.ws.addEventListener("error", () => reject(new Error("socket error")), { once: true });
    });
    this.ws.addEventListener("message", (event) => this.onMessage(event));
    await opened;
    const hello = new Promise<void>((resolve, reject) => {
      this.helloResolve = resolve;
      setTimeout(() => reject(new Error("hello timed out")), 10000);
    });
    this.ws.send(
      JSON.stringify({
        type: "hello",
        clientId: this.clientId,
        clientType: "cli",
        protocolVersion: 2,
      }),
    );
    await hello;
  }

  private onMessage(event: MessageEvent) {
    if (typeof event.data !== "string") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(event.data);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) return;
    const frame = parsed as { type?: unknown; message?: unknown };
    if (frame.type !== "session") return;
    if (typeof frame.message !== "object" || frame.message === null) return;
    const message = frame.message as {
      type?: unknown;
      payload?: { status?: unknown; requestId?: unknown; error?: unknown };
    };
    if (message.type === "status" && message.payload?.status === "server_info") {
      this.helloResolve?.();
      this.helloResolve = undefined;
      return;
    }
    if (message.type !== "opencode.call.response" || !message.payload) return;
    const { payload } = message;
    if (typeof payload.requestId !== "string") return;
    const pending = this.pending.get(payload.requestId);
    if (pending === undefined) return;
    this.pending.delete(payload.requestId);
    const failed = responseFailure(payload.error, payload.status);
    if (failed) pending.reject(failed);
    else pending.resolve(performance.now() - pending.startedAt);
  }

  call(
    requestId: string,
    method: "GET" | "POST",
    callPath: string,
    extra: Record<string, unknown>,
  ): Promise<number> {
    return new Promise((resolve, reject) => {
      const startedAt = performance.now();
      this.pending.set(requestId, { resolve, reject, startedAt });
      setTimeout(() => {
        if (this.pending.delete(requestId)) reject(new Error("call timed out"));
      }, 10000);
      try {
        this.ws.send(
          JSON.stringify({
            type: "session",
            message: {
              type: "opencode.call.request",
              requestId,
              method,
              path: callPath,
              ...extra,
            },
          }),
        );
      } catch (error) {
        this.pending.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws.close();
    } catch {}
  }
}

async function loadDaemon(instance: DaemonInstance, options: Options): Promise<RawLoad> {
  const started = performance.now();
  const list = newGroup();
  const burst = newGroup();
  const errors: string[] = [];
  const clients = Math.max(1, options.clients);
  const benchClients = Array.from(
    { length: clients },
    (_, index) => new BenchClient(`ws://127.0.0.1:${instance.port}/ws`, `bench-${index}`),
  );
  let connectFailures = 0;
  const peakRssKb = await withPeakRss(instance.pid, async () => {
    try {
      await Promise.all(benchClients.map((client) => client.connect()));
    } catch (error) {
      connectFailures = clients;
      errors.push(errorText(error));
      return;
    }
    for (let pass = 0; pass < options.rounds; pass++) {
      // Session list: every client asks for the list a few times, all together.
      const listPromises: Promise<void>[] = [];
      for (let c = 0; c < clients; c++) {
        for (let n = 0; n < options.lists; n++) {
          const requestId = `list-${pass}-${c}-${n}-${Math.random().toString(36).slice(2)}`;
          listPromises.push(
            benchClients[c]!.call(requestId, "GET", "/api/session", { query: { limit: "50" } })
              .then((latency) => {
                list.latencies.push(latency);
                return latency;
              })
              .catch((error: unknown) => noteFailure(list, error)),
          );
        }
      }
      await Promise.all(listPromises);
      // Message burst: every client sends its batch without waiting between sends.
      const burstPromises: Promise<void>[] = [];
      for (let c = 0; c < clients; c++) {
        for (let n = 0; n < options.burst; n++) {
          const requestId = `msg-${pass}-${c}-${n}-${Math.random().toString(36).slice(2)}`;
          burstPromises.push(
            benchClients[c]!.call(requestId, "POST", "/api/session/ses_bench/prompt", {
              body: { id: `msg-${pass}-${c}-${n}`, text: `bench message ${c}-${n}` },
            })
              .then((latency) => {
                burst.latencies.push(latency);
                return latency;
              })
              .catch((error: unknown) => noteFailure(burst, error)),
          );
        }
      }
      await Promise.all(burstPromises);
    }
  });
  for (const client of benchClients) client.close();
  const latencies = [...list.latencies, ...burst.latencies];
  return {
    requests: clients * (options.lists + options.burst) * options.rounds,
    failures: connectFailures + list.failures + burst.failures,
    errors,
    latencies,
    groups: { "session list": list, "message burst": burst },
    peakRssKb,
    elapsedMs: performance.now() - started,
  };
}

function daemonDriver(): Driver<DaemonInstance> {
  let opencode: ReturnType<typeof startFakeOpenCode> | undefined;
  return {
    async setup() {
      opencode = startFakeOpenCode();
    },
    async teardown() {
      opencode?.stop();
    },
    launch: (build) => startDaemon(build, opencode!.url),
    load: (instance) => loadDaemon(instance, CURRENT_OPTIONS),
  };
}

// ---------------------------------------------------------------------------------------------
// trustme: Trustme's daemon (the Hoorse daemon with Trustme's extension) and HTTP checks: the
// loopback health probe and tunnel-host requests refused without a Cloudflare Access identity.

const TRUSTME_HOST = "trustme.bench.test";
// bcrypt, cost 12, hash of "bench-password": daemon.encryptedHostnames requires a password set.
const TRUSTME_PASSWORD_HASH = "$2b$12$0F25PAedviXCK88if8HMj.rPfdd905u2PZ2vVrfJLNxs2MSRBPETK";

interface TrustmeInstance extends Instance {
  port: number;
  root: string;
}

async function startTrustme(build: BuildSpec): Promise<TrustmeInstance> {
  const root = await mkdtemp(path.join(tmpdir(), "hoorse-aot-bench-trustme-"));
  const home = path.join(root, "daemon");
  const web = path.join(root, "web");
  await mkdir(home, { recursive: true, mode: 0o700 });
  await mkdir(path.join(web, "assets"), { recursive: true });
  await mkdir(path.join(root, "user"), { recursive: true });
  const port = await freeLoopbackPort();
  await writeFile(
    path.join(home, "people.json"),
    JSON.stringify({
      access: { team: "bench.cloudflareaccess.com", aud: ["bench"] },
      local: "owner",
      people: [{ id: "owner", name: "Owner", serviceTokens: [] }],
    }),
  );
  await writeFile(
    path.join(home, "config.json"),
    JSON.stringify({
      version: 1,
      daemon: {
        listen: `127.0.0.1:${port}`,
        hostnames: [TRUSTME_HOST],
        encryptedHostnames: [TRUSTME_HOST],
        auth: { password: TRUSTME_PASSWORD_HASH },
      },
      opencode: { service: { mode: "external", passwordSource: "native" } },
    }),
  );
  await writeFile(path.join(web, "index.html"), "<!doctype html><title>Trustme</title>");
  await writeFile(path.join(web, "sw.js"), "self.addEventListener('fetch', () => {});");
  await writeFile(path.join(web, "assets", "app.js"), "console.log(1);");
  const startedAt = performance.now();
  const proc = Bun.spawn(build.command, {
    cwd: build.cwd,
    env: isolatedEnv(root, home, {
      ...build.env,
      TRUSTME_ROOT: root,
      NODE_ENV: "production",
      PATH: "/usr/bin:/bin",
    }),
    stdout: "ignore",
    stderr: "pipe",
  });
  const stderr = drainStderr(proc.stderr as ReadableStream<Uint8Array> | undefined);
  const stop = async () => {
    try {
      await stopProcess(proc);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };
  const deadline = Date.now() + 30000;
  for (;;) {
    if (proc.exitCode !== null) {
      await stop();
      throw new Error(`${build.label}: trustme daemon exited ${proc.exitCode}: ${stderr()}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(500),
      });
      await response.arrayBuffer().catch(() => {});
      if (response.status === 200) {
        return { pid: proc.pid, port, root, readyMs: performance.now() - startedAt, stop };
      }
    } catch {}
    if (Date.now() > deadline) {
      const tail = stderr();
      await stop();
      throw new Error(`${build.label}: trustme daemon not ready in 30 s: ${tail}`);
    }
    await sleep(3);
  }
}

interface HttpCheck {
  name: string;
  path: string;
  host: string | null;
  want: number;
}

const TRUSTME_CHECKS: readonly HttpCheck[] = [
  { name: "health", path: "/api/health", host: null, want: 200 },
  { name: "tunnel shell", path: "/", host: TRUSTME_HOST, want: 403 },
  { name: "tunnel bootstrap", path: "/trustme/bootstrap.json", host: TRUSTME_HOST, want: 403 },
  { name: "tunnel asset", path: "/assets/app.js", host: TRUSTME_HOST, want: 403 },
];

async function loadTrustme(instance: TrustmeInstance, options: Options): Promise<RawLoad> {
  const started = performance.now();
  const clients = Math.max(1, options.clients);
  const total = options.requests;
  const groups: Record<string, RawGroup> = {};
  for (const check of TRUSTME_CHECKS) groups[check.name] = newGroup();
  let attempted = 0;
  const peakRssKb = await withPeakRss(instance.pid, async () => {
    await Promise.all(
      Array.from({ length: Math.min(clients, Math.max(1, total)) }, async (_, client) => {
        for (let n = client; n < total; n += clients) {
          const check = TRUSTME_CHECKS[n % TRUSTME_CHECKS.length]!;
          const group = groups[check.name]!;
          attempted++;
          const requestStarted = performance.now();
          try {
            const response = await fetch(`http://127.0.0.1:${instance.port}${check.path}`, {
              headers: check.host ? { Host: check.host } : undefined,
              signal: AbortSignal.timeout(5000),
            });
            await response.arrayBuffer();
            if (response.status !== check.want) throw new Error(`status ${response.status}`);
            group.latencies.push(performance.now() - requestStarted);
          } catch (error) {
            noteFailure(group, error);
          }
        }
      }),
    );
  });
  const latencies: number[] = [];
  let failures = 0;
  for (const group of Object.values(groups)) {
    latencies.push(...group.latencies);
    failures += group.failures;
  }
  return {
    requests: attempted,
    failures,
    errors: [],
    latencies,
    groups,
    peakRssKb,
    elapsedMs: performance.now() - started,
  };
}

function trustmeDriver(): Driver<TrustmeInstance> {
  return {
    launch: (build) => startTrustme(build),
    load: (instance) => loadTrustme(instance, CURRENT_OPTIONS),
  };
}

// ---------------------------------------------------------------------------------------------
// mcp-supervise: the stdio supervisor wrapping a minimal MCP server (a compiled fixture from
// scripts/bench/mcp-fixture.ts). initialize over stdin/stdout is readiness; pipelined
// tools/call echo is load.

interface McpReply {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  result?: { content?: { text?: unknown }[]; [key: string]: unknown };
  error?: { code?: number; message?: string };
}

class McpSupervisor implements Instance {
  readyMs = 0;
  private pending = new Map<
    number,
    {
      resolve: (value: { reply: McpReply; latencyMs: number }) => void;
      reject: (error: Error) => void;
      startedAt: number;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private nextId = 2;
  private exitCode: number | null = null;
  private stderr: () => string;

  private constructor(readonly proc: Bun.Subprocess<"pipe", "pipe", "pipe">) {
    this.stderr = drainStderr(proc.stderr as ReadableStream<Uint8Array> | undefined);
  }

  static async launch(build: BuildSpec): Promise<McpSupervisor> {
    const startedAt = performance.now();
    const proc = Bun.spawn(build.command, {
      cwd: build.cwd,
      env: isolatedEnv("/tmp", "/tmp", build.env),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    const sup = new McpSupervisor(proc);
    const lines = createInterface({
      input: Readable.fromWeb(proc.stdout as never),
      crlfDelay: Infinity,
    });
    lines.on("line", (line) => sup.onLine(line));
    void proc.exited.then((code) => sup.onExit(code));
    try {
      const { reply } = await sup.requestWithId(1, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "aot-bench", version: "1" },
      });
      if (reply.error || !reply.result) {
        throw new Error(`initialize failed: ${JSON.stringify(reply)}`);
      }
      sup.readyMs = performance.now() - startedAt;
      sup.notify("notifications/initialized", {});
    } catch (error) {
      await sup.stop();
      throw new Error(
        `${build.label}: mcp-supervise did not become ready: ${errorText(error)} ${sup.stderr()}`,
        { cause: error },
      );
    }
    return sup;
  }

  get pid(): number {
    return this.proc.pid;
  }

  private write(message: object) {
    const text = `${JSON.stringify(message)}\n`;
    void (async () => {
      try {
        await this.proc.stdin.write(text);
        await this.proc.stdin.flush();
      } catch {}
    })();
  }

  private notify(method: string, params: object) {
    this.write({ jsonrpc: "2.0", method, params });
  }

  private requestWithId(
    id: number,
    method: string,
    params: object,
  ): Promise<{ reply: McpReply; latencyMs: number }> {
    return new Promise((resolve, reject) => {
      if (this.exitCode !== null) {
        reject(new Error(`supervisor exited (${this.exitCode})`));
        return;
      }
      const startedAt = performance.now();
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`${method} timed out`));
      }, 10000);
      this.pending.set(id, { resolve, reject, startedAt, timer });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  call(method: string, params: object): Promise<{ reply: McpReply; latencyMs: number }> {
    return this.requestWithId(this.nextId++, method, params);
  }

  private onLine(line: string) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) return;
    const message = parsed as McpReply;
    if (typeof message.id !== "number") return;
    if (!("result" in message) && !("error" in message)) return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    pending.resolve({ reply: message, latencyMs: performance.now() - pending.startedAt });
  }

  private onExit(code: number | null) {
    this.exitCode = code ?? -1;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(new Error(`supervisor exited (${code})`));
    }
  }

  async stop(): Promise<void> {
    if (this.exitCode !== null) return;
    try {
      this.proc.stdin.end();
    } catch {}
    const exited = await Promise.race([
      this.proc.exited.then(() => true),
      sleep(4000).then(() => false),
    ]);
    if (!exited) {
      try {
        this.proc.kill("SIGKILL");
      } catch {}
      await this.proc.exited;
    }
  }
}

async function loadMcpSupervisor(instance: McpSupervisor, options: Options): Promise<RawLoad> {
  const started = performance.now();
  const total = options.requests;
  const window = Math.max(1, Math.min(options.clients, Math.max(1, total)));
  const echo = newGroup();
  let next = 0;
  let attempted = 0;
  const peakRssKb = await withPeakRss(instance.pid, async () => {
    await Promise.all(
      Array.from({ length: window }, async () => {
        for (;;) {
          const index = next++;
          if (index >= total) return;
          attempted++;
          try {
            const { reply, latencyMs } = await instance.call("tools/call", {
              name: "echo",
              arguments: {},
            });
            const text = reply.result?.content?.[0]?.text;
            if (reply.error || typeof text !== "string" || !/^\d+$/.test(text)) {
              throw new Error("unexpected tool result");
            }
            echo.latencies.push(latencyMs);
          } catch (error) {
            noteFailure(echo, error);
          }
        }
      }),
    );
  });
  return {
    requests: attempted,
    failures: echo.failures,
    errors: [],
    latencies: echo.latencies,
    groups: { "tools/call echo": echo },
    peakRssKb,
    elapsedMs: performance.now() - started,
  };
}

function mcpSupervisorDriver(): Driver<McpSupervisor> {
  return {
    launch: (build) => McpSupervisor.launch(build),
    load: (instance) => loadMcpSupervisor(instance, CURRENT_OPTIONS),
  };
}

// ---------------------------------------------------------------------------------------------
// Shared measurement flow.

let CURRENT_OPTIONS: Options;

interface GroupSummary {
  requests: number;
  failures: number;
  p50Ms: Stats;
  p95Ms: Stats;
}

interface BuildResult {
  label: string;
  command: string[];
  binarySizeBytes: number | null;
  startupMs: number[];
  idleRssKb: number[];
  idleCpuPercent: number[];
  load: LoadResult[];
  startup: Stats;
  idleRss: Stats;
  idleCpu: Stats;
  loadPeakRssKb: Stats;
  loadP50Ms: Stats;
  loadP95Ms: Stats;
  loadCpuMs: Stats | null;
  loadCpuUsPerRequest: number | null;
  loadFailures: number;
  groupsSummary: Record<string, GroupSummary>;
}

interface HostInfo {
  hostname: string;
  platform: string;
  arch: string;
  bunVersion: string;
}

interface Settings {
  runs: number;
  idleSeconds: number;
  cpuSeconds: number;
  startupRuns: number;
  clients: number;
  lists?: number;
  burst?: number;
  rounds?: number;
  requests?: number;
}

interface LoadAverage {
  start?: number[];
  afterStartup?: number[];
  duringIdleStart?: number[];
  afterIdle?: number[];
  afterLoad?: number[];
}

interface BenchResult {
  program: Program;
  host: HostInfo;
  settings: Settings;
  loadAverage: LoadAverage;
  builds: BuildResult[];
}

async function measureStartup<InstanceT extends Instance>(
  options: Options,
  builds: BuildSpec[],
  driver: Driver<InstanceT>,
): Promise<Map<string, number[]>> {
  // One untimed warm-up launch per build (a newly created Mach-O can be checked by the OS on
  // first launch), then rounds that interleave the builds so a change in host load during the
  // run moves every build's numbers together.
  const startupByLabel = new Map<string, number[]>();
  for (const build of builds) {
    startupByLabel.set(build.label, []);
    await (await driver.launch(build)).stop();
  }
  for (let i = 0; i < options.startupRuns; i++) {
    for (const build of builds) {
      const instance = await driver.launch(build);
      startupByLabel.get(build.label)!.push(instance.readyMs);
      await instance.stop();
    }
    process.stderr.write(`startup round ${i + 1}/${options.startupRuns}\n`);
  }
  return startupByLabel;
}

async function measureIdle<InstanceT extends Instance>(
  options: Options,
  builds: BuildSpec[],
  driver: Driver<InstanceT>,
  instances: Map<string, InstanceT[]>,
  loadAverage: LoadAverage,
) {
  // Every build's instances start together, stay idle, then get measured.
  for (const build of builds) {
    const list: InstanceT[] = [];
    for (let i = 0; i < options.runs; i++) list.push(await driver.launch(build));
    instances.set(build.label, list);
  }
  loadAverage.duringIdleStart = loadavg();
  const startedIdle = performance.now();
  process.stderr.write(
    `idle: waiting ${options.idleSeconds}s for RSS on ${builds.length * options.runs} instances\n`,
  );
  await sleep(options.idleSeconds * 1000);
  const idleRssByLabel = new Map<string, number[]>();
  const idleCpuStart = new Map<string, number>();
  for (const build of builds) {
    const samples: number[] = [];
    for (const instance of instances.get(build.label)!) {
      const info = processInfo(instance.pid);
      samples.push(info.rssKb);
      idleCpuStart.set(`${build.label}:${instance.pid}`, info.cpuSeconds);
    }
    idleRssByLabel.set(build.label, samples);
  }
  const rssAt = performance.now() - startedIdle;
  process.stderr.write(
    `idle: sampling CPU for ${options.cpuSeconds}s (RSS at ${(rssAt / 1000).toFixed(1)}s)\n`,
  );
  await sleep(options.cpuSeconds * 1000);
  loadAverage.afterIdle = loadavg();
  const idleCpuByLabel = new Map<string, number[]>();
  for (const build of builds) {
    const samples: number[] = [];
    for (const instance of instances.get(build.label)!) {
      const info = processInfo(instance.pid);
      const start = idleCpuStart.get(`${build.label}:${instance.pid}`)!;
      samples.push(
        options.cpuSeconds > 0 ? ((info.cpuSeconds - start) / options.cpuSeconds) * 100 : 0,
      );
    }
    idleCpuByLabel.set(build.label, samples);
  }
  return { idleRssByLabel, idleCpuByLabel };
}

async function measureLoads<InstanceT extends Instance>(
  options: Options,
  builds: BuildSpec[],
  driver: Driver<InstanceT>,
  instances: Map<string, InstanceT[]>,
): Promise<Map<string, LoadResult[]>> {
  // One instance at a time, round-robin across builds so host load shifts are shared evenly.
  const loadByLabel = new Map<string, LoadResult[]>();
  for (const build of builds) loadByLabel.set(build.label, []);
  for (let i = 0; i < options.runs; i++) {
    for (const build of builds) {
      const list = instances.get(build.label)!;
      process.stderr.write(`load ${build.label} run ${i + 1}/${list.length}\n`);
      const pid = list[i]!.pid;
      const cpuBefore = processCpuMs(pid);
      const raw = await driver.load(list[i]!);
      const cpuAfter = processCpuMs(pid);
      const load = summarizeLoad(raw);
      if (cpuBefore !== null && cpuAfter !== null) load.cpuMs = round(cpuAfter - cpuBefore, 3);
      loadByLabel.get(build.label)!.push(load);
    }
  }
  return loadByLabel;
}

function aggregateGroups(loads: LoadResult[]): Record<string, GroupSummary> {
  const groupNames = new Set<string>();
  for (const load of loads) for (const name of Object.keys(load.groups)) groupNames.add(name);
  const summary: Record<string, GroupSummary> = {};
  for (const name of groupNames) {
    const runs = loads.map((load) => load.groups[name]).filter((g): g is GroupStats => !!g);
    summary[name] = {
      requests: runs.reduce((sum, g) => sum + g.requests, 0),
      failures: runs.reduce((sum, g) => sum + g.failures, 0),
      p50Ms: stats(runs.map((g) => g.p50Ms)),
      p95Ms: stats(runs.map((g) => g.p95Ms)),
    };
  }
  return summary;
}

async function buildResult(
  build: BuildSpec,
  startup: number[],
  idleRss: number[],
  idleCpu: number[],
  loads: LoadResult[],
): Promise<BuildResult> {
  const cpuMs = loads.flatMap((l) => (l.cpuMs === null ? [] : [l.cpuMs]));
  const cpuUsPerRequest = loads.flatMap((l) =>
    l.cpuMs === null || l.requests === 0 ? [] : [(l.cpuMs * 1000) / l.requests],
  );
  return {
    label: build.label,
    command: build.command,
    binarySizeBytes: await fileSize(build),
    startupMs: startup.map((v) => round(v, 2)),
    idleRssKb: idleRss,
    idleCpuPercent: idleCpu.map((v) => round(v, 4)),
    load: loads,
    startup: stats(startup),
    idleRss: stats(idleRss),
    idleCpu: stats(idleCpu),
    loadPeakRssKb: stats(loads.map((l) => l.peakRssKb)),
    loadP50Ms: stats(loads.map((l) => l.p50Ms)),
    loadP95Ms: stats(loads.map((l) => l.p95Ms)),
    loadCpuMs: cpuMs.length ? stats(cpuMs) : null,
    loadCpuUsPerRequest: cpuUsPerRequest.length ? round(median(cpuUsPerRequest), 1) : null,
    loadFailures: loads.reduce((sum, l) => sum + l.failures, 0),
    groupsSummary: aggregateGroups(loads),
  };
}

function printResults(options: Options, result: BenchResult) {
  const summary = (values: Stats, digits = 2) =>
    `${round(values.median, digits)} [${round(values.min, digits)}–${round(values.max, digits)}]`;
  console.log(`\n${options.program} benchmark`);
  console.log(
    `host=${result.host.hostname} bun=${result.host.bunVersion} load=${loadavg()
      .map((v) => v.toFixed(1))
      .join("/")}`,
  );
  console.log(
    `| Build | Size MB | Startup ms (median [range]) | Idle RSS MB after ${options.idleSeconds}s | Idle CPU % over ${options.cpuSeconds}s | Peak RSS MB | p50 ms | p95 ms | CPU µs/request | failures |`,
  );
  console.log("|---|---|---|---|---|---|---|---|---|---|");
  for (const build of result.builds) {
    const sizeMb = build.binarySizeBytes ? (build.binarySizeBytes / 1e6).toFixed(1) : "n/a";
    const rss = {
      median: build.idleRss.median / 1024,
      min: build.idleRss.min / 1024,
      max: build.idleRss.max / 1024,
      values: build.idleRss.values,
    };
    const peak = {
      median: build.loadPeakRssKb.median / 1024,
      min: build.loadPeakRssKb.min / 1024,
      max: build.loadPeakRssKb.max / 1024,
      values: build.loadPeakRssKb.values,
    };
    console.log(
      `| ${build.label} | ${sizeMb} | ${summary(build.startup)} | ${summary(rss)} | ${summary(build.idleCpu, 3)} | ${summary(peak)} | ${summary(build.loadP50Ms, 3)} | ${summary(build.loadP95Ms, 3)} | ${build.loadCpuUsPerRequest ?? "n/a"} | ${build.loadFailures} |`,
    );
  }
  const kinds: [string, GroupSummary][] = [];
  for (const build of result.builds) {
    for (const [name, group] of Object.entries(build.groupsSummary)) {
      kinds.push([`| ${build.label} | ${name}`, group]);
    }
  }
  if (!kinds.length) return;
  console.log(
    "\nLatency by request kind (per-run percentiles; table shows median [range] across runs)",
  );
  console.log("| Build | Kind | requests | failures | p50 ms | p95 ms |");
  console.log("|---|---|---|---|---|---|");
  for (const [prefix, group] of kinds) {
    console.log(
      `${prefix} | ${group.requests} | ${group.failures} | ${summary(group.p50Ms, 3)} | ${summary(group.p95Ms, 3)} |`,
    );
  }
}

async function bench<InstanceT extends Instance>(
  options: Options,
  builds: BuildSpec[],
  driver: Driver<InstanceT>,
) {
  CURRENT_OPTIONS = options;
  const result: BenchResult = {
    program: options.program,
    host: {
      hostname: hostname(),
      platform: process.platform,
      arch: process.arch,
      bunVersion: process.versions.bun,
    },
    settings: {
      runs: options.runs,
      idleSeconds: options.idleSeconds,
      cpuSeconds: options.cpuSeconds,
      startupRuns: options.startupRuns,
      clients: options.clients,
      ...(options.program === "daemon"
        ? { lists: options.lists, burst: options.burst, rounds: options.rounds }
        : {}),
      ...(options.program === "daemon" ? {} : { requests: options.requests }),
    },
    loadAverage: { start: loadavg() },
    builds: [],
  };
  const instances = new Map<string, InstanceT[]>();
  try {
    await driver.setup?.();
    const startupByLabel = await measureStartup(options, builds, driver);
    result.loadAverage.afterStartup = loadavg();
    const idle = await measureIdle(options, builds, driver, instances, result.loadAverage);
    const loadsByLabel = await measureLoads(options, builds, driver, instances);
    result.loadAverage.afterLoad = loadavg();
    for (const build of builds) {
      const startup = startupByLabel.get(build.label)!;
      const idleRss = idle.idleRssByLabel.get(build.label)!;
      const idleCpu = idle.idleCpuByLabel.get(build.label)!;
      const loads = loadsByLabel.get(build.label)!;
      result.builds.push(await buildResult(build, startup, idleRss, idleCpu, loads));
    }
  } finally {
    for (const list of instances.values()) {
      for (const instance of list) await instance.stop();
    }
    await driver.teardown?.();
  }
  printResults(options, result);
  if (options.out) {
    await mkdir(path.dirname(path.resolve(options.out)), { recursive: true });
    await writeFile(options.out, JSON.stringify(result, null, 2));
    console.log(`\nJSON: ${options.out}`);
  }
  return result;
}

const options = parseArgs(process.argv.slice(2));
const spec = JSON.parse(await Bun.file(options.config).text()) as {
  builds: BuildSpec[];
};
if (!Array.isArray(spec.builds) || !spec.builds.length) usage();
if (options.program === "daemon") await bench(options, spec.builds, daemonDriver());
else if (options.program === "trustme") await bench(options, spec.builds, trustmeDriver());
else await bench(options, spec.builds, mcpSupervisorDriver());
