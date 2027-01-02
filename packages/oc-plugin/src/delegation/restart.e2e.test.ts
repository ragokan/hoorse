import { test, expect } from "bun:test";
import { startService } from "./fixture-service.js";
import { callTool } from "./fixture-tools.js";
import { toolValue } from "./fixture-rpc.js";
import { eventually } from "../../test-utils/fixtures";
import {
  activeIDs,
  completionNotices,
  modelRequests,
  rootSession,
  settled,
} from "./subagent-fixture.js";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import type { SessionInfo } from "@opencode/client";

/** A settled outcome with no newer execution: native keeps the old outcome while one runs. */
function terminalSession({ outcome, time }: SessionInfo) {
  return (
    (outcome === "succeeded" || outcome === "failed" || outcome === "interrupted") &&
    time.idle !== undefined &&
    (time.busy === undefined || time.busy <= time.idle)
  );
}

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

test("archiving a child a shutdown left marked busy settles it without a model call", async () => {
  // A turn interrupted by a service shutdown records no idle, and native never settles it later
  // unless restart recovery resumes it: the child reads busy while nothing runs.
  const service = await startService();
  try {
    const parent = await rootSession(service);
    expect(
      await callTool(service.client, parent.id, "subagent", {
        agent: "worker",
        description: "Stale busy child",
        prompt: "Start",
      }),
    ).toMatchObject({ status: "completed" });
    const [child] = (await service.client.session.list({ parentID: parent.id })).data;
    if (!child) throw new Error("Missing child");
    await settled(service, child.id);
    await settled(service, parent.id);
    await service.stopForRestart();
    {
      using database = new Database(join(service.root, "opencode.db"));
      database.run("update session_v2 set time_busy = time_idle + 1 where id = ?", [child.id]);
    }
    await service.restart();
    expect(terminalSession(await service.client.session.get({ sessionID: child.id }))).toBe(false);
    expect(await activeIDs(service)).toEqual([]);
    const requests = modelRequests(service, "worker");

    const inspection = toolValue(
      await callTool(service.client, parent.id, "subagent_archive", { sessionID: child.id }),
    );
    expect(
      await callTool(service.client, parent.id, "subagent_archive", {
        sessionID: child.id,
        expectedTreeRevision: inspection.expectedTreeRevision,
      }),
    ).toMatchObject({ status: "completed" });
    const archived = await service.client.session.get({ sessionID: child.id });
    expect(archived.time.archived).toBeNumber();
    expect(terminalSession(archived)).toBe(true);
    expect(archived.outcome).toBe("interrupted");
    expect(modelRequests(service, "worker")).toBe(requests);
    // The settling input never reaches the child's history.
    expect(
      (await service.client.session.context({ sessionID: child.id })).filter(
        (message) => message.type === "synthetic",
      ),
    ).toEqual([]);
    await settled(service, parent.id);
    expect(await activeIDs(service)).toEqual([]);
  } finally {
    await service.close();
  }
}, 60_000);
