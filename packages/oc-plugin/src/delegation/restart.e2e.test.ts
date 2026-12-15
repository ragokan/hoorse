import { test, expect } from "bun:test";
import { startService } from "./fixture-service.js";
import { callTool } from "./fixture-tools.js";
import { toolValue } from "./fixture-rpc.js";
import { eventually } from "../../test-utils/fixtures";
import { completionNotices, rootSession, settled } from "./subagent-fixture.js";

test("managed restart recovers native children and reports each once", async () => {
  const service = await startService();
  try {
    const children: { parentID: string; childID: string }[] = [];
    for (const index of [0, 1]) {
      service.worker[index] = { text: "Before restart", delayMs: 30_000 };
      const parent = await rootSession(service);
      const launched = await callTool(service.client, parent.id, "subagent", {
        agent: "worker",
        description: "Restart child",
        prompt: "Start",
        group: "restart",
      });
      expect(launched).toMatchObject({ status: "completed", metadata: { status: "running" } });
      const [child] = (await service.client.session.list({ parentID: parent.id })).data;
      if (!child) throw new Error("Missing child");
      children.push({ parentID: parent.id, childID: child.id });
    }
    await eventually(async () => {
      const active = await service.client.session.active();
      for (const child of children) expect(active[child.childID]).toBeDefined();
    });
    await service.restart();
    for (const child of children) {
      await settled(service, child.childID);
      await eventually(async () => {
        expect((await service.client.session.get({ sessionID: child.childID })).outcome).toBe(
          "succeeded",
        );
        expect(await completionNotices(service, child.parentID, child.childID)).toHaveLength(1);
      });
      expect(
        toolValue(
          await callTool(service.client, child.parentID, "subagent_wait", { group: "restart" }),
        ).status,
      ).toBe("completed");
    }
  } finally {
    await service.close();
  }
}, 60_000);
