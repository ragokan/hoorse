import { expect, test, vi } from "bun:test";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";
import { access, chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  awaitLocationActivation,
  openCodeClient,
  signalGroup,
  startOpenCode,
  startOpenCodePair,
} from "./opencode.js";
import { startFakeModel } from "./opencode-model.js";
import { testOpenCodeVersion } from "./opencode-binary.js";
import { waitFor } from "./bun.js";
import { cacheRoot as sharedCache } from "../scripts/cache-root";

/** `promise`, or a failure naming `what` if it has not settled within five seconds. */
async function within<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${what}`)), 5_000);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

test("group cleanup tolerates EPERM only after every member exited", async () => {
  const child = spawn("/bin/sh", ["-c", "exit 0"], { detached: true, stdio: "ignore" });
  await new Promise<void>((resolve) => child.once("close", () => resolve()));
  const kill = vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error("group already exited"), { code: "EPERM" });
  });
  try {
    expect(() => signalGroup(child.pid!, "SIGKILL")).not.toThrow();
  } finally {
    kill.mockRestore();
  }
});

test("group cleanup waits out a member that is still exiting", async () => {
  // macOS answers EPERM while the last members of a group are exiting; the group is gone a moment later.
  const child = spawn("/bin/sh", ["-c", "sleep 0.4"], { detached: true, stdio: "ignore" });
  await new Promise<void>((resolve) => child.once("spawn", resolve));
  const kill = vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error("group still exiting"), { code: "EPERM" });
  });
  try {
    expect(() => signalGroup(child.pid!, "SIGKILL")).not.toThrow();
  } finally {
    kill.mockRestore();
  }
});

test("group cleanup preserves EPERM for a live group", async () => {
  const child = spawn("/bin/sleep", ["30"], { detached: true, stdio: "ignore" });
  await new Promise<void>((resolve) => child.once("spawn", resolve));
  const kill = vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error("live group denied"), { code: "EPERM" });
  });
  try {
    expect(() => signalGroup(child.pid!, "SIGKILL")).toThrow("live group denied");
  } finally {
    kill.mockRestore();
    signalGroup(child.pid!, "SIGKILL");
    await new Promise<void>((resolve) => child.once("close", () => resolve()));
  }
});

test("the fixture client sends no POST over a connection the server may be closing", async () => {
  // OpenCode closes a connection 60 s after its last response; under load that close can cross the
  // next request on the pooled connection. This server makes the cross certain: it answers the
  // first request on a connection and closes the connection when another arrives.
  let connections = 0;
  const server = createServer((socket) => {
    connections++;
    let served = 0;
    socket.on("data", () => {
      if (served++ === 0) socket.write("HTTP/1.1 204 No Content\r\nConnection: keep-alive\r\n\r\n");
      else socket.destroy();
    });
    socket.on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (address === null || typeof address === "string")
      throw new Error("the fixture server is not listening on a port");
    const { port } = address;
    const client = openCodeClient(`http://127.0.0.1:${port}`, {});
    for (let index = 0; index < 3; index++)
      await client.experimental.session.wait({ sessionID: "ses_db5ae061cffet8SqbOPfgILa0C" });
    expect(connections).toBe(3);
  } finally {
    server.close();
  }
});

test("starts an isolated pinned OpenCode and removes its process and files on stop", async () => {
  const service = await startOpenCode();
  try {
    const info = await service.client.server.info();
    expect(info.version).toBe(testOpenCodeVersion());
    const cached = process.env.HOORSE_TEST_OPENCODE_CACHE ?? join(sharedCache(), "opencode");
    const cachedBinary = join(
      cached,
      testOpenCodeVersion(),
      `${process.platform}-${process.arch}`,
      "opencode",
    );
    // The cache holds the download, or beside it the host's own AOT build of the version (docs/testing.md#tested-binary-cache).
    expect(
      process.env.HOORSE_TEST_OPENCODE_BIN
        ? [process.env.HOORSE_TEST_OPENCODE_BIN]
        : [cachedBinary, `${cachedBinary}-aot`],
    ).toContain(service.binary);
    expect(new URL(service.url).hostname).toBe("127.0.0.1");
    expect(new URL(service.url).port).not.toBe("49374");
    expect((await fetch(`${service.url}/api/server`)).status).toBe(401);
  } finally {
    await service.stop();
  }
  expect(() => process.kill(service.pid, 0)).toThrow();
  expect(
    await access(service.root).then(
      () => true,
      () => false,
    ),
  ).toBe(false);
  await service.stop();
}, 30_000);

test("the tested native catalog honors 1000-row limits and fills every nonfinal page", async () => {
  const service = await startOpenCode();
  try {
    const ids = new Set<string>();
    for (let batch = 0; batch < 101; batch++)
      for (const session of await Promise.all(
        Array.from({ length: batch === 100 ? 5 : 10 }, () =>
          service.client.session.create({ location: { directory: service.directory } }),
        ),
      ))
        ids.add(session.id);
    const first = await service.client.session.list({ limit: 1000, order: "asc" });
    expect(first.data).toHaveLength(1000);
    expect(first.cursor.next).toBeString();
    const second = await service.client.session.list({
      limit: 1000,
      cursor: first.cursor.next!,
    });
    expect(second.data).toHaveLength(5);
    const exhausted = await service.client.session.list({
      limit: 1000,
      cursor: second.cursor.next!,
    });
    expect(exhausted.data).toHaveLength(0);
    expect(new Set([...first.data, ...second.data].map((session) => session.id))).toEqual(ids);
    let cursor: string | undefined;
    const paged = new Set<string>();
    do {
      const page = await service.client.session.list({
        limit: 137,
        ...(cursor ? { cursor } : { order: "asc" as const }),
      });
      expect(page.data).toHaveLength(paged.size < 959 ? 137 : 46);
      for (const session of page.data) paged.add(session.id);
      cursor = page.data.length === 137 ? (page.cursor.next ?? undefined) : undefined;
    } while (cursor);
    expect(paged).toEqual(ids);
  } finally {
    await service.stop();
  }
}, 60_000);

test("terminal assistant/tools stay immutable and rewind/import expose fresh timestamps", async () => {
  const model = startFakeModel({
    turns: [
      {
        toolCalls: [
          {
            name: "todowrite",
            args: { todos: [{ content: "Retained task", status: "pending", priority: "medium" }] },
          },
        ],
      },
      { text: "First answer" },
      { text: "Second answer" },
    ],
  });
  const service = await startOpenCode({
    config: { ...model.config, experimental: { todo: true } },
  });
  try {
    const session = await service.client.session.create({
      location: { directory: service.directory },
    });
    await service.client.session.prompt({ sessionID: session.id, text: "Write one task" });
    await service.client.experimental.session.wait({ sessionID: session.id });
    const before = await service.client.session.context({ sessionID: session.id });
    const assistant = before.find((message) => message.type === "assistant");
    if (assistant?.type !== "assistant") throw new Error("No assistant");
    expect(assistant.time.completed).toBeNumber();
    expect(assistant.content).toContainEqual(
      expect.objectContaining({
        type: "tool",
        name: "todowrite",
        state: expect.objectContaining({ status: "completed" }),
      }),
    );
    await service.client.session.prompt({ sessionID: session.id, text: "Answer again" });
    await service.client.experimental.session.wait({ sessionID: session.id });
    expect(
      (await service.client.session.context({ sessionID: session.id })).find(
        (message) => message.id === assistant.id,
      ),
    ).toEqual(assistant);
    const after = await service.client.session.get({ sessionID: session.id });
    const lastUser = (await service.client.session.context({ sessionID: session.id })).findLast(
      (message) => message.type === "user",
    )!;
    await service.client.session.revert.stage({
      sessionID: session.id,
      messageID: lastUser.id,
      files: false,
    });
    const staged = await service.client.session.get({ sessionID: session.id });
    expect(staged.time.updated).toBeGreaterThan(after.time.updated);
    expect(staged.revert?.messageID).toBe(lastUser.id);
    await service.client.session.revert.clear({ sessionID: session.id });
    const cleared = await service.client.session.get({ sessionID: session.id });
    expect(cleared.time.updated).toBeGreaterThanOrEqual(staged.time.updated);
    expect(cleared.revert).toBeUndefined();
    const exported = await service.client.experimental.session.export({ sessionID: session.id });
    await service.client.session.remove({ sessionID: session.id });
    const importedAt = Date.now();
    const imported = await service.client.experimental.session.import({
      ...exported,
      location: { directory: service.directory },
    });
    expect(imported.time.created).toBe(exported.info.time.created);
    expect(imported.time.updated).toBeGreaterThanOrEqual(importedAt);
    expect(await service.client.session.context({ sessionID: imported.id })).toEqual(
      exported.messages,
    );
  } finally {
    await service.stop();
    await model.stop();
  }
}, 60_000);

test("managed mode registers only its isolated service and removes it on stop", async () => {
  const service = await startOpenCode({ managed: true });
  const registration = join(service.root, "state/opencode/service.json");
  try {
    const endpoint = await Service.discover({ file: registration });
    expect(endpoint).toBeDefined();
    if (endpoint === undefined) throw new Error("Missing isolated managed service");
    expect(endpoint.url).toBe(service.url);
    const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
    expect((await client.server.info()).pid).toBe(service.pid);
    expect((await fetch(`${service.url}/api/server`)).status).toBe(401);
  } finally {
    await service.stop();
  }
  expect(await Service.discover({ file: registration })).toBeUndefined();
}, 30_000);

test("loads the supplied config and a slow local plugin, and awaits its activation before reads", async () => {
  const root = await mkdtemp(join(tmpdir(), "opencode-plugin-"));
  const marker = join(root, "loaded");
  // The slow setup stands in for a cold Location on a loaded host. OpenCode's readiness wait gives up
  // after 5 s with ServiceUnavailableError; 2.2.7's plugin and integration routes don't wait.
  await writeFile(
    join(root, "server.mjs"),
    `import { writeFile } from "node:fs/promises";
export default { id: "hoorse-test-plugin", async setup() { await new Promise((resolve) => setTimeout(resolve, 5_500)); await writeFile(new URL("./loaded", import.meta.url), "loaded"); } };
`,
  );
  try {
    const service = await startOpenCode({
      config: {
        default_agent: "test-agent",
        agents: { "test-agent": { mode: "primary", system: "Isolated test agent" } },
      },
      plugins: [pathToFileURL(root).href],
    });
    try {
      const location = { directory: service.directory };
      await service.client.session.create({ location });
      await awaitLocationActivation(service);
      const agents = await service.client.agent.list({ location });
      expect(agents.data).toContainEqual(
        expect.objectContaining({ id: "test-agent", system: "Isolated test agent" }),
      );
      const plugins = await service.client.plugin.list({ location });
      expect(plugins.data).toContainEqual(
        expect.objectContaining({ id: "hoorse-test-plugin", state: { status: "active" } }),
      );
      expect(await Bun.file(marker).text()).toBe("loaded");
      const config = JSON.parse(
        await Bun.file(join(service.root, "config/opencode/opencode.json")).text(),
      );
      expect(config.update).toBe("disable");
      expect(config).not.toHaveProperty("experimental");
    } finally {
      await service.stop();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

const ask = (model: { url: string }, script = "scripted") =>
  fetch(`${model.url}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: script, messages: [] }),
  });

test("a fake model stops answering a runaway loop and keeps no more than its limit of requests", async () => {
  // A loop that keeps prompting the model (a retry or wake cycle in a suite whose last turn repeats)
  // kept every request, each with the whole conversation so far: a test process grew to 13.9 GB in
  // 30 seconds. The fake refuses past its limit, so the loop ends and the memory is bounded.
  const model = startFakeModel({ turns: [{ text: "again" }], repeatLast: true });
  try {
    const send = () =>
      fetch(`${model.url}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "scripted", messages: [] }),
      }).then(async (response) => ({ status: response.status, text: await response.text() }));
    const statuses: number[] = [];
    for (let sent = 0; sent < 2100; sent += 50)
      statuses.push(...(await Promise.all(Array.from({ length: 50 }, send))).map((r) => r.status));
    expect(statuses.filter((status) => status === 200)).toHaveLength(2000);
    expect(statuses.filter((status) => status === 400)).toHaveLength(100);
    expect(model.requests).toHaveLength(2000);
    // A shared service's next case starts from a fresh fake.
    model.reset();
    expect((await send()).status).toBe(200);
  } finally {
    await model.stop();
  }
}, 60_000);

test("a script runs out unless its last turn repeats", async () => {
  await using cleanup = new AsyncDisposableStack();
  const counted = startFakeModel({ turns: [{ text: "only turn" }] });
  cleanup.defer(() => counted.stop());
  const repeating = startFakeModel({ turns: [{ text: "only turn" }], repeatLast: true });
  cleanup.defer(() => repeating.stop());
  expect((await ask(counted)).status).toBe(200);
  const exhausted = await ask(counted);
  expect(exhausted.status).toBe(400);
  expect(await exhausted.text()).toContain("Fake model script exhausted");
  for (let request = 0; request < 3; request++) {
    const answered = await ask(repeating);
    expect(answered.status).toBe(200);
    expect(await answered.text()).toContain("only turn");
  }
});

test("named browser-model gates release a finite response without consuming another turn", async () => {
  const model = startFakeModel({ turns: [{ text: "Released answer", gate: "finish" }] });
  try {
    let received = false;
    const response = ask(model).then((result) => {
      received = true;
      return result;
    });
    await waitFor(() => expect(model.requests).toHaveLength(1));
    expect(received).toBe(false);
    expect(() => model.releaseGate("unknown")).toThrow("Unknown fake model gate");
    model.releaseGate("finish");
    const body = await (await response).text();
    expect(body).toContain("Released answer");
    expect(body).toContain("[DONE]");
    expect(model.requests).toHaveLength(1);
  } finally {
    await model.stop();
  }
});

test("a paused model stream sends nothing past the pause until its gate is released", async () => {
  const model = startFakeModel({
    turns: [{ text: ["First half", " second half"], pauses: [{ after: 0, gate: "middle" }] }],
    scripts: { other: [{ text: ["Other one", " other two"] }] },
  });
  try {
    const response = await ask(model);
    expect(response.status).toBe(200);
    // Without the pause the stream never reports reaching it.
    await within(model.pauseReached("middle"), "the stream reaches its pause");
    // A whole request to the same model runs while the stream is held. A stream that only yields at
    // its pause, for anything shorter than that request, sends its next delta first.
    expect(await (await ask(model, "other")).text()).toContain("[DONE]");
    model.releaseGate("middle");
    const body = await response.text();
    expect(body).toContain("First half");
    expect(body).toContain("second half");
    expect(body).toContain("[DONE]");
    expect(model.events).toEqual([
      { type: "delta", model: "scripted", turn: 0, index: 0 },
      { type: "delta", model: "other", turn: 0, index: 0 },
      { type: "delta", model: "other", turn: 0, index: 1 },
      { type: "release", gate: "middle" },
      { type: "delta", model: "scripted", turn: 0, index: 1 },
    ]);
    expect(model.requests).toHaveLength(2);
  } finally {
    await model.stop();
  }
});

test("a fake model rejects a pause past its turn's last delta, and an unknown pause", async () => {
  // Reasoning, text and the tool calls are three deltas: a pause after the last one still holds.
  const model = startFakeModel({
    turns: [
      {
        reasoning: ["Think"],
        text: ["Answer"],
        toolCalls: [{ name: "read", args: { path: "a.txt" } }],
        pauses: [{ after: 2, gate: "last" }],
      },
    ],
  });
  try {
    expect(() => model.pauseReached("unknown")).toThrow("Unknown fake model pause: unknown");
  } finally {
    await model.stop();
  }
  expect(() =>
    startFakeModel({
      turns: [{ text: ["Only"] }],
      scripts: { late: [{ text: ["One", " two"], pauses: [{ after: 2, gate: "too-late" }] }] },
    }),
  ).toThrow(
    'Fake model pause "too-late" (late turn 0) comes after delta 2, but the turn streams 2 deltas',
  );
});

test("a paused model stream ends when its request is cancelled", async () => {
  const model = startFakeModel({
    turns: [{ text: ["Held", " never sent"], pauses: [{ after: 0, gate: "held" }] }],
  });
  try {
    const cancel = new AbortController();
    const response = await fetch(`${model.url}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "scripted", stream: true, messages: [] }),
      signal: cancel.signal,
    });
    expect(response.status).toBe(200);
    await within(model.pauseReached("held"), "the stream reaches its pause");
    expect(model.activeStreams).toBe(1);
    cancel.abort();
    await waitFor(() => expect(model.activeStreams).toBe(0));
  } finally {
    await model.stop();
  }
});

test("answers auxiliary summary requests separately from a primary script", async () => {
  await using cleanup = new AsyncDisposableStack();
  const model = startFakeModel({ turns: [{ text: "Primary answer" }] });
  cleanup.defer(() => model.stop());
  const service = await startOpenCode({ config: model.config });
  try {
    // The standalone generate API uses the global config directory, not the project's Location.
    await awaitLocationActivation({
      client: service.client,
      directory: join(service.root, "config/opencode"),
    });
    const summary = await service.client.experimental.generate.text({
      prompt: "Summarize this",
      model: { id: "summary", providerID: "hoorse-test" },
    });
    expect(summary.text).toBe("Scripted session summary");
    const session = await service.client.session.create({
      location: { directory: service.directory },
    });
    await service.client.session.prompt({ sessionID: session.id, text: "Primary turn" });
    await service.client.experimental.session.wait(
      { sessionID: session.id },
      { signal: AbortSignal.timeout(10_000) },
    );
    const messages = await service.client.session.context({ sessionID: session.id });
    const parts = messages.flatMap((message) =>
      message.type === "assistant" ? message.content : [],
    );
    expect(parts).toContainEqual({ type: "text", text: "Primary answer" });
  } finally {
    await service.stop();
  }
}, 30_000);

test("scripts the native subagent tool with a separate child model script", async () => {
  await using cleanup = new AsyncDisposableStack();
  const childReply = Promise.withResolvers<void>();
  const model = startFakeModel({
    turns: [
      {
        toolCalls: [
          {
            name: "subagent",
            args: {
              agent: "scripted-child",
              description: "Run child test",
              prompt: "Child prompt",
            },
          },
        ],
      },
      { text: "Parent finished" },
      { text: "Parent acknowledged child" },
    ],
    scripts: { child: [{ text: "Child finished", responseGate: childReply.promise }] },
  });
  cleanup.defer(() => model.stop());
  const config = {
    ...model.config,
    agents: {
      ...model.config.agents,
      "scripted-child": { model: "hoorse-test/child", mode: "subagent" as const },
    },
  };
  const service = await startOpenCode({ config });
  try {
    const session = await service.client.session.create({
      location: { directory: service.directory },
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    });
    await service.client.session.prompt({ sessionID: session.id, text: "Delegate" });
    await service.client.experimental.session.wait(
      { sessionID: session.id },
      { signal: AbortSignal.timeout(10_000) },
    );
    const messages = await service.client.session.context({ sessionID: session.id });
    const parts = messages.flatMap((message) =>
      message.type === "assistant" ? message.content : [],
    );
    expect(parts).toContainEqual(
      expect.objectContaining({
        type: "tool",
        name: "subagent",
        state: expect.objectContaining({ status: "completed" }),
      }),
    );
    expect(parts).toContainEqual({ type: "text", text: "Parent finished" });
    const sessions = await service.client.session.list();
    const child = sessions.data.find((entry) => entry.parentID === session.id);
    expect(child?.agent).toBe("scripted-child");
    childReply.resolve();
    await service.client.experimental.session.wait(
      { sessionID: child!.id },
      { signal: AbortSignal.timeout(10_000) },
    );
    await waitFor(
      async () => {
        const history = await service.client.session.context({ sessionID: session.id });
        expect(
          history.flatMap((message) => (message.type === "assistant" ? message.content : [])),
        ).toContainEqual({ type: "text", text: "Parent acknowledged child" });
        expect((await service.client.session.active())[session.id]).toBeUndefined();
        expect((await service.client.session.get({ sessionID: session.id })).outcome).toBe(
          "succeeded",
        );
      },
      { timeout: 10_000 },
    );
    expect(
      model.requests.filter(
        (request) => request.kind === "primary" && request.model === "scripted",
      ),
    ).toHaveLength(3);
    const childMessages = await service.client.session.context({ sessionID: child!.id });
    const childParts = childMessages.flatMap((message) =>
      message.type === "assistant" ? message.content : [],
    );
    expect(childParts).toContainEqual({ type: "text", text: "Child finished" });
  } finally {
    childReply.resolve();
    await service.stop();
  }
}, 30_000);

test("compacts deterministically with background compaction enabled without consuming primary turns", async () => {
  await using cleanup = new AsyncDisposableStack();
  const model = startFakeModel({
    turns: [{ text: "Before compaction" }, { text: "After compaction" }],
  });
  cleanup.defer(() => model.stop());
  const service = await startOpenCode({ config: model.config });
  try {
    const session = await service.client.session.create({
      location: { directory: service.directory },
    });
    await service.client.session.prompt({ sessionID: session.id, text: "Remember this" });
    await service.client.experimental.session.wait(
      { sessionID: session.id },
      { signal: AbortSignal.timeout(10_000) },
    );
    await service.client.session.compact({ sessionID: session.id });
    await service.client.experimental.session.wait(
      { sessionID: session.id },
      { signal: AbortSignal.timeout(10_000) },
    );
    const compacted = await service.client.session.context({ sessionID: session.id });
    expect(compacted).toContainEqual(
      expect.objectContaining({
        type: "compaction",
        status: "completed",
        summary:
          "## Objective\n- Scripted compaction summary\n\n## Next Move\n- Continue the scripted test.",
      }),
    );
    await service.client.session.prompt({ sessionID: session.id, text: "Continue" });
    await service.client.experimental.session.wait(
      { sessionID: session.id },
      { signal: AbortSignal.timeout(10_000) },
    );
    const messages = await service.client.session.context({ sessionID: session.id });
    const parts = messages.flatMap((message) =>
      message.type === "assistant" ? message.content : [],
    );
    expect(parts).toContainEqual({ type: "text", text: "After compaction" });
    expect(model.requests.filter((request) => request.kind === "compaction")).toHaveLength(1);
  } finally {
    await service.stop();
  }
}, 30_000);

test("automatically finishes a background summary without applying foreground compaction", async () => {
  await using cleanup = new AsyncDisposableStack();
  const model = startFakeModel({
    contextWindow: 100_000,
    // Well after the turn's last event, on a busy machine too: OpenCode drops a title stored beside another event.
    titleDelayMs: 1_000,
    turns: [{ text: "First" }, { text: "Near ceiling", inputTokens: 75_000 }],
  });
  cleanup.defer(() => model.stop());
  const service = await startOpenCode({ config: model.config });
  cleanup.defer(() => service.stop());
  const session = await service.client.session.create({
    location: { directory: service.directory },
  });
  await service.client.session.prompt({ sessionID: session.id, text: "First turn" });
  await service.client.experimental.session.wait(
    { sessionID: session.id },
    { signal: AbortSignal.timeout(10_000) },
  );
  await waitFor(
    async () =>
      expect((await service.client.session.get({ sessionID: session.id })).title).toBe(
        "Scripted session title",
      ),
    { timeout: 10_000 },
  );
  const before = (await service.client.session.get({ sessionID: session.id })).tokens.input;
  await service.client.session.prompt({ sessionID: session.id, text: "Second turn" });
  await service.client.experimental.session.wait(
    { sessionID: session.id },
    { signal: AbortSignal.timeout(10_000) },
  );
  await waitFor(
    () => expect(model.requests.filter((request) => request.kind === "compaction")).toHaveLength(1),
    { timeout: 5_000 },
  );
  await waitFor(
    async () => {
      const info = await service.client.session.get({ sessionID: session.id });
      expect(info.tokens.input).toBeGreaterThanOrEqual(before + 75_000 + 16);
    },
    { timeout: 5_000 },
  );
  expect(
    (await service.client.session.context({ sessionID: session.id })).filter(
      (message) => message.type === "compaction",
    ),
  ).toEqual([]);
  expect(model.requests.filter((request) => request.kind === "compaction")).toHaveLength(1);
}, 30_000);

test("cancels a running streamed turn, releases its fake stream and accepts the next turn", async () => {
  await using cleanup = new AsyncDisposableStack();
  const headers = Promise.withResolvers<void>();
  const model = startFakeModel({
    turns: [
      { text: ["Started", "Must not arrive"], delayMs: 30_000, responseGate: headers.promise },
      { text: "Resumed" },
    ],
  });
  cleanup.defer(() => model.stop());
  const service = await startOpenCode({ config: model.config });
  cleanup.defer(() => service.stop());
  cleanup.defer(() => headers.resolve());
  const session = await service.client.session.create({
    location: { directory: service.directory },
  });
  await service.client.session.prompt({ sessionID: session.id, text: "Start slow turn" });
  await waitFor(
    () => {
      expect(model.requests.filter((request) => request.kind === "primary")).toHaveLength(1);
      expect(model.activeStreams).toBe(1);
    },
    { timeout: 5_000 },
  );
  expect(await service.client.session.interrupt({ sessionID: session.id })).toEqual({
    interrupted: true,
  });
  await service.client.experimental.session.wait(
    { sessionID: session.id },
    { signal: AbortSignal.timeout(5_000) },
  );
  const cancelled = await service.client.session.context({ sessionID: session.id });
  expect(cancelled).toContainEqual(
    expect.objectContaining({ type: "idle", outcome: "interrupted" }),
  );
  // Native clients may explicitly undo on Esc, but a bare interrupt keeps the user message.
  expect(cancelled).toContainEqual(
    expect.objectContaining({ type: "user", text: "Start slow turn" }),
  );
  expect(JSON.stringify(cancelled)).not.toContain("Must not arrive");
  // Force interruption before the response body is handed to Bun; body.cancel alone misses it.
  await waitFor(() => expect(model.activeStreams).toBe(0));
  headers.resolve();
  await service.client.session.prompt({ sessionID: session.id, text: "Continue" });
  await service.client.experimental.session.wait(
    { sessionID: session.id },
    { signal: AbortSignal.timeout(5_000) },
  );
  const resumed = await service.client.session.context({ sessionID: session.id });
  expect(
    resumed.flatMap((message) => (message.type === "assistant" ? message.content : [])),
  ).toContainEqual({ type: "text", text: "Resumed" });
}, 30_000);

test("surfaces a scripted model error without a real credential or retries", async () => {
  await using cleanup = new AsyncDisposableStack();
  const model = startFakeModel({
    turns: [{ error: { message: "Scripted failure", status: 400 } }],
  });
  cleanup.defer(() => model.stop());
  const service = await startOpenCode({ config: model.config });
  try {
    const session = await service.client.session.create({
      location: { directory: service.directory },
    });
    await service.client.session.prompt({ sessionID: session.id, text: "Fail this turn" });
    await service.client.experimental.session.wait(
      { sessionID: session.id },
      { signal: AbortSignal.timeout(10_000) },
    );
    const messages = await service.client.session.context({ sessionID: session.id });
    expect(messages).toContainEqual(
      expect.objectContaining({
        type: "idle",
        outcome: "failed",
        error: expect.objectContaining({ message: expect.stringContaining("Scripted failure") }),
      }),
    );
    expect(model.requests.filter((request) => request.kind === "primary")).toHaveLength(1);
  } finally {
    await service.stop();
  }
}, 30_000);

test("streams scripted reasoning and slow text through native events", async () => {
  await using cleanup = new AsyncDisposableStack();
  const model = startFakeModel({
    turns: [{ reasoning: ["Think ", "carefully"], text: ["Slow ", "answer"], delayMs: 25 }],
  });
  cleanup.defer(() => model.stop());
  const service = await startOpenCode({ config: model.config });
  const abort = new AbortController();
  try {
    const deltas: string[] = [];
    const events = service.client.event.subscribe({
      types: ["session.text.delta", "session.reasoning.delta"],
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]),
    });
    let connected: () => void = () => {};
    let rejected: (error: unknown) => void = () => {};
    const ready = new Promise<void>((resolve, reject) => {
      connected = resolve;
      rejected = reject;
    });
    const timer = globalThis.setTimeout(
      () => rejected(new Error("SSE readiness deadline")),
      10_000,
    );
    cleanup.defer(() => globalThis.clearTimeout(timer));
    const consume = (async () => {
      for await (const event of events) {
        if (event.type === "server.connected") connected();
        if (event.type === "session.text.delta" || event.type === "session.reasoning.delta")
          deltas.push(event.data.delta);
        if (deltas.join("") === "Think carefullySlow answer") break;
      }
    })();
    consume.then(() => rejected(new Error("SSE ended before readiness")), rejected);
    await ready.finally(() => globalThis.clearTimeout(timer));
    const session = await service.client.session.create({
      location: { directory: service.directory },
    });
    await service.client.session.prompt({ sessionID: session.id, text: "Think slowly" });
    await service.client.experimental.session.wait(
      { sessionID: session.id },
      { signal: AbortSignal.timeout(10_000) },
    );
    await consume;
    const messages = await service.client.session.context({ sessionID: session.id });
    const parts = messages.flatMap((message) =>
      message.type === "assistant" ? message.content : [],
    );
    expect(parts).toContainEqual(
      expect.objectContaining({ type: "reasoning", text: "Think carefully" }),
    );
    expect(parts).toContainEqual({ type: "text", text: "Slow answer" });
    expect(deltas.join("")).toBe("Think carefullySlow answer");
  } finally {
    abort.abort();
    await service.stop();
  }
}, 30_000);

test("round trips an arbitrary named tool call through real OpenCode before continuing the script", async () => {
  await using cleanup = new AsyncDisposableStack();
  const model = startFakeModel({
    turns: [
      {
        toolCalls: [
          {
            name: "shell",
            args: { command: "printf 'tool-result'; exit 7", description: "Print test output" },
          },
        ],
      },
      { text: "Tool finished" },
    ],
  });
  cleanup.defer(() => model.stop());
  const service = await startOpenCode({ config: model.config });
  try {
    const session = await service.client.session.create({
      location: { directory: service.directory },
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    });
    await service.client.session.prompt({ sessionID: session.id, text: "Run the scripted tool" });
    await service.client.experimental.session.wait(
      { sessionID: session.id },
      { signal: AbortSignal.timeout(10_000) },
    );
    const messages = await service.client.session.context({ sessionID: session.id });
    const parts = messages.flatMap((message) =>
      message.type === "assistant" ? message.content : [],
    );
    expect(parts).toContainEqual(
      expect.objectContaining({
        type: "tool",
        name: "shell",
        state: expect.objectContaining({ status: "completed" }),
      }),
    );
    expect(parts).toContainEqual({ type: "text", text: "Tool finished" });
    const shell = parts.find((part) => part.type === "tool" && part.name === "shell");
    if (shell?.type !== "tool" || shell.state.status !== "completed")
      throw new Error("Missing completed shell");
    // 2.3 renamed structured output to exitCode; transcript/UI metadata deliberately stays exit.
    expect(shell.state.metadata).toMatchObject({ exit: 7 });
    const primary = model.requests.filter((request) => request.kind === "primary");
    expect(JSON.stringify(primary[1].body)).toContain("tool-result");
  } finally {
    await service.stop();
  }
}, 30_000);

test("runs two isolated services concurrently without sharing sessions or credentials", async () => {
  const pair = await startOpenCodePair();
  try {
    const [first, second] = pair.services;
    expect(first.url).not.toBe(second.url);
    expect(first.password).not.toBe(second.password);
    expect(first.root).not.toBe(second.root);
    const session = await first.client.session.create({
      location: { directory: first.directory },
      title: "Only on first",
    });
    expect((await first.client.session.get({ sessionID: session.id })).title).toBe("Only on first");
    expect((await second.client.session.list()).data).toEqual([]);
  } finally {
    await pair.stop();
  }
}, 30_000);

test("refuses older and newer executables before starting a server and cleans its temporary home", async () => {
  const root = await mkdtemp(join(tmpdir(), "opencode-version-"));
  const binary = join(root, "opencode");
  const calls = join(root, "calls");
  try {
    for (const reported of ["0.0.0", "9999.0.0"]) {
      await writeFile(
        binary,
        `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> '${calls}'\nprintf 'opencode v${reported}\\n'\n`,
      );
      await chmod(binary, 0o700);
      await expect(startOpenCode({ binary })).rejects.toThrow(
        `Expected OpenCode ${testOpenCodeVersion()}`,
      );
    }
    expect(await Bun.file(calls).text()).toBe("--version\n--version\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("overrides ambient XDG paths, config, database and credentials without writing to them", async () => {
  const root = await mkdtemp(join(tmpdir(), "opencode-ambient-"));
  const keys = [
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "OPENCODE_DB",
    "OPENCODE_CONFIG",
    "OPENCODE_PASSWORD",
  ];
  const previous = keys.map((key) => [key, process.env[key]] as const);
  for (const key of keys) process.env[key] = root;
  try {
    const service = await startOpenCode();
    try {
      expect((await service.client.server.info()).version).toBe(testOpenCodeVersion());
      expect(await readdir(root)).toEqual([]);
      expect(await readdir(join(service.root, "state/opencode"))).not.toContain("service.json");
    } finally {
      await service.stop();
    }
    expect(await readdir(root)).toEqual([]);
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
