import { expect, test } from "bun:test";
import { sharedServices } from "./shared-service.js";
import { callTool } from "./fixture-tools.js";
import { callRPC } from "./fixture-rpc.js";
import { eventually } from "../../test-utils/fixtures";
import { rootSession } from "./subagent-fixture.js";

const shared = sharedServices();

test("a quiet native automation run holds settlement and reports nothing to its ancestor", async () => {
  const service = await shared({ automations: true });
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
    const messages = await service.client.session.context({ sessionID: owner });
    expect(messages.filter((message) => message.metadata?.childID === run)).toEqual([]);
    expect(service.model.requests.filter((request) => request.model === "worker")).toHaveLength(2);
  } finally {
    release.resolve();
    await shared.release(service);
  }
}, 60_000);
