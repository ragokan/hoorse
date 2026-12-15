import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import { createArdiaTools } from "./tools";
import { parseTabList } from "./service";
import type { TrustmeToolsOptions } from "../settings/options";

interface FakeContext {
  ctx: Plugin.Context;
  author: string | undefined;
}

let root = "";
let agentDir = "";
let settingsFile = "";
let ardiaBinary = "";
let callsFile = "";

const fakeArdiaSource = (logPath: string) => `#!${process.execPath}
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
const log = (entry) => appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(entry) + "\\n");
if (args[0] === "windows") {
  log({ mode: "windows", args });
  process.exit(0);
}
if (args[0] === "browse") {
  log({ mode: "browse", args });
  process.exit(0);
}
if (args[0] !== "mcp") process.exit(1);
const namespace = args[args.indexOf("--namespace") + 1];
const session = args[args.indexOf("--session") + 1];
let buffer = "";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const handle = (message) => {
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake-ardia", version: "1" } } });
    return;
  }
  if (message.method === "notifications/initialized") return;
  if (message.method !== "tools/call") return;
  const tool = message.params.name;
  const input = message.params.arguments;
  log({ mode: "call", namespace, session, tool, command: input.command, args: input.args, stdin: input.stdin, full: input.full, maxOutput: input.maxOutput });
  if (tool !== "browser_act") {
    send({ jsonrpc: "2.0", id: message.id, result: { isError: true, content: [{ type: "text", text: "unknown tool" }] } });
    return;
  }
  const [command, ...rest] = [input.command, ...(input.args ?? [])];
  if (command === "open" && rest[0] === "about:blank") {
    send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "Opened about:blank" }] } });
    return;
  }
  if (command === "tab" && rest[0] === "list") {
    const text = [
      "\u2192 [t1] about:blank (opened by this session)",
      "  [t2] Owner tab",
      "  [t3] Another (opened by this session)",
    ].join("\\n");
    send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text }] } });
    return;
  }
  if (command === "screenshot" && rest.includes("--out")) {
    appendFileSync(rest[rest.indexOf("--out") + 1], Buffer.from([137, 80, 78, 71]));
    send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "Took screenshot" }] } });
    return;
  }
  if (command === "read" && rest[0] === "boom") {
    send({ jsonrpc: "2.0", id: message.id, result: { isError: true, content: [{ type: "text", text: "The page is closed" }] } });
    return;
  }
  if (command === "read") {
    send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "page text" }, { type: "image", data: "aGk=", mimeType: "image/png" }] } });
    return;
  }
  send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "fake " + command + ": " + rest.join(" ") }] } });
};
for await (const chunk of process.stdin) {
  buffer += Buffer.from(chunk).toString("utf8");
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (line) {
      try { handle(JSON.parse(line)); } catch {}
    }
    newline = buffer.indexOf("\\n");
  }
}
`;

async function readCalls(): Promise<Array<Record<string, unknown>>> {
  let text = "";
  try {
    text = await readFile(callsFile, "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function clearCalls() {
  await writeFile(callsFile, "");
}

function fakeContext(author: string | undefined): FakeContext {
  const state: FakeContext = { ctx: undefined as unknown as Plugin.Context, author };
  const ctx = {
    location: { directory: agentDir },
    options: {},
    session: {
      context: async () =>
        state.author === undefined
          ? [{ id: "msg_user", type: "user" }]
          : [{ id: "msg_user", type: "user", metadata: { trustme: { author: state.author } } }],
      get: async () => ({ id: "ses_test" }),
      hook: async () => ({ dispose: async () => undefined }),
    },
    permission: { assert: async () => undefined },
  };
  state.ctx = ctx as unknown as Plugin.Context;
  return state;
}

function toolContext(sessionID = "ses_test"): ToolContext {
  return {
    sessionID,
    agent: "trustme",
    messageID: "msg_1",
    id: "call_1",
    signal: new AbortController().signal,
  } as unknown as ToolContext;
}

function options(): TrustmeToolsOptions {
  return {
    root,
    browserPerson: "alex",
    ardiaBinary,
    ardiaHome: root,
    settingsFile,
  };
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "trustme-ardia-"));
  agentDir = join(root, "agents", "research-web");
  callsFile = join(root, "calls.jsonl");
  await mkdir(join(agentDir, "files"), { recursive: true });
  await writeFile(join(agentDir, "files", "cv.pdf"), "cv-content");
  settingsFile = join(root, "trustme-agents.json");
  await writeFile(settingsFile, JSON.stringify({ agents: { [agentDir]: { browser: true } } }), {
    mode: 0o600,
  });
  ardiaBinary = join(root, "ardia");
  await writeFile(ardiaBinary, fakeArdiaSource(callsFile), { mode: 0o700 });
  await chmod(ardiaBinary, 0o700);
  await writeFile(callsFile, "");
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

test("browser_act is refused unless the turn's author is the browser person", async () => {
  const denials: Array<[string | undefined, string]> = [
    ["sam", "only available in turns started by the browser's owner"],
    [undefined, "only available in turns started by the browser's owner"],
  ];
  for (const [author, error] of denials) {
    await clearCalls();
    const ardia = await createArdiaTools(fakeContext(author).ctx, options());
    const tool = ardia.tools[0]!;
    await expect(tool.execute({ command: "read" }, toolContext())).rejects.toThrow(error);
    expect(await readCalls()).toEqual([]);
    await ardia.close();
  }
  await clearCalls();
  const allowed = await createArdiaTools(fakeContext("alex").ctx, options());
  const result = await allowed.tools[0]!.execute({ command: "read" }, toolContext());
  const calls = await readCalls();
  expect(calls.filter((call) => call.mode === "call")).toMatchObject([
    { namespace: "trustme", tool: "browser_act", command: "open", args: ["about:blank"] },
    { namespace: "trustme", tool: "browser_act", command: "read", args: [] },
  ]);
  expect(result.content).toEqual([
    { type: "text", text: "page text" },
    { type: "file", uri: "data:image/png;base64,aGk=", mime: "image/png" },
  ]);
  await allowed.close();
});

test("browser_act is off for agents without browser on, and the policy refuses unsafe commands", async () => {
  const other = join(root, "agents", "mail-agent");
  await mkdir(other, { recursive: true });
  const original = agentDir;
  const saved = await readFile(settingsFile, "utf8");
  try {
    const state = fakeContext("alex");
    (state.ctx as unknown as { location: { directory: string } }).location.directory = other;
    const ardia = await createArdiaTools(state.ctx, options());
    await expect(ardia.tools[0]!.execute({ command: "read" }, toolContext())).rejects.toThrow(
      "The browser is off for this agent.",
    );
    await ardia.close();

    const on = await createArdiaTools(fakeContext("alex").ctx, options());
    await clearCalls();
    await expect(on.tools[0]!.execute({ command: "cdp" }, toolContext())).rejects.toThrow(
      "Raw DevTools",
    );
    await expect(
      on.tools[0]!.execute({ command: "eval", args: ["1", "--out", "/tmp/x"] }, toolContext()),
    ).rejects.toThrow("--out");
    await expect(
      on.tools[0]!.execute({ command: "fill", args: ["@e1", "--session", "x"] }, toolContext()),
    ).rejects.toThrow("--session");
    expect((await readCalls()).filter((call) => call.mode === "call")).toEqual([]);
    await on.close();
  } finally {
    expect(agentDir).toBe(original);
    await writeFile(settingsFile, saved, { mode: 0o600 });
  }
});

test("each session opens its own background tab, and tab switching is limited to its own tabs", async () => {
  await clearCalls();
  const ardia = await createArdiaTools(fakeContext("alex").ctx, options());
  const tool = ardia.tools[0]!;
  const first = await tool.execute(
    { command: "open", args: ["https://example.test/jobs"] },
    toolContext(),
  );
  expect(first.content).toEqual([{ type: "text", text: "fake open: https://example.test/jobs" }]);
  let calls = await readCalls();
  expect(calls.filter((call) => call.mode === "call").map((call) => call.command)).toEqual([
    "open",
    "open",
  ]);
  expect(calls.find((call) => call.mode === "call")).toMatchObject({ args: ["about:blank"] });

  await clearCalls();
  const own = await tool.execute({ command: "tab", args: ["t1"] }, toolContext());
  expect(own.content).toEqual([{ type: "text", text: "fake tab: t1" }]);
  calls = await readCalls();
  expect(
    calls.filter((call) => call.mode === "call").map((call) => [call.command, call.args]),
  ).toEqual([
    ["tab", ["list"]],
    ["tab", ["t1"]],
  ]);

  await clearCalls();
  await expect(tool.execute({ command: "tab", args: ["t2"] }, toolContext())).rejects.toThrow(
    "Switch only to tabs this session opened",
  );
  calls = await readCalls();
  const sent = calls.filter((call) => call.mode === "call").map((call) => call.command);
  expect(sent).toEqual(["tab"]);
  await ardia.close();
});

test("a batch goes through as JSON lines, and command errors are reported", async () => {
  await clearCalls();
  const ardia = await createArdiaTools(fakeContext("alex").ctx, options());
  const tool = ardia.tools[0]!;
  const batched = await tool.execute(
    { command: "batch", stdin: "fill @e4 'Alex Example'\nclick @e9" },
    toolContext(),
  );
  expect(batched.content).toEqual([{ type: "text", text: "fake batch: " }]);
  const calls = (await readCalls()).filter((call) => call.mode === "call");
  const batch = calls.at(-1);
  expect(batch).toMatchObject({
    command: "batch",
    stdin: '["fill","@e4","Alex Example"]\n["click","@e9"]\n',
  });
  await expect(tool.execute({ command: "read", args: ["boom"] }, toolContext())).rejects.toThrow(
    "The page is closed",
  );
  await ardia.close();
});

test("screenshots save into the agent folder, uploads become private copies", async () => {
  await clearCalls();
  const ardia = await createArdiaTools(fakeContext("alex").ctx, options());
  const tool = ardia.tools[0]!;
  const shot = await tool.execute(
    { command: "screenshot", args: ["files/page.png"] },
    toolContext(),
  );
  expect(shot.content).toEqual([
    { type: "text", text: "Took screenshot\nSaved files/page.png in your folder." },
  ]);
  expect(await readFile(join(agentDir, "files", "page.png"))).toEqual(
    Buffer.from([137, 80, 78, 71]),
  );
  const upload = await tool.execute(
    { command: "upload", args: ["@e1", "files/cv.pdf"] },
    toolContext(),
  );
  expect(upload.content).toEqual([{ type: "text", text: "fake upload: @e1 files/cv.pdf" }]);
  const last = (await readCalls()).findLast((call) => call.mode === "call")!;
  const sentPath = String((last.args as string[]).at(-1));
  expect(sentPath).not.toContain("files/cv.pdf");
  expect(await readFile(sentPath, "utf8")).toBe("cv-content");
  await ardia.close();
});

test("the session's tab parser only trusts lines that mark a tab as its own", () => {
  const tabs = parseTabList(
    [
      "\u2192 [t1] about:blank (opened by this session)",
      "  [t2] Owner tab (opened by this session)",
      "  [t2] Owner tab",
      "  [t3] Title (opened by this session; in use by session other)",
    ].join("\n"),
  );
  expect(tabs.get("t1")).toEqual({ own: true, current: true });
  expect(tabs.get("t2")).toEqual({ own: false, current: false });
  expect(tabs.get("t3")).toEqual({ own: true, current: false });
});
