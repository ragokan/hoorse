import { test, expect } from "bun:test";
import { type Fixture } from "./fixture-service.js";
import { sharedServices } from "./shared-service.js";
import { callTool } from "./fixture-tools.js";
import { eventually } from "../../test-utils/fixtures";
import {
  fixture as quotaFixture,
  refuse,
  fireAfterRestart,
  state as quotaState,
} from "../accounts/claude/auto-resume-fixture.js";
import { startFakeModel } from "../../test-utils/opencode-model.js";
import { rootSession } from "./subagent-fixture.js";

const shared = sharedServices();

/** Count a notice once whether it is still queued or has entered the transcript. */
async function notices(client: Fixture["client"], parentID: string, childID: string) {
  const delivered = (await client.message.list({ sessionID: parentID, type: "synthetic" })).data;
  const waiting = await client.session.inbox.list({ sessionID: parentID });
  const found = new Map<
    string,
    { text: string; created: number; metadata: Record<string, unknown> }
  >();
  for (const message of delivered)
    if (
      message.type === "synthetic" &&
      message.metadata?.source === "subagent" &&
      message.metadata.childID === childID &&
      message.metadata.state === "completed"
    )
      found.set(message.id, {
        text: message.text,
        created: message.time.created,
        metadata: message.metadata,
      });
  for (const item of waiting)
    if (
      item.type === "synthetic" &&
      item.payload.metadata?.source === "subagent" &&
      item.payload.metadata.childID === childID &&
      item.payload.metadata.state === "completed"
    )
      found.set(item.id, {
        text: item.payload.text,
        created: item.time.created,
        metadata: item.payload.metadata,
      });
  return [...found.values()].toSorted((a, b) => a.created - b.created);
}

function scriptedTurns(service: Fixture) {
  return service.model.requests.filter((request) => request.model === "scripted").length;
}

test("a quoted background heading does not make a completed native report read as running", async () => {
  const service = await shared();
  try {
    const parent = await rootSession(service);
    service.worker[0] = { text: 'The old heading said "Background work still running".' };
    const childID = await launch(service, parent.id);
    await eventually(async () => {
      const [notice] = await notices(service.client, parent.id, childID);
      expect(notice?.metadata.state).toBe("completed");
      expect(notice?.text).toContain('state="completed"');
      expect(notice?.text).toContain("Background work still running");
    });
  } finally {
    await shared.release(service);
  }
}, 60_000);

async function launch(service: Fixture, parentID: string, extra: Record<string, unknown> = {}) {
  const created = await callTool(service.client, parentID, "subagent", {
    agent: "worker",
    description: "Follow-up child",
    prompt: "First task",
    ...extra,
  });
  expect(created.status).toBe("completed");
  if (created.status !== "completed") throw new Error("Launch did not complete");
  const value = created.metadata!;
  expect(value.status).toBe("running");
  if (typeof value.sessionID !== "string") throw new Error("Launch did not return a session ID");
  return value.sessionID;
}

test("each later turn reports once with its latest answer and wakes an idle parent", async () => {
  const source = await shared();
  const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  try {
    source.worker[0] = { text: "First answer" };
    const parent = await rootSession(source);
    const childID = await launch(source, parent.id, {});
    await eventually(async () =>
      expect(await notices(source.client, parent.id, childID)).toHaveLength(1),
    );
    await source.client.experimental.session.wait({ sessionID: parent.id });
    for (const [index, answer] of ["Second answer", "Third answer"].entries()) {
      const response = gates[index];
      source.worker[index + 1] = { text: answer, responseGate: response.promise };
      await callTool(source.client, parent.id, "subagent_send", {
        sessionID: childID,
        prompt: `Follow-up ${index + 1}`,
        delivery: index === 0 ? "queue" : "steer",
      });
      await source.client.experimental.session.wait({ sessionID: parent.id });
      const beforeWake = scriptedTurns(source);
      response.resolve();
      await source.client.experimental.session.wait({ sessionID: childID });
      await eventually(async () => {
        const found = await notices(source.client, parent.id, childID);
        expect(found).toHaveLength(index + 2);
        expect(found.at(-1)?.text).toContain(answer);
        expect(found.at(-1)?.metadata.operationID).toBeUndefined();
      });
      await eventually(async () => expect(scriptedTurns(source)).toBeGreaterThan(beforeWake));
      await source.client.experimental.session.wait({ sessionID: parent.id });
    }
    await Bun.sleep(500);
    expect(await notices(source.client, parent.id, childID)).toHaveLength(3);
  } finally {
    for (const gate of gates) gate.resolve();
    await shared.release(source);
  }
}, 90_000);

test("sends that settle together produce one native notice with the latest answer", async () => {
  const service = await shared();
  try {
    service.worker[0] = { text: "First answer" };
    service.worker[1] = { text: "Answer to first send", delayMs: 1500 };
    service.worker[2] = { text: "Answer to second send" };
    const parent = await rootSession(service);
    const childID = await launch(service, parent.id);
    await eventually(async () =>
      expect(await notices(service.client, parent.id, childID)).toHaveLength(1),
    );
    for (const prompt of ["First send", "Second send"])
      await callTool(service.client, parent.id, "subagent_send", {
        sessionID: childID,
        prompt,
        delivery: "queue",
      });
    await service.client.experimental.session.wait({ sessionID: childID });
    await eventually(async () => {
      const found = await notices(service.client, parent.id, childID);
      expect(found).toHaveLength(2);
      expect(found.at(-1)?.text).toContain("Answer to second send");
    });
    await Bun.sleep(500);
    expect(await notices(service.client, parent.id, childID)).toHaveLength(2);
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("a follow-up joining a still-running child is reported by the launch notice only", async () => {
  const source = await shared();
  try {
    source.worker[0] = { text: "Slow first answer", delayMs: 1500 };
    source.worker[1] = { text: "Steered answer" };
    const parent = await rootSession(source);
    const childID = await launch(source, parent.id, {});
    await eventually(async () =>
      expect(source.model.requests.filter((request) => request.model === "worker")).toHaveLength(1),
    );
    await callTool(source.client, parent.id, "subagent_send", {
      sessionID: childID,
      prompt: "Steer while running",
      delivery: "steer",
    });
    await source.client.experimental.session.wait({ sessionID: childID });
    await eventually(async () =>
      expect(await notices(source.client, parent.id, childID)).toHaveLength(1),
    );
    await Bun.sleep(500);
    expect(await notices(source.client, parent.id, childID)).toHaveLength(1);
  } finally {
    await shared.release(source);
  }
}, 90_000);

test("native alone reports a quota-limited child before and after scheduled recovery", async () => {
  const model = startFakeModel({
    turns: Array.from({ length: 20 }, () => ({ text: "Parent retained the same child" })),
  });
  const service = await quotaFixture({ config: model.config });
  try {
    const parent = await service.client.session.create({
      location: { directory: service.root },
      model: { providerID: "hoorse-test", id: "scripted" },
    });
    const childID = await service.create(parent.id);
    const reports = async () =>
      (await service.client.session.context({ sessionID: parent.id })).filter(
        (message) =>
          message.type === "synthetic" &&
          message.metadata?.source === "subagent" &&
          message.metadata.childID === childID,
      );
    await service.fail();
    const row = await refuse(service, childID);
    await eventually(async () => expect(await reports()).toHaveLength(1));
    const initial = (await reports())[0];
    if (initial.type !== "synthetic") throw new Error("Missing native report");
    expect(initial.metadata?.state).toBe("error");
    expect(initial.text).toContain("retry in 3798 seconds");
    expect(initial.text).not.toContain("Background work still running");
    await service.recover();
    await fireAfterRestart(service, row.id);
    await eventually(async () => {
      expect((await service.client.session.get({ sessionID: childID })).outcome).toBe("succeeded");
      expect((await quotaState(service, childID)).value).toBeNull();
    });
    await service.client.experimental.session.wait({ sessionID: parent.id });
    const completed = await reports();
    expect(completed).toHaveLength(2);
    expect(JSON.stringify(completed.at(-1))).toContain("OK");
  } finally {
    await service.cleanup();
    await model.stop();
  }
}, 60_000);
