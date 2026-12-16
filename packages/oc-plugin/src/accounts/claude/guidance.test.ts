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

test("a Claude agent without needs_user gets none, and compaction and title requests get none", async () => {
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
    const [quiet] = await hooks(service, "context", session);
    expect(quiet.tools).not.toContain("needs_user");
    expect(quiet.instructions).not.toContain("<work-card>");
    expect(quiet.instructions).toMatch(routing);
    const loud = await service.claudeSession();
    await turn(service, loud);
    await service.call(`/api/session/${loud}/compact`, {});
    await service.call(`/api/experimental/session/${loud}/wait`, {});
    const compaction = await hooks(service, "compaction", loud);
    expect(compaction.length).toBeGreaterThan(0);
    for (const hook of compaction) {
      expect(hook.instructions).not.toContain("<work-card>");
      expect(JSON.stringify(hook.system)).not.toContain("<work-card>");
    }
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
