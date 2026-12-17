import { expect, test } from "bun:test";
import { join } from "node:path";
import { startIsolated, until } from "./isolated";
import { stripMarkers } from "./marker";
import { WORK_GUIDANCE } from "../../work/guidance";

type Service = Awaited<ReturnType<typeof startIsolated>>;

async function turn(service: Service, sessionID: string, text = "Reply OK.") {
  await service.call(`/api/session/${sessionID}/prompt`, { text });
  await service.call(`/api/experimental/session/${sessionID}/wait`, {});
}

async function hooks(service: Service, kind: string, sessionID: string) {
  return (await service.records(".hooks")).filter(
    (hook) => hook.kind === kind && hook.sessionID === sessionID,
  );
}

const routing = /<cc-proxy:v1:[^>]*>$/;

test("a Claude agent with needs_user gets the guidance first and the routing marker last", async () => {
  const service = await startIsolated();
  try {
    await service.claudeReady();
    const session = await service.claudeSession();
    await turn(service, session);
    const [context] = await hooks(service, "context", session);
    expect(context.tools).toContain("needs_user");
    expect(context.instructions.startsWith("<work-card>")).toBe(true);
    expect(context.instructions).toContain(WORK_GUIDANCE);
    expect(context.instructions).toMatch(routing);
    expect(stripMarkers([], context.instructions).routing?.sessionID).toBe(session);
  } finally {
    await service.cleanup();
  }
}, 120_000);

test("two steps of one Claude turn carry identical guidance bytes", async () => {
  const service = await startIsolated();
  try {
    await service.claudeReady();
    await Bun.write(join(service.root, "parked.txt"), "READ");
    await Bun.write(service.env.S1_LOG + ".release", "ready");
    const session = await service.claudeSession();
    await turn(service, session, "PARKED");
    await until(async () => (await hooks(service, "context", session)).length >= 2);
    const guidance = (await hooks(service, "context", session)).map((hook) =>
      hook.instructions.slice(0, hook.instructions.indexOf("</work-card>") + 12),
    );
    expect(guidance.length).toBeGreaterThanOrEqual(2);
    expect(new Set(guidance)).toEqual(new Set([WORK_GUIDANCE]));
  } finally {
    await service.cleanup();
  }
}, 120_000);

async function compact(service: Service, sessionID: string) {
  await service.call(`/api/session/${sessionID}/compact`, {});
  await service.call(`/api/experimental/session/${sessionID}/wait`, {});
}

// Claude's prompt cache reads a request's prefix: tools, then these instructions, then the
// messages. OpenCode's background summary is the main turn's request plus one more message, so it
// only reads the main turn's cache while its instructions are the same bytes up to the routing
// marker (cc-proxy strips that marker before the request goes upstream).
test("a Claude compaction request carries the context request's instructions up to the routing marker", async () => {
  const service = await startIsolated();
  try {
    await service.claudeReady();
    const session = await service.claudeSession();
    await turn(service, session);
    await compact(service, session);
    const context = (await hooks(service, "context", session)).at(-1);
    const [compaction] = await hooks(service, "compaction", session);
    expect(context.tools).toContain("needs_user");
    expect(compaction.tools).toEqual(context.tools);
    expect(compaction.instructions).toMatch(routing);
    expect(stripMarkers([], compaction.instructions).routing?.sessionID).toBe(session);
    expect(compaction.instructions.replace(routing, "")).toBe(
      context.instructions.replace(routing, ""),
    );
    expect(compaction.instructions.startsWith(WORK_GUIDANCE + "\n\n")).toBe(true);
    expect(compaction.system).toEqual(context.system);
  } finally {
    await service.cleanup();
  }
}, 120_000);

test("a Claude agent without needs_user gets none, in context and compaction requests, and title requests get none", async () => {
  const service = await startIsolated({
    config: {
      agents: {
        quiet: {
          mode: "all",
          permissions: [{ action: "needs_user", resource: "*", effect: "deny" }],
        },
      },
    },
  });
  try {
    await service.claudeReady();
    const session = await service.claudeSession({ agent: "quiet", title: "Quiet" });
    await turn(service, session);
    await compact(service, session);
    const [quiet] = await hooks(service, "context", session);
    expect(quiet.tools).not.toContain("needs_user");
    expect(quiet.instructions).not.toContain("<work-card>");
    expect(quiet.instructions).toMatch(routing);
    const [compaction] = await hooks(service, "compaction", session);
    expect(compaction.tools).not.toContain("needs_user");
    expect(compaction.instructions).not.toContain("<work-card>");
    expect(JSON.stringify(compaction.system)).not.toContain("<work-card>");
    expect(compaction.instructions.replace(routing, "")).toBe(
      quiet.instructions.replace(routing, ""),
    );
    const untitled = await service.claudeSession();
    await turn(service, untitled);
    await until(async () => (await hooks(service, "title", untitled)).length > 0);
    for (const hook of await hooks(service, "title", untitled))
      expect(JSON.stringify(hook.system)).not.toContain("<work-card>");
  } finally {
    await service.cleanup();
  }
}, 120_000);

test("a guidance hook that throws still lets the Claude request go out", async () => {
  const service = await startIsolated({ env: { S1_GUIDANCE_FAULT: "1" } });
  try {
    await service.claudeReady();
    const session = await service.claudeSession();
    await turn(service, session);
    const [context] = await hooks(service, "context", session);
    expect(context.instructions).not.toContain("<work-card>");
    expect(context.instructions).toMatch(routing);
    expect(await service.call(`/api/session/${session}`)).toMatchObject({
      data: { outcome: "succeeded" },
    });
    expect((await service.records(".proxy")).length).toBeGreaterThan(0);
  } finally {
    await service.cleanup();
  }
}, 120_000);
