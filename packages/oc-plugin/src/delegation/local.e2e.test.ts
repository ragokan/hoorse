import { test, expect } from "bun:test";
import { sharedServices } from "./shared-service.js";
import { callTool } from "./fixture-tools.js";
import { callRPC, record, toolValue } from "./fixture-rpc.js";
import { git, repository, eventually } from "../../test-utils/fixtures";
import { stat, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { faultProxy } from "./fixture-proxy.js";
import { archive, archiveTree, archivedAt, inspect, rootSession } from "./subagent-fixture.js";

const shared = sharedServices();

test("an explicitly archived child refuses companion prompt admission", async () => {
  const service = await shared();
  try {
    const parent = await rootSession(service);
    await callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Final child",
      prompt: "Finish once",
    });
    const child = (await service.client.session.list({ parentID: parent.id })).data[0];
    if (!child) throw new Error("No child");
    await service.client.experimental.session.wait({ sessionID: child.id });
    expect(service.model.requests.filter((request) => request.model === "worker")).toHaveLength(1);
    await archiveTree(service, child.id);
    const sent = await callTool(service.client, parent.id, "subagent_send", {
      sessionID: child.id,
      prompt: "Must remain archived",
    });
    expect(sent.status).toBe("error");
    expect(service.model.requests.filter((request) => request.model === "worker")).toHaveLength(1);
  } finally {
    await shared.release(service);
  }
}, 30_000);

test("archive can interrupt a native child after admission loses its event stream", async () => {
  const service = await shared({ shadowDiscovery: true });
  const proxy = faultProxy(service, { loseSSE: true });
  let launch: Promise<unknown> | undefined;
  let parentID: string | undefined;
  try {
    const parent = await rootSession(service);
    parentID = parent.id;
    await callRPC(service, "info.get", {});
    const registration = join(service.root, "discovery-state/opencode/service.json");
    const saved = await Bun.file(registration).json();
    await Bun.write(registration, JSON.stringify({ ...saved, url: proxy.url }));
    service.worker[0] = {
      text: Array.from({ length: 100 }, () => "Still working."),
      delayMs: 1000,
    };
    launch = callTool(service.client, parent.id, "subagent", {
      agent: "worker",
      description: "Native admission",
      prompt: "Run until interrupted",
    });
    await eventually(async () =>
      expect(service.model.requests.filter((request) => request.model === "worker")).toHaveLength(
        1,
      ),
    );
    expect(proxy.eventConnections).toBeGreaterThan(0);
    const child = (await service.client.session.list({ parentID: parent.id })).data[0];
    if (!child) throw new Error("No native child");
    const inspected = await inspect(service, parent.id);
    const archived = await service.client.rpc.call(
      {
        rpcID: "opencode-improved",
        method: "sessions.archive",
        input: {
          sessionID: parent.id,
          expectedTreeRevision: String(inspected.expectedTreeRevision),
        },
        location: { directory: service.directory },
      },
      { signal: AbortSignal.timeout(10_000) },
    );
    expect(archived.output).toEqual({ status: "archived", sessionIDs: [parent.id, child.id] });
    expect(await archivedAt(service, child.id)).toBeNumber();
  } finally {
    if (parentID)
      await service.client.session
        .interrupt({ sessionID: parentID, resume: false })
        .catch(() => undefined);
    await launch?.catch(() => undefined);
    await proxy.close();
    await shared.release(service);
  }
}, 30_000);

test("UI archive inspects and archives every session in a clean subtree", async () => {
  const service = await shared();
  try {
    const parent = await rootSession(service);
    const child = await service.client.session.create({ parentID: parent.id });
    const inspected = await inspect(service, parent.id);
    expect(inspected.status).toBe("confirmation-required");
    const grandchild = await service.client.session.create({ parentID: child.id });
    await expect(archive(service, parent.id, inspected)).rejects.toMatchObject({
      type: "sessions.policy",
      data: { code: "stale_revision" },
    });
    expect(await archivedAt(service, parent.id)).toBeUndefined();
    const fresh = await inspect(service, parent.id);
    const attempts = await Promise.allSettled([1, 2].map(() => archive(service, parent.id, fresh)));
    const winners = attempts.filter((attempt) => attempt.status === "fulfilled");
    expect(winners).toHaveLength(1);
    const winner = winners[0];
    if (winner?.status !== "fulfilled") throw new Error("No archive completed");
    const archived = winner.value;
    expect(archived).toEqual({
      status: "archived",
      sessionIDs: [parent.id, child.id, grandchild.id],
    });
    for (const session of [parent, child, grandchild])
      expect(await archivedAt(service, session.id)).toBeNumber();
  } finally {
    await shared.release(service);
  }
}, 30_000);

test.each(["short", "long"])(
  "a %s child answer is reported once and available through bounded status",
  async (size) => {
    const service = await shared();
    try {
      const answer = "Worker result." + (size === "long" ? "x".repeat(20_000) : "");
      service.worker[0] = { text: answer };
      const parent = await rootSession(service);
      const created = await callTool(service.client, parent.id, "subagent", {
        agent: "worker",
        description: "Reporting child",
        prompt: "Reporting task",
      });
      expect(created.status).toBe("completed");
      const children = await service.client.session.list({ parentID: parent.id });
      expect(children.data).toHaveLength(1);
      await service.client.experimental.session.wait({ sessionID: children.data[0].id });
      expect((await service.client.session.get({ sessionID: children.data[0].id })).outcome).toBe(
        "succeeded",
      );
      await eventually(async () =>
        expect(
          (await service.client.message.list({ sessionID: parent.id, type: "synthetic" })).data,
        ).toHaveLength(1),
      );
      const status = await callTool(service.client, parent.id, "subagent_status", {
        sessionID: children.data[0].id,
      });
      expect(status.status).toBe("completed");
      expect(JSON.stringify(status)).toContain(children.data[0].id);
      expect(JSON.stringify(status)).toContain("callID");
      const value = toolValue(status);
      expect(value.output).toBeTypeOf("string");
      expect(value.output).toBe(answer.slice(0, 16_384));
    } finally {
      await shared.release(service);
    }
  },
  15000,
);

test("send answers child questions while refusing human-only forms", async () => {
  const service = await shared();
  try {
    const parent = await rootSession(service);
    const child = await service.client.session.create({ parentID: parent.id });
    const question = await service.client.session.form.create({
      sessionID: child.id,
      title: "Question",
      metadata: { kind: "question" },
      fields: [{ key: "choice", type: "string", title: "Choice" }],
    });
    const answer = await callTool(service.client, parent.id, "subagent_send", {
      sessionID: child.id,
      formID: question.id,
      answer: { choice: "Continue" },
    });
    expect(answer.status).toBe("completed");
    expect(
      (await service.client.session.form.get({ sessionID: child.id, formID: question.id })).state,
    ).toEqual({ status: "answered", answer: { choice: "Continue" } });
    const human = await service.client.session.form.create({
      sessionID: child.id,
      title: "Human decision",
      metadata: { kind: "question", humanOnly: true },
      fields: [{ key: "choice", type: "string" }],
    });
    const refused = await callTool(service.client, parent.id, "subagent_send", {
      sessionID: child.id,
      formID: human.id,
      answer: { choice: "approve" },
    });
    expect(refused.status).toBe("error");
    expect(JSON.stringify(refused)).toContain("human-only");
    expect(
      (await service.client.session.form.get({ sessionID: child.id, formID: human.id })).state,
    ).toEqual({ status: "pending" });
  } finally {
    await shared.release(service);
  }
}, 30000);

test("companion status and list follow native ancestry through grandchildren and refuse a sibling", async () => {
  const service = await shared();
  try {
    const parent = await rootSession(service);
    const child = await service.client.session.create({ parentID: parent.id, title: "Child" });
    const grandchild = await service.client.session.create({
      parentID: child.id,
      title: "Grandchild",
    });
    const sibling = await rootSession(service);
    const status = await callTool(service.client, parent.id, "subagent_status", {
      sessionID: grandchild.id,
    });
    expect(status.status).toBe("completed");
    expect(JSON.stringify(status)).toContain(grandchild.id);
    const listed = await callTool(service.client, parent.id, "subagent_list", {});
    expect(listed).toEqual(expect.objectContaining({ status: "completed" }));
    expect(JSON.stringify(listed)).toContain(child.id);
    expect(JSON.stringify(listed)).toContain(grandchild.id);
    expect(JSON.stringify(listed)).not.toContain(sibling.id);
    const refused = await callTool(service.client, parent.id, "subagent_status", {
      sessionID: sibling.id,
    });
    expect(refused.status).toBe("error");
    expect(JSON.stringify(refused)).toContain("not a descendant");
  } finally {
    await shared.release(service);
  }
}, 30000);

test("missing-folder archive reads its pending input and does not recreate the folder", async () => {
  const service = await shared();
  try {
    const directory = join(service.directory, "removed-folder");
    await mkdir(directory);
    const session = await service.client.session.create({ location: { directory } });
    await rm(directory, { recursive: true });
    // OpenCode 2.6.5 reads a session's pending input without booting its Location: nothing is unknown.
    const inspection = await inspect(service, session.id);
    expect(record(inspection.inspection).recovery).toMatchObject({
      available: false,
      pendingInputUnknownSessionIDs: [],
    });
    const local = await inspect(service, session.id, "local");
    expect(record(local.inspection)).toMatchObject({
      scope: "local",
      recovery: { available: false },
    });
    await archive(service, session.id, local, "local");
    expect(await archivedAt(service, session.id)).toBeNumber();
    expect(
      await stat(directory).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  } finally {
    await shared.release(service);
  }
}, 30_000);

test("archive and unarchive leave a dirty existing worktree and its session location intact", async () => {
  const service = await shared();
  try {
    const repositoryPath = await repository(service.directory);
    const directory = join(service.directory, "existing");
    await git(repositoryPath, "worktree", "add", "--detach", directory, "HEAD");
    const session = await service.client.session.create({ location: { directory } });
    const file = join(directory, "local-change.txt");
    await Bun.write(file, "keep this\n");
    const inspected = await inspect(service, session.id);
    await archive(service, session.id, inspected);
    expect(await archivedAt(service, session.id)).toEqual(expect.any(Number));
    await callRPC(service, "sessions.unarchive", { sessionID: session.id });
    const reopened = await service.client.session.get({ sessionID: session.id });
    expect(reopened.time.archived).toBeUndefined();
    expect(reopened.location.directory).toBe(directory);
    expect(await Bun.file(file).text()).toBe("keep this\n");
    await archiveTree(service, session.id);
    await git(repositoryPath, "worktree", "remove", "--force", directory);
    await expect(
      callRPC(service, "sessions.unarchive", { sessionID: session.id }),
    ).rejects.toMatchObject({
      type: "sessions.policy",
      data: { code: "folder_unavailable" },
    });
    expect(await archivedAt(service, session.id)).toBeNumber();
    await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await shared.release(service);
  }
}, 30_000);
