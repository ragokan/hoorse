import { test, expect } from "bun:test";
import { sharedServices } from "./shared-service.js";
import { callTool } from "./fixture-tools.js";
import { eventually } from "../../test-utils/fixtures";
import { archivedAt, rootSession, scriptNext, toolTurn } from "./subagent-fixture.js";

const shared = sharedServices();

for (const holdNativeAdmissionEvents of [false, true])
  test(`child permission denial and a later cancellation stay distinct with held admission=${holdNativeAdmissionEvents}`, async () => {
    const service = await shared({
      workerPermissions: [{ action: "shell", resource: "*", effect: "ask" }],
      holdNativeAdmissionEvents,
    });
    try {
      const settled = new Set<string>();
      const track = <T>(name: string, pending: Promise<T>) => {
        void pending.then(
          () => settled.add(name),
          () => settled.add(name),
        );
        return pending;
      };
      async function lastShell(sessionID: string) {
        const history = await service.client.session.context({ sessionID });
        return history
          .flatMap((message) => (message.type === "assistant" ? message.content : []))
          .findLast((part) => part.type === "tool" && part.name === "shell");
      }
      const parent = await rootSession(service);
      service.worker[0] = {
        toolCalls: [{ name: "shell", args: { command: "printf denied-child" } }],
      };
      const input = {
        agent: "worker",
        description: "Human denial",
        prompt: "Ask for the shell tool",
      };
      const first = track("first", callTool(service.client, parent.id, "subagent", input));
      let childID = "";
      let requestID = "";
      await eventually(async () => {
        const child = (await service.client.session.list({ parentID: parent.id })).data[0];
        expect(child).toBeDefined();
        childID = child.id;
        const permission = (await service.client.permission.list({ sessionID: childID }))[0];
        expect(permission).toBeDefined();
        requestID = permission.id;
      });
      expect(await first).toMatchObject({
        status: "completed",
        metadata: { sessionID: childID, status: "running" },
      });
      await service.client.permission.reply({ sessionID: childID, requestID, decision: "reject" });
      await service.client.experimental.session.wait({ sessionID: childID });
      expect(await lastShell(childID)).toMatchObject({
        state: {
          status: "error",
          error: { type: "aborted", message: "The user declined this tool call" },
        },
      });
      const next = service.model.requests.filter((request) => request.model === "worker").length;
      service.worker[next] = {
        toolCalls: [{ name: "shell", args: { command: "printf interrupted-child" } }],
      };
      const second = track(
        "second",
        callTool(service.client, parent.id, "subagent", {
          ...input,
          sessionID: childID,
          prompt: "Ask again, then wait",
        }),
      );
      let secondRequestID = "";
      await eventually(async () => {
        const permission = (await service.client.permission.list({ sessionID: childID }))[0];
        expect(permission).toBeDefined();
        expect(permission.id).not.toBe(requestID);
        secondRequestID = permission.id;
      });
      expect(secondRequestID).not.toBe(requestID);
      expect(await second).toMatchObject({
        status: "completed",
        metadata: { sessionID: childID, status: "running" },
      });
      await service.client.session.interrupt({ sessionID: childID });
      const cancelled = await second;
      expect(cancelled).toMatchObject({
        status: "completed",
        metadata: { sessionID: childID, status: "running" },
      });
      expect(JSON.stringify(cancelled)).not.toContain(
        "The user declined a tool call in this child",
      );
      await service.client.experimental.session.wait({ sessionID: childID });
      expect((await service.client.session.get({ sessionID: childID })).outcome).toBe(
        "interrupted",
      );
      expect(await service.client.permission.list({ sessionID: childID })).toEqual([]);
      const interrupted = await lastShell(childID);
      expect(interrupted).toMatchObject({
        state: {
          status: "error",
          error: {
            type: "tool.execution",
            message: "Command interrupted by the user before it started.",
          },
        },
      });
      expect(JSON.stringify(interrupted)).not.toContain("The user declined this tool call");
    } finally {
      await shared.release(service);
    }
  }, 35_000);

test("delegation preserves explicitly restricted parent permissions", async () => {
  const service = await shared();
  try {
    const directory = service.directory;
    const permissions = [{ action: "shell", resource: "*", effect: "ask" as const }];
    const parent = await service.client.session.create({ location: { directory }, permissions });
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Restricted parent",
      prompt: "Keep the saved parent policy",
    });
    const child = (await service.client.session.list({ parentID: parent.id })).data[0];
    if (!child) throw new Error("Missing child");
    await service.client.experimental.session.wait({ sessionID: child.id });
    expect(child.permissions).toEqual(permissions);
    const permission = await service.client.permission.create({
      sessionID: child.id,
      action: "shell",
      resources: ["printf inherited-ask"],
    });
    expect(permission.effect).toBe("ask");
    await service.client.permission.reply({
      sessionID: child.id,
      requestID: permission.id,
      decision: "reject",
    });
  } finally {
    await shared.release(service);
  }
}, 30_000);

test("delegation defaults to global Full access while honoring the child Agent", async () => {
  const service = await shared({
    workerPermissions: [{ action: "shell", resource: "*", effect: "deny" }],
  });
  try {
    const directory = service.directory;
    const parent = await service.client.session.create({
      location: { directory },
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    });
    for (const agent of ["relay", "worker"] as const) {
      service[agent][0] = {
        toolCalls: [{ name: "shell", args: { command: "printf delegated-permission-check" } }],
      };
      expect(
        (
          await callTool(service.client, parent.id, "subagent", {
            agent,
            description: "Permission inheritance",
            prompt: "Check the child Agent policy",
          })
        ).status,
      ).toBe("completed");
      const child = (await service.client.session.list({ parentID: parent.id })).data.find(
        (session) => session.agent === agent,
      );
      if (!child) throw new Error("Missing delegated child");
      await service.client.experimental.session.wait({ sessionID: child.id });
      const history = await service.client.session.context({ sessionID: child.id });
      const shell = history
        .flatMap((message) => (message.type === "assistant" ? message.content : []))
        .find((part) => part.type === "tool" && part.name === "shell");
      expect(shell).toMatchObject({
        state: { status: agent === "relay" ? "completed" : "error" },
      });
      if (agent === "worker") {
        expect(child.permissions).toEqual([]);
        const permissions = [{ action: "*", resource: "*", effect: "allow" as const }];
        await service.client.session.update({ sessionID: child.id, permissions });
        const next = service.model.requests.filter((request) => request.model === "worker").length;
        service.worker[next] = {
          toolCalls: [{ name: "shell", args: { command: "printf saved-child-choice" } }],
        };
        await callTool(service.client, parent.id, "subagent", {
          agent,
          sessionID: child.id,
          description: "Saved child policy",
          prompt: "Keep the child's explicit permission choice",
        });
        await service.client.experimental.session.wait({ sessionID: child.id });
        expect((await service.client.session.get({ sessionID: child.id })).permissions).toEqual(
          permissions,
        );
        const continued = await service.client.session.context({ sessionID: child.id });
        const lastShell = continued
          .flatMap((message) => (message.type === "assistant" ? message.content : []))
          .findLast((part) => part.type === "tool" && part.name === "shell");
        expect(lastShell).toMatchObject({ state: { status: "completed" } });
      }
    }
  } finally {
    await shared.release(service);
  }
}, 30_000);

test("a child without a terminal outcome protects its ancestor from automatic archive", async () => {
  const service = await shared({ autoArchiveAfterMs: 500 });
  try {
    const parent = await rootSession(service);
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Automatic ancestor",
      prompt: "Finish normally",
    });
    const child = (await service.client.session.list({ parentID: parent.id })).data[0];
    if (!child) throw new Error("Missing ancestor");
    await service.client.experimental.session.wait({ sessionID: child.id });
    const neverPrompted = await service.client.session.create({ parentID: child.id });
    expect(neverPrompted.time.idle).toBeUndefined();
    expect(neverPrompted.outcome).toBeUndefined();
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Finished control",
      prompt: "Finish normally",
    });
    const control = (await service.client.session.list({ parentID: parent.id })).data.find(
      (session) => session.id !== child.id,
    );
    if (!control) throw new Error("Missing control child");
    await eventually(async () => expect(await archivedAt(service, control.id)).toBeNumber());
    expect(await archivedAt(service, child.id)).toBeUndefined();
    expect(await archivedAt(service, neverPrompted.id)).toBeUndefined();
  } finally {
    await shared.release(service);
  }
}, 30_000);

test("an archived caller cannot create a child", async () => {
  const service = await shared();
  try {
    const parent = await rootSession(service);
    const state = await callTool(
      service.client,
      parent.id,
      "subagent",
      { agent: "worker", description: "Too late", prompt: "Do not run" },
      { archivedCaller: true },
    );
    expect(state).toMatchObject({
      status: "error",
      error: { message: expect.stringContaining("An archived session cannot delegate children") },
    });
    expect(await archivedAt(service, parent.id)).toBeNumber();
    expect((await service.client.session.list({ parentID: parent.id })).data).toHaveLength(0);
    expect(service.model.requests.filter((request) => request.model === "worker")).toHaveLength(0);
  } finally {
    await shared.release(service);
  }
}, 30_000);

test("a local continuation revives a child after automatic archive", async () => {
  const service = await shared({ autoArchiveAfterMs: 500 });
  try {
    const parent = await rootSession(service);
    const task = {
      agent: "worker",
      description: "Local continuation",
      prompt: "First",
    };
    await callTool(service.client, parent.id, "subagent", task);
    const child = (await service.client.session.list({ parentID: parent.id })).data[0];
    if (!child) throw new Error("Missing local child");
    await eventually(async () => expect(await archivedAt(service, child.id)).toBeNumber());
    const firstArchivedAt = await archivedAt(service, child.id);
    scriptNext(service, "worker", { text: "Continued answer" });
    expect(
      (
        await callTool(service.client, parent.id, "subagent", {
          ...task,
          prompt: "Continue",
          sessionID: child.id,
        })
      ).status,
    ).toBe("completed");
    await service.client.experimental.session.wait({ sessionID: child.id });
    expect(JSON.stringify(await service.client.session.context({ sessionID: child.id }))).toContain(
      "Continued answer",
    );
    // Every finished child is archived again after its next idle window, with no exemption.
    await eventually(async () => {
      const archived = (await service.client.session.get({ sessionID: child.id })).time.archived;
      expect(archived).toBeNumber();
      expect(archived).toBeGreaterThanOrEqual(firstArchivedAt!);
    });
  } finally {
    await shared.release(service);
  }
}, 30_000);

test("a parent send revives an automatically archived child and runs the follow-up", async () => {
  const service = await shared({ autoArchiveAfterMs: 500 });
  try {
    const parent = await rootSession(service);
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Archived receiver",
      prompt: "First",
    });
    const child = (await service.client.session.list({ parentID: parent.id })).data[0];
    if (!child) throw new Error("Missing local child");
    await eventually(async () => expect(await archivedAt(service, child.id)).toBeNumber());
    scriptNext(service, "worker", { text: "Revived by parent send" });
    await callTool(service.client, parent.id, "subagent_send", {
      sessionID: child.id,
      prompt: "Run the follow-up",
      delivery: "queue",
    });
    await eventually(async () =>
      expect(
        JSON.stringify(await service.client.session.context({ sessionID: child.id })),
      ).toContain("Revived by parent send"),
    );
    await eventually(async () => expect(await archivedAt(service, child.id)).toBeNumber());
  } finally {
    await shared.release(service);
  }
}, 30_000);

test("automatic archive is not held by a passive attention notice left in a finished child", async () => {
  const service = await shared({ autoArchiveAfterMs: 1500 });
  try {
    const parent = await rootSession(service);
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Local child with a stale notice",
      prompt: "Finish",
    });
    const child = (await service.client.session.list({ parentID: parent.id })).data[0];
    if (!child) throw new Error("Missing local child");
    await service.client.experimental.session.wait({ sessionID: child.id });
    // A restart can leave a passive child-input notice behind with no next activity.
    await service.client.session.synthetic({
      sessionID: child.id,
      description: "Child request",
      text: "Open this subagent to respond.",
      resume: false,
      metadata: {
        source: "subagent",
        state: "permission-required",
        childID: "ses_child",
        hostID: "local-host",
      },
    });
    expect(await service.client.session.inbox.list({ sessionID: child.id })).toHaveLength(1);
    await eventually(async () => expect(await archivedAt(service, child.id)).toBeNumber());
  } finally {
    await shared.release(service);
  }
}, 40_000);

test("a terminal failed descendant does not hold automatic archive of its successful ancestor", async () => {
  const service = await shared({ autoArchiveAfterMs: 500 });
  try {
    service.worker[0] = toolTurn("subagent", {
      agent: "relay",
      description: "Failed descendant",
      prompt: "Fail the child",
    });
    service.relay[0] = { error: { message: "Scripted descendant failure", status: 400 } };
    const parent = await rootSession(service);
    const input = {
      agent: "worker",
      description: "Successful ancestor",
      prompt: "Delegate, then finish",
    };
    await callTool(service.client, parent.id, "subagent", input);
    const child = (await service.client.session.list({ parentID: parent.id })).data[0];
    if (!child) throw new Error("Missing delegated ancestor");
    let descendantID = "";
    await eventually(async () => {
      const found = (await service.client.session.list({ parentID: child.id })).data[0];
      if (!found) throw new Error("Missing delegated descendant");
      expect(found.outcome).toBe("failed");
      descendantID = found.id;
    });
    await eventually(async () =>
      expect((await service.client.session.get({ sessionID: child.id })).outcome).toBe("succeeded"),
    );
    await callTool(service.client, parent.id, "subagent", {
      ...input,
      prompt: "Finish the control",
    });
    const control = (await service.client.session.list({ parentID: parent.id })).data.find(
      (session) => session.id !== child.id,
    );
    if (!control) throw new Error("Missing successful control");
    await eventually(async () => expect(await archivedAt(service, control.id)).toBeNumber());
    await eventually(async () => expect(await archivedAt(service, child.id)).toBeNumber());
    expect(await archivedAt(service, descendantID)).toBeNumber();
  } finally {
    await shared.release(service);
  }
}, 30_000);

test.each(["failed", "interrupted"] as const)(
  "automatic archive archives a terminal %s child without a successful retry",
  async (outcome) => {
    const service = await shared({ autoArchiveAfterMs: 500 });
    try {
      service.worker[0] =
        outcome === "failed"
          ? { error: { message: "Scripted child failure", status: 400 } }
          : { text: "Held child", delayMs: 30_000 };
      const parent = await rootSession(service);
      const input = {
        agent: "worker",
        description: "Unsuccessful child",
        prompt: "Try the child",
      };
      await callTool(service.client, parent.id, "subagent", input);
      const child = (await service.client.session.list({ parentID: parent.id })).data[0];
      expect(child).toBeDefined();
      if (outcome === "interrupted") {
        await eventually(async () =>
          expect(
            service.model.requests.filter((request) => request.model === "worker").length,
          ).toBe(1),
        );
        await service.client.session.interrupt({ sessionID: child.id });
      }
      await eventually(async () => {
        const settled = await service.client.session.get({ sessionID: child.id });
        expect(settled.outcome).toBe(outcome);
        expect(settled.time.idle).toBeNumber();
      });
      await callTool(service.client, parent.id, "subagent", {
        ...input,
        description: "Successful control",
        prompt: "Finish normally",
      });
      const healthy = (await service.client.session.list({ parentID: parent.id })).data.find(
        (session) => session.id !== child.id,
      );
      if (!healthy) throw new Error("Missing successful control child");
      await eventually(async () => expect(await archivedAt(service, healthy.id)).toBeNumber());
      await eventually(async () => expect(await archivedAt(service, child.id)).toBeNumber());
      expect((await service.client.session.get({ sessionID: child.id })).outcome).toBe(outcome);
    } finally {
      await shared.release(service);
    }
  },
  30_000,
);

test("automatic soft archive archives every finished child once and survives a location reload", async () => {
  const service = await shared({ autoArchiveAfterMs: 500 });
  try {
    const parent = await rootSession(service);
    for (let index = 0; index < 2; index++)
      await callTool(service.client, parent.id, "subagent", {
        agent: "worker",
        description: "Archive policy",
        prompt: "Finish",
      });
    const children = await service.client.session.list({ parentID: parent.id });
    expect(children.data).toHaveLength(2);
    await service.client.location.reload();
    await eventually(async () =>
      expect(
        (await service.client.session.list({ parentID: parent.id, archived: true })).data,
      ).toHaveLength(2),
    );
    const all = [
      ...(await service.client.session.list({ parentID: parent.id, archived: false })).data,
      ...(await service.client.session.list({ parentID: parent.id, archived: true })).data,
    ];
    expect(all.filter((child) => child.time.archived !== undefined)).toHaveLength(2);
    expect(all.filter((child) => child.time.archived === undefined)).toHaveLength(0);
    const known = new Set(children.data.map((child) => child.id));
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Deleted child",
      prompt: "Finish",
    });
    const removed = (await service.client.session.list({ parentID: parent.id })).data.find(
      (child) => !known.has(child.id),
    );
    if (!removed) throw new Error("No child to delete");
    await service.client.session.remove({ sessionID: removed.id });
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "After deleted child",
      prompt: "Finish",
    });
    const later = (await service.client.session.list({ parentID: parent.id })).data.find(
      (child) => !known.has(child.id) && child.id !== removed.id,
    );
    if (!later) throw new Error("No later child");
    await eventually(async () => expect(await archivedAt(service, later.id)).toBeNumber());
  } finally {
    await shared.release(service);
  }
}, 30_000);
