import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { startService } from "../delegation/fixture-service.js";
import { callTool } from "../delegation/fixture-tools.js";
import { callRPC } from "../delegation/fixture-rpc.js";
import { childTitled, settled } from "../delegation/subagent-fixture.js";
import { eventually, repository } from "../../test-utils/fixtures";

/**
 * `sessions.pending.list` answers with one native read per live Location. These cases run it
 * against real native sessions: a parent with subagent children, their forms and permissions,
 * rather than the proxied per-Location rows of `shared.e2e.test.ts`.
 */

const ask = [{ action: "*", resource: "*", effect: "ask" as const }];

test("a Location read returns exactly the asked sessions' pending input, in the order asked", async () => {
  const service = await startService({ subagentDepth: 1 });
  try {
    const location = { directory: service.directory };
    const parent = await service.client.session.create({ location });
    const children = [];
    for (const description of ["Asks a question", "Needs permission", "Has nothing pending"]) {
      expect(
        (
          await callTool(service.client, parent.id, "subagent", {
            agent: "worker",
            description,
            prompt: "Finish",
            permanent: true,
          })
        ).status,
      ).toBe("completed");
      const child = await childTitled(service, parent.id, description);
      await settled(service, child.id);
      children.push(child);
    }
    const [asker, requester, idle] = children as [
      (typeof children)[number],
      (typeof children)[number],
      (typeof children)[number],
    ];
    const bystander = await service.client.session.create({ location });
    const pending = async (sessions: { id: string; location: { directory: string } }[]) =>
      (await callRPC(service, "sessions.pending.list", { sessions })) as {
        permissions: { id: string; sessionID: string }[];
        forms: { id: string; sessionID: string; title: string }[];
      };

    const parentForm = await service.client.session.form.create({
      sessionID: parent.id,
      title: "Top-level question",
      fields: [{ key: "answer", type: "string" }],
    });
    const childForm = await service.client.session.form.create({
      sessionID: asker.id,
      title: "Child question",
      metadata: { kind: "question", humanOnly: true },
      fields: [{ key: "answer", type: "string" }],
    });
    await service.client.session.update({ sessionID: requester.id, permissions: ask });
    const request = await service.client.permission.create({
      sessionID: requester.id,
      action: "shell",
      resources: ["echo child"],
    });
    expect(request.effect).toBe("ask");
    // The bystander's own pending input is never returned when nobody asked for it.
    await service.client.session.form.create({
      sessionID: bystander.id,
      title: "Bystander question",
      fields: [{ key: "answer", type: "string" }],
    });

    const ids = (rows: { id: string }[]) => rows.map((row) => row.id);
    const asked = [requester, parent, asker, idle].map((session) => ({
      id: session.id,
      location,
    }));
    const snapshot = await pending(asked);
    expect(ids(snapshot.permissions)).toEqual([request.id]);
    expect(ids(snapshot.forms)).toEqual([parentForm.id, childForm.id]);
    expect(snapshot.forms.map((form) => form.sessionID)).toEqual([parent.id, asker.id]);
    // A repeated ID answers once; a session that no longer exists answers with nothing.
    const repeated = await pending([...asked, asked[1]!, { id: "ses_missing", location }]);
    expect(ids(repeated.forms)).toEqual([parentForm.id, childForm.id]);
    expect(ids(repeated.permissions)).toEqual([request.id]);
    // Asking in another order answers in that order.
    expect(
      ids((await pending([asker, parent].map((s) => ({ id: s.id, location })))).forms),
    ).toEqual([childForm.id, parentForm.id]);

    // The Location is a liveness hint: naming another live Location for a session reads the wrong
    // place, so a session that moved away answers through its own events, not this snapshot.
    const elsewhere = join(service.root, "elsewhere");
    await mkdir(elsewhere);
    await service.client.session.create({ location: { directory: elsewhere } });
    const wrong = await pending([{ id: asker.id, location: { directory: elsewhere } }]);
    expect(wrong).toEqual({ permissions: [], forms: [] });
    // A Location that is not live is never booted to find out.
    expect(
      await pending([{ id: asker.id, location: { directory: join(service.root, "cold") } }]),
    ).toEqual({ permissions: [], forms: [] });

    // Replies empty the snapshot.
    await service.client.session.form.reply({
      sessionID: asker.id,
      formID: childForm.id,
      answer: { answer: "done" },
    });
    await service.client.permission.reply({
      sessionID: requester.id,
      requestID: request.id,
      decision: "reject",
    });
    await eventually(async () => {
      const after = await pending(asked);
      expect(ids(after.forms)).toEqual([parentForm.id]);
      expect(after.permissions).toEqual([]);
    });
  } finally {
    await service.close();
  }
}, 90_000);

test("a worktree child's pending input is read from the worktree's own Location", async () => {
  // The event streams show when the plugin no longer watches the child; see the eviction below.
  const service = await startService({ subagentDepth: 1, recordEventStreams: true });
  try {
    const directory = await repository(service.root);
    const parent = await service.client.session.create({ location: { directory } });
    const tree = await service.client.worktree.create({ projectID: parent.projectID });
    expect(
      (
        await callTool(service.client, parent.id, "subagent", {
          agent: "worker",
          description: "Worktree asker",
          prompt: "Finish",
          permanent: true,
        })
      ).status,
    ).toBe("completed");
    const child = await childTitled(service, parent.id, "Worktree asker");
    await settled(service, child.id);
    const moved = tree.directory;
    await service.client.session.move({ sessionID: child.id, directory: moved, delivery: "queue" });
    await service.client.experimental.session.wait({ sessionID: child.id });
    expect((await service.client.session.get({ sessionID: child.id })).location.directory).toBe(
      moved,
    );
    const parentForm = await service.client.session.form.create({
      sessionID: parent.id,
      title: "Parent question",
      fields: [{ key: "answer", type: "string" }],
    });
    const childForm = await service.client.session.form.create({
      sessionID: child.id,
      title: "Worktree question",
      metadata: { kind: "question", humanOnly: true },
      fields: [{ key: "answer", type: "string" }],
    });
    const read = async (sessions: { id: string; location: { directory: string } }[]) =>
      (await callRPC(service, "sessions.pending.list", { sessions })) as {
        permissions: { id: string }[];
        forms: { id: string }[];
      };
    // Each session is read from the Location it actually lives in, in the order asked.
    expect(
      (
        await read([
          { id: child.id, location: { directory: moved } },
          { id: parent.id, location: { directory } },
        ])
      ).forms.map((form) => form.id),
    ).toEqual([childForm.id, parentForm.id]);
    // Asked from the parent's Location the child is not there: its own Location answers for it.
    expect(
      (await read([{ id: child.id, location: { directory } }])).forms.map((form) => form.id),
    ).toEqual([]);
    // Do not let an own-service watcher reboot the Location after eviction. The child has
    // already settled before its native move; the fixture form is canceled explicitly.
    const watchers = async () =>
      (await service.eventStreams())
        .filter(([key]) => key.startsWith("own:"))
        .reduce((sum, [, subscribers]) => sum + subscribers, 0);
    await service.client.session.form.cancel({ sessionID: child.id, formID: childForm.id });
    await eventually(async () => expect(await watchers()).toBe(0), 30_000);
    // Once native evicts the worktree's Location nothing is read, and nothing boots it.
    await service.client.debug.location.evict({ location: { directory: moved } });
    expect(await read([{ id: child.id, location: { directory: moved } }])).toEqual({
      permissions: [],
      forms: [],
    });
    expect(
      (await service.client.debug.location.list()).map((location) => location.directory),
    ).not.toContain(moved);
  } finally {
    await service.close();
  }
}, 90_000);
