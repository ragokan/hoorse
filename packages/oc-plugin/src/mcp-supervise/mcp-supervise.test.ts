import { afterEach, expect, test } from "bun:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

const supervisor = path.join(import.meta.dir, "mcp-supervise.ts");
const fixture = path.join(import.meta.dir, "fixtures/flaky-server.ts");
const bun = [process.execPath, "--no-env-file", "--config=/dev/null"];
interface Reply {
  id?: unknown;
  method?: string;
  result?: { content?: { text: string }[]; serverInfo?: { name: string } };
  error?: { message: string };
}
interface Receipt {
  pid: number;
  event: string;
  method?: string;
  id?: unknown;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(check: () => boolean, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

function supervise() {
  const dir = mkdtempSync(path.join(tmpdir(), "mcp-supervise-"));
  const files = { log: path.join(dir, "fixture.jsonl"), refuse: path.join(dir, "refuse") };
  const proc: ChildProcessWithoutNullStreams = spawn(
    bun[0]!,
    [...bun.slice(1), supervisor, ...bun, fixture],
    {
      env: {
        ...process.env,
        MCP_FIXTURE_LOG: files.log,
        MCP_FIXTURE_REFUSE: files.refuse,
        MCP_SUPERVISE_MIN_DELAY_MS: "50",
        MCP_SUPERVISE_MAX_DELAY_MS: "200",
        MCP_SUPERVISE_FAIL_FAST_MS: "1000",
      },
    },
  );
  cleanups.push(() => {
    proc.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });
  let stderr = "";
  proc.stderr.on("data", (chunk) => (stderr += chunk));
  const waiters = new Map<unknown, (reply: Reply) => void>();
  const notifications: string[] = [];
  const duplicates: unknown[] = [];
  let exit: number | null | undefined;
  proc.on("exit", (code) => (exit = code));
  createInterface({ input: proc.stdout }).on("line", (line) => {
    const reply: Reply = JSON.parse(line);
    if (reply.method) return void notifications.push(reply.method);
    const waiter = waiters.get(reply.id);
    if (!waiter) return void duplicates.push(reply.id);
    waiters.delete(reply.id);
    waiter(reply);
  });
  const send = (message: object) =>
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const request = (id: number, method: string, params: object) =>
    new Promise<Reply>((resolve) => {
      waiters.set(id, resolve);
      send({ id, method, params });
    });
  const call = (id: number, name: string) => request(id, "tools/call", { name, arguments: {} });
  const receipts = (): Receipt[] =>
    readFileSync(files.log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  async function connect() {
    const reply = await request(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(reply.result?.serverInfo?.name).toBe("flaky-fixture");
    send({ method: "notifications/initialized" });
  }
  return {
    proc,
    files,
    notifications,
    duplicates,
    call,
    connect,
    receipts,
    stderr: () => stderr,
    exit: () => exit,
  };
}

const text = (reply: Reply) => reply.result?.content?.[0]?.text;

test("a server exit fails its unanswered calls once and the restarted server takes the next ones", async () => {
  const client = supervise();
  await client.connect();
  const first = text(await client.call(2, "echo"));
  expect(first).toMatch(/^\d+$/);

  const hung = client.call(3, "hang");
  const crash = await client.call(4, "crash");
  expect(crash.error?.message).toContain("exited with code 1 before answering");
  expect((await hung).error?.message).toContain("exited with code 1 before answering");

  // Sent while the server is restarting: held, then answered by the new server.
  const held = text(await client.call(5, "echo"));
  expect(held).toMatch(/^\d+$/);
  expect(held).not.toBe(first);
  expect(client.notifications).toEqual(["notifications/tools/list_changed"]);

  const receipts = client.receipts();
  const restarted = receipts.filter((r) => r.pid === Number(held) && r.event === "receive");
  expect(restarted.map((r) => `${r.method}:${r.id}`)).toEqual([
    "initialize:mcp-supervise-init-2",
    "notifications/initialized:null",
    "tools/call:5",
  ]);
  const calls = receipts.filter((r) => r.method === "tools/call").map((r) => r.id);
  expect(calls).toEqual([2, 3, 4, 5]);
  expect(client.duplicates).toEqual([]);
  expect(client.exit()).toBeUndefined();
  expect(client.stderr()).toContain("[mcp-supervise] server restarted (generation 2)");
});

test("while the server stays down, calls fail fast; it is reconnected once the server starts again", async () => {
  const client = supervise();
  await client.connect();
  writeFileSync(client.files.refuse, "");
  expect((await client.call(2, "crash")).error?.message).toContain("restarting it");

  await until(() => client.stderr().includes("failing requests until it is back"));
  const started = Date.now();
  expect((await client.call(3, "echo")).error?.message).toContain("is unavailable");
  expect(Date.now() - started).toBeLessThan(500);

  rmSync(client.files.refuse);
  await until(() => client.notifications.length === 1);
  expect(text(await client.call(4, "echo"))).toMatch(/^\d+$/);
  expect(
    client
      .receipts()
      .filter((r) => r.method === "tools/call")
      .map((r) => r.id),
  ).toEqual([2, 4]);
  expect(client.duplicates).toEqual([]);
});

test.each(["stdin", "SIGTERM"] as const)("%s stops the server and the supervisor", async (how) => {
  const client = supervise();
  await client.connect();
  const pid = Number(text(await client.call(2, "echo")));
  if (how === "stdin") client.proc.stdin.end();
  else client.proc.kill("SIGTERM");
  await until(() => client.exit() !== undefined);
  await until(() => !alive(pid));
  const restarts = client.receipts().filter((r) => r.event === "start");
  expect(restarts).toHaveLength(1);
});
