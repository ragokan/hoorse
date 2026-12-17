import { expect, test } from "bun:test";
import type { Fixture } from "./fixture-service.js";
import { sharedServices } from "./shared-service.js";
import { callTool } from "./fixture-tools.js";
import { toolValue } from "./fixture-rpc.js";
import { eventually } from "../../test-utils/fixtures";
import {
  activeIDs,
  archiveTree,
  childrenOf,
  childTitled,
  completionNotices,
  edgeListing,
  modelRequests,
  rootSession,
  scriptNext,
  settled,
} from "./subagent-fixture.js";

const shared = sharedServices();

async function launchChild(
  service: Fixture,
  parentID: string,
  description: string,
  extra: Record<string, unknown> = {},
) {
  const launched = await callTool(service.client, parentID, "subagent", {
    agent: "worker",
    description,
    prompt: `${description}: first task`,
    ...extra,
  });
  expect(launched.status).toBe("completed");
  return childTitled(service, parentID, description);
}

async function archiveThroughTool(service: Fixture, parentID: string, sessionID: string) {
  const inspection = toolValue(
    await callTool(service.client, parentID, "subagent_archive", { sessionID }),
  );
  return callTool(service.client, parentID, "subagent_archive", {
    sessionID,
    expectedTreeRevision: inspection.expectedTreeRevision,
  });
}

test("follow-ups queue behind idle work, steer into running work and refuse what they must", async () => {
  const service = await shared({ subagentDepth: 1 });
  try {
    const parent = await rootSession(service);
    const child = await launchChild(service, parent.id, "Follow-up child");
    await settled(service, child.id);
    expect(modelRequests(service, "worker")).toBe(1);

    // Queue to an idle child: it runs the task as a new turn.
    scriptNext(service, "worker", { text: "Queued answer" });
    const queued = toolValue(
      await callTool(service.client, parent.id, "subagent_send", {
        sessionID: child.id,
        prompt: "Queued task",
        delivery: "queue",
      }),
    );
    expect(queued).toMatchObject({ sessionID: child.id, delivery: "queue", status: "admitted" });
    await settled(service, child.id);
    expect(modelRequests(service, "worker")).toBe(2);

    // Steer into a running child: the task joins the execution that is already underway.
    scriptNext(service, "worker", { text: "Slow answer", delayMs: 1500 });
    await callTool(service.client, parent.id, "subagent_send", {
      sessionID: child.id,
      prompt: "Slow task",
      delivery: "queue",
    });
    await eventually(async () => expect(await activeIDs(service)).toContain(child.id));
    const steered = toolValue(
      await callTool(service.client, parent.id, "subagent_send", {
        sessionID: child.id,
        prompt: "Steer note",
        delivery: "steer",
      }),
    );
    expect(steered).toMatchObject({ sessionID: child.id, delivery: "steer", status: "admitted" });
    await settled(service, child.id);
    const history = JSON.stringify(await service.client.session.context({ sessionID: child.id }));
    for (const text of ["Queued task", "Slow task", "Steer note"]) expect(history).toContain(text);
    expect((await service.client.session.get({ sessionID: child.id })).outcome).toBe("succeeded");

    // No delivery means steer; either way a send needs a prompt or a form answer.
    const empty = await callTool(service.client, parent.id, "subagent_send", {
      sessionID: child.id,
    });
    expect(empty.status).toBe("error");
    expect(JSON.stringify(empty)).toContain("Provide a prompt");

    // Only a descendant of the caller is a valid target.
    const sibling = await rootSession(service);
    const refused = await callTool(service.client, parent.id, "subagent_send", {
      sessionID: sibling.id,
      prompt: "Not yours",
    });
    expect(refused.status).toBe("error");
    expect(JSON.stringify(refused)).toContain("not a descendant");
    expect(
      JSON.stringify(await service.client.session.context({ sessionID: sibling.id })),
    ).not.toContain("Not yours");
  } finally {
    await shared.release(service);
  }
}, 90_000);

test("an archived parent cannot send to its children", async () => {
  const service = await shared({ subagentDepth: 1 });
  try {
    const parent = await rootSession(service);
    const child = await launchChild(service, parent.id, "Orphaned child");
    await settled(service, child.id);
    const before = modelRequests(service, "worker");
    const refused = await callTool(
      service.client,
      parent.id,
      "subagent_send",
      { sessionID: child.id, prompt: "Too late", delivery: "queue" },
      { archivedCaller: true },
    );
    expect(refused).toMatchObject({
      status: "error",
      error: { message: expect.stringContaining("An archived session cannot send to children") },
    });
    expect((await service.client.session.get({ sessionID: parent.id })).time.archived).toBeNumber();
    await Bun.sleep(300);
    expect(modelRequests(service, "worker")).toBe(before);
    expect(
      JSON.stringify(await service.client.session.context({ sessionID: child.id })),
    ).not.toContain("Too late");
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("a refused send leaves an automatically archived child archived", async () => {
  const service = await shared({ subagentDepth: 1, autoArchiveAfterMs: 500 });
  try {
    const parent = await rootSession(service);
    const child = await launchChild(service, parent.id, "Archived by timer");
    const archivedAt = async () =>
      (await service.client.session.get({ sessionID: child.id })).time.archived;
    await eventually(async () => expect(await archivedAt()).toBeNumber());
    const archived = await archivedAt();
    const before = modelRequests(service, "worker");

    // A send with nothing to deliver is refused before it touches the child's archive state.
    const empty = await callTool(service.client, parent.id, "subagent_send", {
      sessionID: child.id,
    });
    expect(empty.status).toBe("error");
    expect(JSON.stringify(empty)).toContain("Provide a prompt");
    expect(await archivedAt()).toBe(archived);
    await Bun.sleep(300);
    expect(modelRequests(service, "worker")).toBe(before);
    expect(await activeIDs(service)).toEqual([]);

    // A real follow-up still revives it.
    scriptNext(service, "worker", { text: "Revived answer" });
    const sent = await callTool(service.client, parent.id, "subagent_send", {
      sessionID: child.id,
      prompt: "Wake up",
      delivery: "queue",
    });
    expect(sent.status).toBe("completed");
    await settled(service, child.id);
    expect(modelRequests(service, "worker")).toBe(before + 1);
    expect(await archivedAt()).toBeUndefined();
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("failed and cancelled children report their own state and remain readable", async () => {
  const service = await shared({ subagentDepth: 1 });
  try {
    const parent = await rootSession(service);
    const notifying = (description: string, extra: Record<string, unknown> = {}) =>
      callTool(service.client, parent.id, "subagent", {
        agent: "worker",
        description,
        prompt: `${description}: task`,
        ...extra,
      });

    // Failed: the notice says "error" (native's word for a failed child) and carries its message.
    scriptNext(service, "worker", { error: { message: "Scripted child failure", status: 400 } });
    expect((await notifying("Failing")).status).toBe("completed");
    const failing = await childTitled(service, parent.id, "Failing");
    await eventually(async () => {
      const found = await completionNotices(service, parent.id, failing.id);
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ state: "error" });
      expect(found[0]!.text).toContain("Scripted child failure");
    });
    expect((await service.client.session.get({ sessionID: failing.id })).outcome).toBe("failed");
    await settled(service, parent.id);

    // Cancelled while running: subagent_cancel interrupts it and the parent hears of it once.
    scriptNext(service, "worker", { text: "Never delivered", delayMs: 8000 });
    expect((await notifying("Cancelled")).status).toBe("completed");
    const cancelled = await childTitled(service, parent.id, "Cancelled");
    await eventually(async () => expect(await activeIDs(service)).toContain(cancelled.id));
    const cancel = toolValue(
      await callTool(service.client, parent.id, "subagent_cancel", { sessionID: cancelled.id }),
    );
    expect(cancel).toMatchObject({ status: "interrupted", sessionIDs: [cancelled.id] });
    await eventually(async () => {
      const found = await completionNotices(service, parent.id, cancelled.id);
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ state: "cancelled" });
    });
    expect((await service.client.session.get({ sessionID: cancelled.id })).outcome).toBe(
      "interrupted",
    );
    await settled(service, parent.id);
    expect(await activeIDs(service)).toEqual([]);

    const status = toolValue(
      await callTool(service.client, parent.id, "subagent_status", { sessionID: failing.id }),
    );
    expect(status).toMatchObject({ running: false, session: { outcome: "failed" } });
  } finally {
    await shared.release(service);
  }
}, 120_000);

test("a continuation's edge supersedes its launch's and announces the change", async () => {
  const service = await shared({ subagentDepth: 1 });
  const events: string[] = [];
  const stop = new AbortController();
  try {
    void (async () => {
      for await (const event of service.client.event.subscribe({
        signal: stop.signal,
        types: ["rpc.opencode-improved.edges.changed"],
      }))
        events.push(event.type);
    })().catch(() => undefined);
    const parent = await rootSession(service);
    const child = await launchChild(service, parent.id, "Policy child", { group: "crew" });
    await settled(service, child.id);
    await eventually(async () => expect(events.length).toBeGreaterThanOrEqual(1));
    const first = await edgeListing(service, [child.id]);
    expect(first.edges).toHaveLength(1);
    expect(first.current).toMatchObject([{ group: "crew" }]);
    expect(first.current[0]).not.toHaveProperty("permanent");

    // Continue without restating anything: the group carries over.
    const eventsBefore = events.length;
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      sessionID: child.id,
      description: "Policy child",
      prompt: "Second task",
    });
    await settled(service, child.id);
    const second = await edgeListing(service, [child.id]);
    expect(second.edges).toHaveLength(2);
    expect(second.current).toHaveLength(1);
    expect(second.current[0]).toMatchObject({ group: "crew" });
    expect(second.current[0]!.operationID).not.toBe(first.current[0]!.operationID);
    expect(second.currentOperationIDs).toEqual([String(second.current[0]!.operationID)]);
    await eventually(async () => expect(events.length).toBeGreaterThan(eventsBefore));

    // Continue with a new group: the new edge is current and the historical ones keep their own.
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      sessionID: child.id,
      description: "Policy child",
      prompt: "Third task",
      group: "other",
    });
    await settled(service, child.id);
    const third = await edgeListing(service, [child.id]);
    expect(third.edges).toHaveLength(3);
    expect(third.current).toHaveLength(1);
    expect(third.current[0]).toMatchObject({ group: "other" });
    expect(third.edges.map((edge) => edge.group)).toEqual(["crew", "crew", "other"]);
    // Filtering by the parent returns the same child records; an unrelated ID returns none.
    expect((await edgeListing(service, [parent.id])).edges).toHaveLength(3);
    expect((await edgeListing(service, ["ses_unrelated"])).edges).toEqual([]);
    expect(await childrenOf(service, parent.id)).toHaveLength(1);
  } finally {
    stop.abort();
    await shared.release(service);
  }
}, 90_000);

test("no archive or stop path leaves an archived or finished session marked running", async () => {
  const service = await shared({ subagentDepth: 1 });
  // A running child stays running until the test lets its reply go, not for a stretch of time: on a loaded host
  // the first tool calls took longer than a 2 s delay, the turn ended before the archive, and the queued
  // follow-up then ran as it should (a second model request).
  const releases: (() => void)[] = [];
  const slowTurn = () => {
    const gate = Promise.withResolvers<void>();
    releases.push(gate.resolve);
    return { text: "Slow", responseGate: gate.promise };
  };
  try {
    const parent = await rootSession(service);
    const idleAfter = async (ms = 0) => {
      await Bun.sleep(ms);
      expect(await activeIDs(service)).toEqual([]);
    };

    // Archive a running child that has a queued follow-up: nothing may start behind the archive.
    scriptNext(service, "worker", slowTurn());
    const running = await launchChild(service, parent.id, "Running with queue");
    await eventually(async () => expect(await activeIDs(service)).toEqual([running.id]));
    await eventually(async () => expect(modelRequests(service, "worker")).toBe(1));
    await callTool(service.client, parent.id, "subagent_send", {
      sessionID: running.id,
      prompt: "Queued behind the archive",
      delivery: "queue",
    });
    const before = modelRequests(service, "worker");
    expect((await archiveThroughTool(service, parent.id, running.id)).status).toBe("completed");
    await idleAfter();
    await idleAfter(1500);
    expect(modelRequests(service, "worker")).toBe(before);
    expect((await service.client.session.get({ sessionID: running.id })).outcome).toBe(
      "interrupted",
    );
    expect(
      (await service.client.session.get({ sessionID: running.id })).time.archived,
    ).toBeNumber();

    scriptNext(service, "worker", slowTurn());
    const cancelled = await launchChild(service, parent.id, "Cancel then archive");
    await eventually(async () => expect(await activeIDs(service)).toEqual([cancelled.id]));
    await callTool(service.client, parent.id, "subagent_cancel", { sessionID: cancelled.id });
    await idleAfter();
    expect((await archiveThroughTool(service, parent.id, cancelled.id)).status).toBe("completed");
    await idleAfter(500);

    // A finished child interrupted without a resume and then archived stays stopped.
    const finished = await launchChild(service, parent.id, "Finished then stopped");
    await settled(service, finished.id);
    await service.client.session.interrupt({ sessionID: finished.id, resume: false });
    await idleAfter();
    expect((await archiveThroughTool(service, parent.id, finished.id)).status).toBe("completed");
    await idleAfter(500);

    // Archive a whole tree whose child is still running.
    {
      const root = await rootSession(service);
      scriptNext(service, "worker", slowTurn());
      const child = await launchChild(service, root.id, "Working child");
      await eventually(async () => expect(await activeIDs(service)).toContain(child.id));
      await archiveTree(service, root.id);
      await idleAfter();
      // A parent woken by its child's cancellation must not keep running once archived.
      await idleAfter(1500);
      for (const id of [root.id, child.id])
        expect((await service.client.session.get({ sessionID: id })).time.archived).toBeNumber();
    }
  } finally {
    for (const release of releases) release();
    await shared.release(service);
  }
}, 180_000);

test("a parent woken by its cancelled child during an archive is stopped again once archived", async () => {
  // Native tells the parent when its running child is interrupted, even an already-archived
  // parent, and the wake can start after the archive's own interrupt of that parent.
  const service = await shared({ subagentDepth: 1, skipSecondInterrupt: true });
  try {
    const parent = await rootSession(service);
    scriptNext(service, "worker", { text: "Slow", delayMs: 5000 });
    const child = await launchChild(service, parent.id, "Woken parent child");
    await eventually(async () => expect(await activeIDs(service)).toEqual([child.id]));
    await settled(service, parent.id);
    // The wake's turn is long enough to still be running when the archive returns.
    service.turns[modelRequests(service, "scripted")] = { text: "Late wake", delayMs: 5000 };
    await archiveTree(service, parent.id);
    for (const id of [parent.id, child.id])
      expect((await service.client.session.get({ sessionID: id })).time.archived).toBeNumber();
    expect(await activeIDs(service)).toEqual([]);
    await Bun.sleep(1000);
    expect(await activeIDs(service)).toEqual([]);
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("automatic archive takes a finished subtree and waits for pending input", async () => {
  const service = await shared({ subagentDepth: 2, autoArchiveAfterMs: 700 });
  try {
    const root = await rootSession(service);
    const archivedAt = async (id: string) =>
      (await service.client.session.get({ sessionID: id })).time.archived;

    // A delegates once more, so it archives with its grandchild.
    service.worker[modelRequests(service, "worker")] = {
      toolCalls: [
        {
          name: "subagent",
          args: {
            agent: "worker",
            description: "Grandchild",
            prompt: "Help",
          },
        },
      ],
    };
    const nested = await launchChild(service, root.id, "Nested");
    const ordinary = await launchChild(service, root.id, "Ordinary");
    const waiting = await launchChild(service, root.id, "Waiting");
    const form = await service.client.session.form.create({
      sessionID: waiting.id,
      title: "Human decision",
      metadata: { kind: "question", humanOnly: true },
      fields: [{ key: "choice", type: "string" }],
    });
    await eventually(async () => expect(await childrenOf(service, nested.id)).toHaveLength(1));
    const grandchild = (await childrenOf(service, nested.id))[0]!;

    await eventually(async () => {
      expect(await archivedAt(nested.id)).toBeNumber();
      expect(await archivedAt(grandchild.id)).toBeNumber();
    });
    // The child holding an unanswered form stays; every other finished child is archived.
    await eventually(async () => expect(await archivedAt(ordinary.id)).toBeNumber());
    await Bun.sleep(1500);
    expect(await archivedAt(waiting.id)).toBeUndefined();
    expect(await archivedAt(root.id)).toBeUndefined();

    await service.client.session.form.reply({
      sessionID: waiting.id,
      formID: form.id,
      answer: { choice: "go" },
    });
    await eventually(async () => expect(await archivedAt(waiting.id)).toBeNumber(), 15_000);
    await Bun.sleep(1500);
    expect(await archivedAt(ordinary.id)).toBeNumber();
    expect(await activeIDs(service)).toEqual([]);

    // An auto-archived child is still reachable: a follow-up runs, and manual archive then takes it.
    scriptNext(service, "worker", { text: "Still here" });
    await callTool(service.client, root.id, "subagent_send", {
      sessionID: ordinary.id,
      prompt: "Are you there?",
      delivery: "queue",
    });
    await settled(service, ordinary.id);
    expect(
      JSON.stringify(await service.client.session.context({ sessionID: ordinary.id })),
    ).toContain("Still here");
    expect((await archiveThroughTool(service, root.id, ordinary.id)).status).toBe("completed");
    expect(await archivedAt(ordinary.id)).toBeNumber();
  } finally {
    await shared.release(service);
  }
}, 120_000);

test("a notifying continuation through the subagent tool reports every turn", async () => {
  // Native reports both tool continuations and direct parent sends on every idle.
  const service = await shared({ subagentDepth: 1 });
  try {
    const parent = await rootSession(service);
    scriptNext(service, "worker", { text: "First answer" });
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Continued by tool",
      prompt: "First task",
    });
    const child = await childTitled(service, parent.id, "Continued by tool");
    await eventually(async () =>
      expect(await completionNotices(service, parent.id, child.id)).toHaveLength(1),
    );
    await settled(service, parent.id);
    for (const [index, answer] of ["Second answer", "Third answer"].entries()) {
      scriptNext(service, "worker", { text: answer });
      await callTool(service.client, parent.id, "subagent", {
        agent: "worker",
        sessionID: child.id,
        description: "Continued by tool",
        prompt: `Task ${index + 2}`,
      });
      await eventually(async () => {
        const found = await completionNotices(service, parent.id, child.id);
        expect(found).toHaveLength(index + 2);
        expect(found.at(-1)!.text).toContain(answer);
      });
      await settled(service, parent.id);
    }
  } finally {
    await shared.release(service);
  }
}, 60_000);
