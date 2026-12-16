// Keeps a stdio MCP server's connection open across server restarts (README.md, MCP supervisor).
// Run it with `bun --no-env-file --config=/dev/null` so the client's folder adds no .env or preload.

type Id = string | number;
interface Message {
  id?: unknown;
  method?: unknown;
  result?: unknown;
  error?: unknown;
}
type Child = Bun.Subprocess<"pipe", "pipe", "inherit">;
interface Server {
  /** Undefined only when the command could not be spawned. */
  proc: Child | undefined;
  generation: number;
  state: "replaying" | "ready";
  serverRequests: Set<string>;
  replayId: string | undefined;
  readyAt: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}
interface Status {
  code: number | null;
  signal: NodeJS.Signals | number | null;
  error?: NodeJS.ErrnoException;
}

const decoder = new TextDecoder();
function readLines(
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void,
): Promise<void> {
  const reader = stream.getReader();
  let buffered = "";
  return (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffered += decoder.decode(value, { stream: true });
        let newline = buffered.indexOf("\n");
        while (newline !== -1) {
          let line = buffered.slice(0, newline);
          if (line.endsWith("\r")) line = line.slice(0, -1);
          buffered = buffered.slice(newline + 1);
          onLine(line);
          newline = buffered.indexOf("\n");
        }
      }
      buffered += decoder.decode();
      if (buffered) onLine(buffered.endsWith("\r") ? buffered.slice(0, -1) : buffered);
    } finally {
      reader.releaseLock();
    }
  })();
}

const argv = process.argv.slice(2);
if (argv[0] === "--") argv.shift();
const [first, ...args] = argv;
if (!first) {
  process.stderr.write("usage: mcp-supervise [--] <command> [args...]\n");
  process.exit(2);
}
const command: string = first;

function ms(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
const MIN_DELAY = ms("MCP_SUPERVISE_MIN_DELAY_MS", 250);
const MAX_DELAY = ms("MCP_SUPERVISE_MAX_DELAY_MS", 10_000);
const FAIL_FAST = ms("MCP_SUPERVISE_FAIL_FAST_MS", 15_000);
const INIT_TIMEOUT = ms("MCP_SUPERVISE_INIT_TIMEOUT_MS", 30_000);
// A server that stayed up this long restarts without the accumulated backoff.
const STABLE = 30_000;
const UNAVAILABLE = "MCP server is unavailable; mcp-supervise keeps restarting it, retry later";

const log = (text: string) => process.stderr.write(`[mcp-supervise] ${text}\n`);
const isId = (id: unknown): id is Id => typeof id === "string" || typeof id === "number";
const key = (id: Id) => `${typeof id}:${id}`;
const isRequest = (m: Message): m is Message & { id: Id; method: string } =>
  typeof m.method === "string" && isId(m.id);
const isResponse = (m: Message): m is Message & { id: Id } =>
  m.method === undefined && isId(m.id) && ("result" in m || "error" in m);
const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
function parse(line: string): Message[] {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return [];
  }
  return (Array.isArray(value) ? value : [value]).filter(
    (item): item is Message => typeof item === "object" && item !== null && !Array.isArray(item),
  );
}

let initialize: (Message & { id: Id; method: string }) | undefined;
let initialized: Message | undefined;
let capabilities: unknown; // the server's, from its latest initialize result
// Requests written to the server it has not answered. Queued ones are not here, so none fails twice.
const pending = new Map<string, Id>();
let server: Server | undefined;
let generation = 0;
let queue: string[] = []; // client lines held until a restarted server is ready
let delay = MIN_DELAY;
let restartTimer: ReturnType<typeof setTimeout> | undefined;
let failFastTimer: ReturnType<typeof setTimeout> | undefined;
let failFast = false;
let closing = false;

const toClient = (message: string | object) =>
  process.stdout.write(`${typeof message === "string" ? message : JSON.stringify(message)}\n`);
// EPIPE once the server is gone: its exit handles the rest.
const write = async ({ proc }: Server, line: string) => {
  try {
    await Promise.all([proc?.stdin.write(`${line}\n`), proc?.stdin.flush()]);
  } catch {}
};
const fail = (id: Id, message: string) =>
  toClient({ jsonrpc: "2.0", id, error: { code: -32000, message } });

function deliver(target: Server, line: string) {
  for (const m of parse(line)) if (isRequest(m)) pending.set(key(m.id), m.id);
  write(target, line);
}

function rejectQueued() {
  const keep: string[] = [];
  for (const line of queue) {
    const requests = parse(line).filter(isRequest);
    if (!requests.length) keep.push(line);
    for (const request of requests) fail(request.id, UNAVAILABLE);
  }
  queue = keep;
}

function fromClient(line: string) {
  if (!line.trim()) return;
  const messages = parse(line);
  for (const m of messages) {
    if (m.method === "initialize" && isRequest(m)) initialize = m;
    else if (m.method === "notifications/initialized") initialized = m;
  }
  // A reply to a request from a server that has since exited means nothing to its successor.
  const [only] = messages;
  if (messages.length === 1 && only && isResponse(only)) {
    if (server?.state === "ready" && server.serverRequests.delete(key(only.id)))
      write(server, line);
    return;
  }
  if (server?.state === "ready") return deliver(server, line);
  const requests = messages.filter(isRequest);
  if (failFast && !server && requests.length) {
    for (const request of requests) fail(request.id, UNAVAILABLE);
    return;
  }
  queue.push(line);
}

function fromServer(current: Server, line: string) {
  if (current !== server) return;
  const messages = parse(line);
  const [only] = messages;
  if (messages.length === 1 && only) {
    if (current.state === "replaying" && isResponse(only) && only.id === current.replayId) {
      clearTimeout(current.timer);
      if (only.error !== undefined) {
        log(`restarted server rejected initialize: ${JSON.stringify(only.error)}`);
        current.proc?.kill("SIGTERM");
        return;
      }
      capabilities = field(only.result, "capabilities");
      if (initialized) write(current, JSON.stringify(initialized));
      ready(current, true);
      return;
    }
    if (isResponse(only)) {
      pending.delete(key(only.id));
      if (only.id === initialize?.id && only.result !== undefined)
        capabilities = field(only.result, "capabilities");
    } else if (isRequest(only)) current.serverRequests.add(key(only.id));
  }
  toClient(line);
}

function ready(current: Server, restarted: boolean) {
  current.state = "ready";
  current.readyAt = Date.now();
  clearTimeout(failFastTimer);
  failFastTimer = undefined;
  failFast = false;
  const lines = queue;
  queue = [];
  for (const line of lines) deliver(current, line);
  if (!restarted) return;
  log(`server restarted (generation ${current.generation})`);
  for (const kind of ["tools", "prompts", "resources"])
    if (field(field(capabilities, kind), "listChanged") === true)
      toClient({ jsonrpc: "2.0", method: `notifications/${kind}/list_changed` });
}

function goFailFast() {
  failFastTimer = undefined;
  failFast = true;
  log(`server unavailable for ${FAIL_FAST} ms; failing requests until it is back`);
  if (server?.state !== "ready") rejectQueued();
}

/**
 * Reads everything the server wrote before treating it as gone, so late replies still count. Its
 * exit ends the wait for stdout after a second: a grandchild may still hold the pipe open.
 */
function listen(current: Server, proc: Child) {
  const eof = readLines(proc.stdout, (line) => fromServer(current, line)).catch(() => {});
  const drained = Promise.race([eof, proc.exited.then(() => Bun.sleep(1000))]);
  void Promise.all([proc.exited, drained]).then(() =>
    exited(current, { code: proc.exitCode, signal: proc.signalCode }),
  );
}

function start() {
  restartTimer = undefined;
  const current: Server = {
    proc: undefined,
    generation: ++generation,
    state: "ready",
    serverRequests: new Set(),
    replayId: undefined,
    readyAt: 0,
    timer: undefined,
  };
  server = current;

  try {
    current.proc = Bun.spawn([command, ...args], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    });
  } catch (error) {
    // Bun throws at once where Node reported the same error on the next tick.
    queueMicrotask(() =>
      exited(current, { code: null, signal: null, error: error as NodeJS.ErrnoException }),
    );
  }
  if (current.proc) listen(current, current.proc);

  if (current.generation === 1 || !initialize) return ready(current, false);
  if (pending.has(key(initialize.id))) {
    // The client's own initialize was never answered: resend it unchanged.
    deliver(current, JSON.stringify(initialize));
    return ready(current, false);
  }
  current.state = "replaying";
  current.replayId = `mcp-supervise-init-${current.generation}`;
  write(current, JSON.stringify({ ...initialize, id: current.replayId }));
  current.timer = setTimeout(() => {
    log(`restarted server did not answer initialize within ${INIT_TIMEOUT} ms`);
    current.proc?.kill("SIGTERM");
  }, INIT_TIMEOUT);
}

function exited(current: Server, { code, signal, error }: Status) {
  if (current !== server) return;
  clearTimeout(current.timer);
  server = undefined;
  if (closing) process.exit(code ?? 0);
  let reason = `exited with code ${code}`;
  if (signal) reason = `exited with signal ${signal}`;
  if (error) reason = `could not start (${error.code ?? error.message})`;
  if (current.readyAt && Date.now() - current.readyAt >= STABLE) delay = MIN_DELAY;
  for (const [k, id] of pending) {
    if (initialize && k === key(initialize.id)) continue;
    pending.delete(k);
    fail(
      id,
      `MCP server ${reason} before answering; mcp-supervise is restarting it, retry the request`,
    );
  }
  if (failFast) rejectQueued();
  else failFastTimer ??= setTimeout(goFailFast, FAIL_FAST);
  log(`server ${reason}; restarting in ${delay} ms`);
  restartTimer = setTimeout(start, delay);
  delay = Math.min(delay * 2, MAX_DELAY);
}

function shutdown(signal?: NodeJS.Signals) {
  if (closing) return;
  closing = true;
  clearTimeout(restartTimer);
  clearTimeout(failFastTimer);
  if (!server) process.exit(0);
  if (signal) server.proc?.kill(signal);
  else server.proc?.stdin.end();
  setTimeout(() => server?.proc?.kill("SIGKILL"), 5000).unref();
  setTimeout(() => process.exit(0), signal ? 3000 : 6000);
}

process.stdout.on("error", () => shutdown("SIGTERM"));
for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
  process.on(name, () => shutdown(name === "SIGHUP" ? "SIGTERM" : name));
void readLines(Bun.stdin.stream(), fromClient)
  .catch(() => {})
  .then(() => shutdown());
start();
