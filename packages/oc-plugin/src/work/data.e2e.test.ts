import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { startOpenCode, registerService, type OpenCodeService } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import type { JsonValue } from "@opencode/client";
import { readWork, WORK_KEY, type WorkRecord } from "./shared";

let service: OpenCodeService;
let model: ReturnType<typeof startFakeModel>;

// One service for the file: each case works on sessions of its own, and gets the model's script again.
beforeAll(async () => {
  model = startFakeModel({ turns: [{ text: "Fork history" }] });
  service = await startOpenCode({
    config: model.config,
    plugins: [join(import.meta.dir, "../..")],
  });
  await registerService(service);
  await service.client.plugin.list({ location: { directory: service.directory } });
}, 30_000);

beforeEach(() => model.reset());

afterAll(async () => {
  await service?.stop();
  await model?.stop();
});

async function rpc(method: string, input: JsonValue) {
  const reply = await service.client.rpc.call({
    rpcID: "opencode-improved",
    method,
    input,
    location: { directory: service.directory },
  });
  return reply.output;
}

type Metadata = Record<string, JsonValue>;
const meta = (value: Record<string, unknown>): Metadata => value as unknown as Metadata;
const workValue = (record: WorkRecord): JsonValue => record as unknown as JsonValue;

async function create(metadata?: Metadata) {
  return service.client.session.create({
    location: { directory: service.directory },
    ...(metadata === undefined ? {} : { metadata }),
  });
}

function workRecord(sessionID: string, rev: number, withNeed: boolean): WorkRecord {
  return {
    v: 1,
    sessionID,
    rev,
    links: [
      {
        ref: "acme/widget#12",
        kind: "pr",
        title: "Add the card",
        added: 1_700_000_000_000,
        messageID: "msg_link",
        callID: "call_link",
        agent: "Build",
      },
    ],
    needs: withNeed
      ? [
          {
            id: "need_a",
            title: "Pick a route",
            detail: "Use the admin slug",
            messageID: "msg_1",
            callID: "call_1",
            created: 1_700_000_000_001,
            agent: "Build",
          },
        ]
      : [],
  };
}

async function forkableParent() {
  const parent = await create();
  await service.client.session.prompt({ sessionID: parent.id, text: "Fork history" });
  await service.client.experimental.session.wait({ sessionID: parent.id });
  const fork = await service.client.session.fork({ sessionID: parent.id });
  return { parent, fork };
}

test("a work-only write leaves the annotation key byte-identical and ignores expectedRev", async () => {
  const session = await create();
  const annotation = { v: 1, sessionID: session.id, rev: 4, unread: { at: 1_700_000_000_000 } };
  const work = workRecord(session.id, 2, true);
  const seeded = meta({
    other: { nested: ["keep", 7] },
    "opencode-improved": annotation,
    [WORK_KEY]: work,
  });
  await service.client.session.update({ sessionID: session.id, metadata: seeded });

  const reply = await rpc("annotations.apply", {
    sessionID: session.id,
    expectedRev: 999,
    ops: [{ op: "needs.resolve", id: "need_a" }],
  });
  // The record says the user resolved it, so every device can.
  const expectedWork = {
    ...work,
    rev: 3,
    needs: [],
    resolved: [{ id: "need_a", by: "user" as const }],
  };
  expect(reply).toEqual({ annotation, work: expectedWork });

  const saved = await service.client.session.get({ sessionID: session.id });
  expect(JSON.stringify(saved.metadata?.["opencode-improved"])).toBe(JSON.stringify(annotation));
  expect(saved.metadata?.other).toEqual({ nested: ["keep", 7] });
  expect(readWork(saved)).toEqual(expectedWork);
}, 30_000);

test("a work-only batch never creates the annotation key", async () => {
  const session = await create({ other: "keep" });
  const reply = await rpc("annotations.apply", {
    sessionID: session.id,
    ops: [{ op: "needs.resolve", id: "need_missing" }],
  });
  // An unknown id is a no-op: no record is created and the reply reports the unchanged state.
  expect(reply).toEqual({
    annotation: { v: 1, sessionID: session.id, rev: 0 },
    work: { v: 1, sessionID: session.id, rev: 0, links: [], needs: [] },
  });
  const saved = await service.client.session.get({ sessionID: session.id });
  expect(saved.metadata).toEqual({ other: "keep" });
  expect(Object.hasOwn(saved.metadata ?? {}, WORK_KEY)).toBe(false);
  expect(Object.hasOwn(saved.metadata ?? {}, "opencode-improved")).toBe(false);
}, 30_000);

test("a no-op work-only write leaves existing metadata byte-identical and keeps rev", async () => {
  const session = await create({ other: "keep" });
  const work = workRecord(session.id, 2, true);
  const seeded = meta({ other: "keep", [WORK_KEY]: work });
  await service.client.session.update({ sessionID: session.id, metadata: seeded });
  const before = JSON.stringify(
    (await service.client.session.get({ sessionID: session.id })).metadata,
  );
  const reply = await rpc("annotations.apply", {
    sessionID: session.id,
    ops: [{ op: "needs.resolve", id: "need_missing" }],
  });
  expect(reply).toEqual({
    annotation: { v: 1, sessionID: session.id, rev: 0 },
    work,
  });
  const saved = await service.client.session.get({ sessionID: session.id });
  expect(JSON.stringify(saved.metadata)).toBe(before);
  expect(readWork(saved)).toEqual(work);
}, 30_000);

test("an empty ops batch keeps the annotation path: it bumps the annotation and creates no work", async () => {
  const session = await create({ other: "keep" });
  const reply = await rpc("annotations.apply", { sessionID: session.id, ops: [] });
  expect(reply).toEqual({ annotation: { v: 1, sessionID: session.id, rev: 1 } });
  expect(reply).not.toHaveProperty("work");
  const saved = await service.client.session.get({ sessionID: session.id });
  expect(saved.metadata).toEqual({
    other: "keep",
    "opencode-improved": { v: 1, sessionID: session.id, rev: 1 },
  });
  expect(Object.hasOwn(saved.metadata ?? {}, WORK_KEY)).toBe(false);
  // expectedRev still applies on the annotation path.
  await expect(
    rpc("annotations.apply", { sessionID: session.id, expectedRev: 0, ops: [] }),
  ).rejects.toMatchObject({ type: "annotations.policy", data: { code: "stale_rev" } });
}, 30_000);

test("a side-chat.open write leaves the work key intact and returns no work", async () => {
  const { parent, fork } = await forkableParent();
  const work = workRecord(parent.id, 2, true);
  await service.client.session.update({
    sessionID: parent.id,
    metadata: meta({ other: "keep", [WORK_KEY]: work }),
  });
  const before = JSON.stringify(
    (await service.client.session.get({ sessionID: parent.id })).metadata?.[WORK_KEY],
  );
  const reply = await rpc("annotations.apply", {
    sessionID: parent.id,
    expectedRev: 0,
    ops: [{ op: "side-chat.open", sessionID: fork.id }],
  });
  expect(reply).toEqual({
    annotation: { v: 1, sessionID: parent.id, rev: 1, sideChats: [fork.id] },
  });
  const saved = await service.client.session.get({ sessionID: parent.id });
  expect(JSON.stringify(saved.metadata?.[WORK_KEY])).toBe(before);
  expect(readWork(saved)).toEqual(work);
  expect(saved.metadata?.other).toBe("keep");
}, 30_000);

test("a mixed batch applies the annotation and the work op and returns both", async () => {
  const { parent, fork } = await forkableParent();
  const work = workRecord(parent.id, 2, true);
  const annotation = { v: 1, sessionID: parent.id, rev: 5 };
  await service.client.session.update({
    sessionID: parent.id,
    metadata: meta({ "opencode-improved": annotation, [WORK_KEY]: work }),
  });
  const reply = await rpc("annotations.apply", {
    sessionID: parent.id,
    expectedRev: 5,
    ops: [
      { op: "side-chat.open", sessionID: fork.id },
      { op: "needs.resolve", id: "need_a" },
    ],
  });
  expect(reply).toEqual({
    annotation: { v: 1, sessionID: parent.id, rev: 6, sideChats: [fork.id] },
    work: { ...work, rev: 3, needs: [], resolved: [{ id: "need_a", by: "user" as const }] },
  });
  const saved = await service.client.session.get({ sessionID: parent.id });
  expect(saved.metadata?.["opencode-improved"]).toEqual({
    v: 1,
    sessionID: parent.id,
    rev: 6,
    sideChats: [fork.id],
  });
  expect(readWork(saved)).toEqual({
    ...work,
    rev: 3,
    needs: [],
    resolved: [{ id: "need_a", by: "user" as const }],
  });
}, 30_000);

test("concurrent annotation and work-only writes keep both keys", async () => {
  const session = await create();
  const work = workRecord(session.id, 2, true);
  await service.client.session.update({
    sessionID: session.id,
    metadata: meta({ [WORK_KEY]: work }),
  });
  const [one, two] = await Promise.all([
    rpc("annotations.apply", {
      sessionID: session.id,
      ops: [{ op: "unread.set", unread: true }],
    }),
    rpc("annotations.apply", {
      sessionID: session.id,
      ops: [{ op: "needs.resolve", id: "need_a" }],
    }),
  ]);
  expect(one).toMatchObject({
    annotation: {
      v: 1,
      sessionID: session.id,
      rev: 1,
      unread: { at: expect.any(Number) },
    },
  });
  // Serialized with the annotation write: the work-only reply reports the annotation as it stood
  // when its turn came, and never changes it.
  expect(two).toMatchObject({
    annotation: { v: 1, sessionID: session.id },
    work: { ...work, rev: 3, needs: [], resolved: [{ id: "need_a", by: "user" as const }] },
  });
  const saved = await service.client.session.get({ sessionID: session.id });
  expect(saved.metadata?.["opencode-improved"]).toEqual({
    v: 1,
    sessionID: session.id,
    rev: 1,
    unread: { at: expect.any(Number) },
  });
  expect(readWork(saved)).toEqual({
    ...work,
    rev: 3,
    needs: [],
    resolved: [{ id: "need_a", by: "user" as const }],
  });
}, 30_000);

test("a subagent child and a fork read as empty and start their own record", async () => {
  const { parent, fork } = await forkableParent();
  const work = workRecord(parent.id, 3, true);
  await service.client.session.update({
    sessionID: parent.id,
    metadata: meta({ other: "keep", [WORK_KEY]: work }),
  });
  const savedParent = await service.client.session.get({ sessionID: parent.id });
  const child = await service.client.session.create({ parentID: parent.id });
  for (const copy of [child, fork]) {
    // OpenCode copies metadata into a child; a fork starts from the source's current state (no
    // metadata here). Either way the copy reads as empty until it writes its own record.
    expect(readWork(copy)).toBeNull();
    if (copy.metadata?.[WORK_KEY] !== undefined)
      expect(copy.metadata?.[WORK_KEY]).toEqual(workValue(work));
    const reply = await rpc("annotations.apply", {
      sessionID: copy.id,
      ops: [{ op: "needs.resolve", id: "need_a" }],
    });
    // A copied record names the parent, so the copy's own record is empty and the unknown id is a
    // no-op: the copy gets no record until its first real write.
    expect(reply).toEqual({
      annotation: { v: 1, sessionID: copy.id, rev: 0 },
      work: { v: 1, sessionID: copy.id, rev: 0, links: [], needs: [] },
    });
    const stored = await service.client.session.get({ sessionID: copy.id });
    expect(readWork(stored)).toBeNull();
    expect(stored.metadata?.[WORK_KEY]).toEqual(copy.metadata?.[WORK_KEY]);
    if (copy.metadata?.other !== undefined) expect(stored.metadata?.other).toBe("keep");
  }
  expect((await service.client.session.get({ sessionID: parent.id })).metadata).toEqual(
    savedParent.metadata,
  );
}, 30_000);

test("annotations.apply admits only needs.resolve among work ops", async () => {
  const session = await create();
  await expect(
    rpc("annotations.apply", {
      sessionID: session.id,
      ops: [{ op: "work.link", link: { ref: "acme/widget#1", kind: "pr", title: "x" } }],
    }),
  ).rejects.toMatchObject({ type: "rpc.invalid_input" });
  await expect(
    rpc("annotations.apply", {
      sessionID: session.id,
      ops: [{ op: "work.unlink", ref: "acme/widget#1" }],
    }),
  ).rejects.toMatchObject({ type: "rpc.invalid_input" });
  await expect(
    rpc("annotations.apply", {
      sessionID: session.id,
      ops: [{ op: "needs.add", need: { id: "need_x", title: "x", messageID: "m", callID: "c" } }],
    }),
  ).rejects.toMatchObject({ type: "rpc.invalid_input" });
  await expect(
    rpc("annotations.apply", {
      sessionID: session.id,
      ops: [{ op: "needs.resolve", id: "" }],
    }),
  ).rejects.toMatchObject({ type: "rpc.invalid_input" });
  expect((await service.client.session.get({ sessionID: session.id })).metadata ?? {}).toEqual({});
}, 30_000);

test("malformed stored work entries are dropped one by one and the writer rebuilds from the parsed record", async () => {
  const session = await create();
  const work = workRecord(session.id, 4, true);
  await service.client.session.update({
    sessionID: session.id,
    metadata: meta({ other: "keep", [WORK_KEY]: work }),
  });
  const reply = await rpc("annotations.apply", {
    sessionID: session.id,
    ops: [{ op: "needs.resolve", id: "need_a" }],
  });
  expect(reply).toMatchObject({
    work: { v: 1, sessionID: session.id, rev: 5, needs: [] },
  });
  const saved = await service.client.session.get({ sessionID: session.id });
  expect(saved.metadata?.other).toBe("keep");
  expect(readWork(saved)?.links).toEqual(work.links);
}, 30_000);
