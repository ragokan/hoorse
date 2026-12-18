import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { startIsolated, until } from "./isolated";
import { stripMarkers } from "./marker";

function flag(argv: string[], name: string) {
  return argv[argv.indexOf(name) + 1];
}
function native(argv: string[], name: string) {
  return argv.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
}

test("OpenCode launches parents, subagents, forks and utility calls through self-contained markers", async () => {
  const service = await startIsolated();
  try {
    await service.claudeReady();
    async function create(parentID?: string, titled = true) {
      return service.claudeSession({ parentID, ...(titled ? { title: "Routing check" } : {}) });
    }
    async function turn(sessionID: string) {
      await service.call(`/api/session/${sessionID}/prompt`, { text: "Reply OK." });
      await service.call(`/api/experimental/session/${sessionID}/wait`, {});
    }
    const parent = await create();
    await turn(parent);
    const child = await create(parent, false);
    await turn(child);
    const fork = (await service.call(`/api/session/${parent}/fork`, {})).data.id;
    await turn(fork);
    const untitled = await service.claudeSession();
    await turn(untitled);
    await until(async () =>
      (await service.records(".proxy")).some(
        (record) =>
          flag(record.argv, "--session") === untitled && record.argv.includes("--utility"),
      ),
    );
    await service.call(`/api/session/${child}/generate`, { prompt: "Reply OK." });
    await service.call(`/api/session/${child}/compact`, {});
    await service.call(`/api/experimental/session/${child}/wait`, {});
    const proxy = await service.records(".proxy");
    const forSession = (id: string) =>
      proxy.filter(
        (record) => record.argv.includes("--session") && flag(record.argv, "--session") === id,
      );
    for (const id of [parent, child, fork]) expect(forSession(id).length).toBeGreaterThan(0);
    expect(forSession(parent).every((record) => !record.argv.includes("--parent"))).toBe(true);
    expect(forSession(child).every((record) => flag(record.argv, "--parent") === parent)).toBe(
      true,
    );
    expect(forSession(fork).every((record) => flag(record.argv, "--fork-of") === parent)).toBe(
      true,
    );
    const title = forSession(untitled).find((record) => record.argv.includes("--model=haiku"));
    expect(title?.argv).toContain("--utility");
    expect(
      proxy.every(
        (record) =>
          record.home === undefined &&
          record.secureHome === undefined &&
          record.apiKey === undefined &&
          record.baseURL === undefined,
      ),
    ).toBe(true);
    const hooks = await service.records(".hooks");
    for (const kind of ["context", "generate", "compaction"])
      expect(hooks.some((hook) => hook.kind === kind && hook.sessionID === child)).toBe(true);
    for (const hook of hooks) {
      const route = stripMarkers(
        [],
        typeof hook.instructions === "string" && hook.kind !== "title"
          ? hook.instructions
          : JSON.stringify(hook.system),
      ).routing;
      expect(route?.sessionID).toBe(hook.sessionID);
      if (hook.sessionID === child) expect(route?.parentID).toBe(parent);
      if (hook.sessionID === fork) expect(route?.forkOf).toBe(parent);
      if (hook.kind === "title") expect(route?.utility).toBe(true);
    }
    expect(await Bun.file(service.env.S1_LOG + ".init").text()).not.toContain("<cc-proxy:");
    expect(await Bun.file(service.env.S1_LOG + ".prompts").text()).not.toContain("<cc-proxy:");

    const first = forSession(parent).find((record) => native(record.argv, "--session-id"));
    expect(first).toBeDefined();
    await until(async () => service.connections > 0);
    service.switch(parent);
    // Let the local SSE stream deliver before the next request constructs its launch key.
    await Bun.sleep(100);
    await turn(parent);
    const resumed = (await service.records(".proxy")).findLast(
      (record) => flag(record.argv, "--session") === parent,
    );
    expect(resumed.pid).not.toBe(first.pid);
    expect(native(resumed.argv, "--resume")).toBe(native(first.argv, "--session-id"));
    const context = (await service.records(".hooks")).findLast(
      (hook) => hook.kind === "context" && hook.sessionID === parent,
    );
    expect(stripMarkers([], context.instructions).routing?.generation).toBe(1);
    expect(JSON.stringify(await service.records(".prompts"))).not.toContain("Continue.");
    service.disconnectEvents();
    // A lost proxy connection restarts the retained Claude once, so `cc-proxy run` can choose
    // the proxy or its direct fallback for the next turn.
    await Bun.sleep(100);
    const before = (await service.records(".proxy")).length;
    await turn(parent);
    const launches = (await service.records(".proxy")).length;
    expect(launches).toBe(before + 1);
    const relaunched = (await service.records(".proxy")).findLast(
      (record) => flag(record.argv, "--session") === parent,
    );
    expect(native(relaunched.argv, "--resume")).toBe(native(first.argv, "--session-id"));
    await rm(join(service.root, "proxy-bin/cc-proxy"));
    const missing = await create();
    await turn(missing);
    expect(await service.call(`/api/session/${missing}`)).toMatchObject({
      data: { outcome: "failed" },
    });
    expect((await service.records(".proxy")).length).toBe(launches);
  } finally {
    await service.cleanup();
  }
}, 120_000);

test("a compaction summary longer than Claude Code's default output cap still compacts", async () => {
  const service = await startIsolated();
  try {
    await service.claudeReady();
    const session = await service.claudeSession({ title: "Long summary" });
    await service.call(`/api/session/${session}/prompt`, { text: "Reply OK." });
    await service.call(`/api/experimental/session/${session}/wait`, {});
    await Bun.write(service.env.S1_OUTPUT_TOKENS!, "40000");
    await service.call(`/api/session/${session}/compact`, {});
    await service.call(`/api/experimental/session/${session}/wait`, {});
    const messages: { type: string; status?: string }[] = (
      await service.call(`/api/session/${session}/message`)
    ).data;
    const compactions = messages.flatMap((message) =>
      message.type === "compaction" ? [message.status] : [],
    );
    expect(compactions).toEqual(["completed"]);
    // The conversation's own Claude keeps OpenCode's choice.
    const conversation = (await service.records()).filter((record) =>
      native(record.argv, "--session-id"),
    );
    expect(conversation.length).toBeGreaterThan(0);
    expect(conversation.every((record) => record.maxOutput === undefined)).toBe(true);
  } finally {
    await service.cleanup();
  }
}, 120_000);

test("a switch during a parked tool loop waits for the next user turn, including steering", async () => {
  const service = await startIsolated();
  try {
    await service.claudeReady();
    await Bun.write(join(service.root, "parked.txt"), "READ");
    const session = await service.claudeSession({ title: "Parked handoff" });
    const launches = async () =>
      (await service.records(".proxy")).filter((r) => flag(r.argv, "--session") === session);
    await service.call(`/api/session/${session}/prompt`, { text: "PARKED" });
    await until(async () => Bun.file(service.env.S1_LOG + ".parked").exists());
    const first = (await launches())[0];
    service.switch(session);
    await service.call(`/api/session/${session}/prompt`, { text: "STEER", delivery: "steer" });
    await Bun.sleep(100);
    expect((await launches()).length).toBe(1);
    await Bun.write(service.env.S1_LOG + ".release", "ready");
    await service.call(`/api/experimental/session/${session}/wait`, {});
    expect((await launches()).length).toBe(1);
    expect((await service.records(".tools")).length).toBe(1);
    expect((await service.call(`/api/session/${session}`)).data.outcome).toBe("succeeded");
    await service.call(`/api/session/${session}/prompt`, { text: "NEXT" });
    await service.call(`/api/experimental/session/${session}/wait`, {});
    const next = await launches();
    expect(next.length).toBe(2);
    expect(next[1].pid).not.toBe(first.pid);
    expect(native(next[1].argv, "--resume")).toBe(native(first.argv, "--session-id"));
  } finally {
    await service.cleanup();
  }
}, 120_000);

test("every offline turn relaunches and the first turn after proxy recovery is proxied before SSE reconnects", async () => {
  const service = await startIsolated();
  try {
    await service.claudeReady();
    const session = await service.claudeSession({ title: "Offline recovery" });
    async function turn(text: string) {
      await service.call(`/api/session/${session}/prompt`, { text });
      await service.call(`/api/experimental/session/${session}/wait`, {});
      return (await service.records(".proxy")).filter((r) => flag(r.argv, "--session") === session);
    }
    await turn("ONLINE");
    await until(async () => service.connections > 0);
    await service.proxyAvailable(false);
    service.disconnectEvents();
    await Bun.sleep(100);
    const offline = await turn("OFFLINE");
    expect(offline.at(-1).mode).toBe("offline");
    const again = await turn("STILL OFFLINE");
    await service.proxyAvailable(true);
    const before = service.connections;
    const recovered = await turn("RECOVERED");
    expect(recovered.at(-1).mode).toBe("online");
    expect(again.length).toBe(offline.length + 1);
    expect(service.connections).toBe(before);
    expect(recovered.length).toBe(again.length + 1);
  } finally {
    await service.cleanup();
  }
}, 120_000);
