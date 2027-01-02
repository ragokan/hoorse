import { test, expect } from "bun:test";
import { sharedServices } from "./shared-service.js";
import { callTool } from "./fixture-tools.js";
import { eventually } from "../../test-utils/fixtures";
import { archivedAt, rootSession } from "./subagent-fixture.js";

const shared = sharedServices();

test("child permission denial and a later cancellation stay distinct", async () => {
  const service = await shared({
    workerPermissions: [{ action: "shell", resource: "*", effect: "ask" }],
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
    expect(JSON.stringify(cancelled)).not.toContain("The user declined a tool call in this child");
    await service.client.experimental.session.wait({ sessionID: childID });
    expect((await service.client.session.get({ sessionID: childID })).outcome).toBe("interrupted");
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
