import { expect, test } from "bun:test";
import type { Fixture } from "./fixture-service.js";
import { sharedServices } from "./shared-service.js";
import { callTool } from "./fixture-tools.js";
import { toolValue } from "./fixture-rpc.js";
import { eventually } from "../../test-utils/fixtures";
import {
  activeIDs,
  archiveTree,
  childTitled,
  completionNotices,
  modelRequests,
  rootSession,
  scriptNext,
  settled,
} from "./subagent-fixture.js";

const shared = sharedServices();

async function launchNotifying(
  service: Fixture,
  parentID: string,
  description: string,
  extra: Record<string, unknown> = {},
) {
  scriptNext(service, "worker", { text: `${description} first answer` });
  await callTool(service.client, parentID, "subagent", {
    agent: "worker",
    description,
    prompt: `${description}: first task`,
    ...extra,
  });
  const child = await childTitled(service, parentID, description);
  await eventually(async () =>
    expect(await completionNotices(service, parentID, child.id)).toHaveLength(1),
  );
  await settled(service, parentID);
  return child;
}

function send(
  service: Fixture,
  parentID: string,
  sessionID: string,
  prompt: string,
  delivery: "queue" | "steer" = "queue",
) {
  return callTool(service.client, parentID, "subagent_send", { sessionID, prompt, delivery });
}

test("a follow-up turn that fails or is cancelled reports its own outcome once", async () => {
  const service = await shared({ subagentDepth: 1 });
  try {
    const parent = await rootSession(service);
    const child = await launchNotifying(service, parent.id, "Outcome child");

    scriptNext(service, "worker", { error: { message: "Follow-up failure", status: 400 } });
    await send(service, parent.id, child.id, "Fail this time");
    await eventually(async () => {
      const found = await completionNotices(service, parent.id, child.id);
      expect(found).toHaveLength(2);
      expect(found.at(-1)).toMatchObject({ state: "error" });
      expect(found.at(-1)!.text).toContain("Follow-up failure");
    });
    await settled(service, parent.id);

    scriptNext(service, "worker", { text: "Never delivered", delayMs: 8000 });
    await send(service, parent.id, child.id, "Take your time");
    await eventually(async () => expect(await activeIDs(service)).toContain(child.id));
    await callTool(service.client, parent.id, "subagent_cancel", { sessionID: child.id });
    await eventually(async () => {
      const found = await completionNotices(service, parent.id, child.id);
      expect(found).toHaveLength(3);
      expect(found.at(-1)).toMatchObject({ state: "cancelled" });
    });
    await settled(service, parent.id);
    await Bun.sleep(500);
    expect(await completionNotices(service, parent.id, child.id)).toHaveLength(3);
    expect(await activeIDs(service)).toEqual([]);

    // The turn after both still reports its success, with its own answer.
    scriptNext(service, "worker", { text: "Recovered answer" });
    await send(service, parent.id, child.id, "Try again");
    await eventually(async () => {
      const found = await completionNotices(service, parent.id, child.id);
      expect(found).toHaveLength(4);
      expect(found.at(-1)).toMatchObject({ state: "completed" });
      expect(found.at(-1)!.text).toContain("Recovered answer");
    });
  } finally {
    await shared.release(service);
  }
}, 90_000);

test("a child reports follow-ups and status reads its latest answer", async () => {
  const service = await shared({ subagentDepth: 1 });
  try {
    const parent = await rootSession(service);
    const child = await launchNotifying(service, parent.id, "Follow-up");
    scriptNext(service, "worker", { text: `${child.title} second` });
    await send(service, parent.id, child.id, "Second");
    await settled(service, child.id);
    await eventually(async () => {
      const found = await completionNotices(service, parent.id, child.id);
      expect(found).toHaveLength(2);
      expect(found.at(-1)!.text).toContain(`${child.title} second`);
    });
    expect(
      toolValue(
        await callTool(service.client, parent.id, "subagent_status", { sessionID: child.id }),
      ),
    ).toMatchObject({ running: false, output: `${child.title} second` });
  } finally {
    await shared.release(service);
  }
}, 90_000);

test("a follow-up joined by a native continuation job is reported once", async () => {
  const service = await shared({ subagentDepth: 1 });
  try {
    const parent = await rootSession(service);
    const child = await launchNotifying(service, parent.id, "Joined child");
    // A parent send starts a slow turn; then a notifying `subagent` continuation joins it.
    // The continuation joins the running execution, so the child answers twice; the report that
    // closes the turn carries the last answer.
    const next = modelRequests(service, "worker");
    service.worker[next] = { text: "Intermediate answer", delayMs: 1500 };
    service.worker[next + 1] = { text: "Joined answer" };
    await send(service, parent.id, child.id, "Slow follow-up");
    await eventually(async () => expect(await activeIDs(service)).toContain(child.id));
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      sessionID: child.id,
      description: "Joined child",
      prompt: "Continue through the tool",
    });
    await settled(service, child.id);
    await eventually(async () =>
      expect((await completionNotices(service, parent.id, child.id)).length).toBeGreaterThanOrEqual(
        2,
      ),
    );
    await settled(service, parent.id);
    await Bun.sleep(1000);
    // One report per settled turn, never one from each reporter for the same turn.
    const found = await completionNotices(service, parent.id, child.id);
    expect(found).toHaveLength(2);
    expect(found.at(-1)!.text).toContain("Joined answer");
  } finally {
    await shared.release(service);
  }
}, 90_000);

test("archiving the parent retires an open follow-up turn instead of waking it", async () => {
  const service = await shared({ subagentDepth: 1 });
  try {
    const parent = await rootSession(service);
    const child = await launchNotifying(service, parent.id, "Retired follow-up");
    scriptNext(service, "worker", { text: "Never reported", delayMs: 3000 });
    await send(service, parent.id, child.id, "Slow follow-up");
    await eventually(async () => expect(await activeIDs(service)).toContain(child.id));
    const turns = modelRequests(service, "scripted");
    await archiveTree(service, parent.id);
    for (const wait of [0, 1500]) {
      await Bun.sleep(wait);
      expect(await activeIDs(service)).toEqual([]);
    }
    const found = await completionNotices(service, parent.id, child.id);
    expect(found.filter((notice) => notice.text.includes("Never reported"))).toEqual([]);
    expect((await service.client.session.get({ sessionID: parent.id })).time.archived).toBeNumber();
    // Native's own cancelled report for an interrupted job may start at most the one wake.
    expect(modelRequests(service, "scripted") - turns).toBeLessThanOrEqual(1);
  } finally {
    await shared.release(service);
  }
}, 90_000);
