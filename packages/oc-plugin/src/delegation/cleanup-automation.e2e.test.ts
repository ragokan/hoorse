import { expect, test } from "bun:test";
import { sharedServices } from "./shared-service.js";
import { callTool } from "./fixture-tools.js";
import { callRPC } from "./fixture-rpc.js";
import { eventually } from "../../test-utils/fixtures";
import { rootSession } from "./subagent-fixture.js";

const shared = sharedServices();

test("an active native automation holds a failed child until deleted without holding an independent child", async () => {
  const service = await shared({ autoArchiveAfterMs: 2000, automations: true });
  try {
    service.worker[0] = { error: { message: "Scheduled failure", status: 400 } };
    service.worker[1] = { error: { message: "Independent failure", status: 400 } };
    const parent = await rootSession(service);
    const input = {
      agent: "worker",
      description: "Failed child",
      prompt: "Fail",
    };
    await callTool(service.client, parent.id, "subagent", input);
    const scheduled = (await service.client.session.list({ parentID: parent.id })).data[0];
    const automation = await service.client.experimental.automation.create({
      sessionID: scheduled.id,
      name: "Resume later",
      trigger: { type: "at", at: "in 1 hour" },
      action: { type: "prompt", prompt: "Resume later" },
    });
    expect(automation.status).toBe("active");
    await callTool(service.client, parent.id, "subagent", input);
    const independent = (await service.client.session.list({ parentID: parent.id })).data.find(
      (child) => child.id !== scheduled.id,
    )!;
    await eventually(async () =>
      expect(
        (await service.client.session.get({ sessionID: independent.id })).time.archived,
      ).toBeNumber(),
    );
    const held = await service.client.session.get({ sessionID: scheduled.id });
    expect(held.outcome).toBe("failed");
    expect(held.time.archived).toBeUndefined();
    expect(
      (await service.client.experimental.automation.list({ sessionID: scheduled.id }))[0]?.status,
    ).toBe("active");
    await service.client.experimental.automation.delete({ automationID: automation.id });
    await eventually(async () =>
      expect(
        (await service.client.session.get({ sessionID: scheduled.id })).time.archived,
      ).toBeNumber(),
    );
  } finally {
    await shared.release(service);
  }
}, 30_000);

test("a quiet native automation run holds settlement and archives with its delegated ancestor", async () => {
  const service = await shared({ automations: true, autoArchiveAfterMs: 2000 });
  const release = Promise.withResolvers<void>();
  try {
    service.worker[0] = { text: "Owner finished" };
    service.worker[1] = { text: "Automation finished", responseGate: release.promise };
    const parent = await rootSession(service);
    const launched = await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Automation owner",
      prompt: "Finish",
    });
    expect(launched.status).toBe("completed");
    if (launched.status !== "completed") throw new Error("Could not launch automation owner");
    const owner = launched.metadata?.sessionID;
    if (typeof owner !== "string") throw new Error("Missing automation owner");
    const row = await service.client.experimental.automation.create({
      sessionID: owner,
      name: "Quiet check",
      trigger: { type: "at", at: new Date(Date.now() + 500).toISOString() },
      action: { type: "prompt", prompt: "Run the quiet check", to: { subagent: "worker" } },
    });
    const run = `ses_${row.id}_1`;
    await eventually(async () =>
      expect((await service.client.session.active())[run]).toBeDefined(),
    );
    expect(await callRPC(service, "sessions.settlement", { sessionID: owner })).toMatchObject({
      running: true,
      settled: false,
    });
    release.resolve();
    await service.client.experimental.session.wait({ sessionID: run });
    await eventually(async () => {
      expect((await service.client.session.get({ sessionID: owner })).time.archived).toBeNumber();
      expect((await service.client.session.get({ sessionID: run })).time.archived).toBeNumber();
    });
    const messages = await service.client.session.context({ sessionID: owner });
    expect(messages.filter((message) => message.metadata?.childID === run)).toEqual([]);
    expect(service.model.requests.filter((request) => request.model === "worker")).toHaveLength(2);
  } finally {
    release.resolve();
    await shared.release(service);
  }
}, 60_000);
