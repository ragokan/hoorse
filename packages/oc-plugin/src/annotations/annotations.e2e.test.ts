import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { startOpenCode, type OpenCodeService, registerService } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import type { JsonValue } from "@opencode/client";
import { readAnnotation } from "./record";
import { waitFor } from "../../test-utils/bun";

let service: OpenCodeService;
let model: ReturnType<typeof startFakeModel>;
// The folders of the current case: one service serves the file, and each case gets two Locations of
// its own (one case removes its folder), so no case sees another's sessions.
let project: string;
let other: string;
let generation = 0;

beforeAll(async () => {
  model = startFakeModel({ turns: [{ text: "First answer" }, { text: "Second answer" }] });
  service = await startOpenCode({
    config: model.config,
    plugins: [join(import.meta.dir, "../..")],
  });
  await registerService(service);
}, 30_000);

beforeEach(async () => {
  model.reset();
  generation++;
  project = join(service.root, `project-${generation}`);
  other = join(service.root, `other-${generation}`);
  await mkdir(project);
  await mkdir(other);
  await service.client.plugin.list({ location: { directory: project } });
  await service.client.plugin.list({ location: { directory: other } });
}, 30_000);

afterAll(async () => {
  await service?.stop();
  await model?.stop();
});

async function rpc(method: string, input: JsonValue, directory = project) {
  const reply = await service.client.rpc.call({
    rpcID: "opencode-improved",
    method,
    input,
    location: { directory },
  });
  return reply.output;
}

test("concurrent annotation writers retain Side chats, unread and other metadata", async () => {
  const session = await service.client.session.create({
    location: { directory: project },
    metadata: { other: { nested: ["keep", 7] } },
  });
  await service.client.session.prompt({ sessionID: session.id, text: "Fork history" });
  await service.client.experimental.session.wait({ sessionID: session.id });
  const fork = await service.client.session.fork({ sessionID: session.id });
  await service.client.session.update({
    sessionID: session.id,
    metadata: {
      ...session.metadata,
      "opencode-improved": { v: 1, sessionID: session.id, rev: 0, unused: "inert" },
    },
  });
  const [one, two] = await Promise.all([
    rpc("annotations.apply", {
      sessionID: session.id,
      ops: [{ op: "side-chat.open", sessionID: fork.id }],
    }),
    rpc(
      "annotations.apply",
      {
        sessionID: session.id,
        ops: [{ op: "unread.set", unread: true }],
      },
      other,
    ),
  ]);
  expect(one).toMatchObject({ annotation: { sessionID: session.id, sideChats: [fork.id] } });
  expect(two).toMatchObject({
    annotation: { sessionID: session.id, unread: { at: expect.any(Number) } },
  });
  expect((await service.client.session.get({ sessionID: session.id })).metadata).toEqual({
    other: { nested: ["keep", 7] },
    "opencode-improved": {
      v: 1,
      sessionID: session.id,
      rev: 2,
      sideChats: [fork.id],
      unread: { at: expect.any(Number) },
    },
  });
}, 30_000);

test("malformed owned annotations are refused without overwriting metadata", async () => {
  const session = await service.client.session.create({
    location: { directory: project },
  });
  const metadata = {
    other: "preserve",
    "opencode-improved": { v: 1, sessionID: session.id, rev: 3, unread: { at: "invalid" } },
  };
  await service.client.session.update({ sessionID: session.id, metadata });
  await expect(
    rpc("annotations.apply", {
      sessionID: session.id,
      ops: [{ op: "unread.set", unread: true }],
    }),
  ).rejects.toMatchObject({ type: "annotations.policy", data: { code: "invalid_annotation" } });
  expect((await service.client.session.get({ sessionID: session.id })).metadata).toEqual(metadata);
}, 30_000);

test("unread edits honor revisions and refuse missing sessions", async () => {
  const session = await service.client.session.create({
    location: { directory: project },
  });
  await rpc("annotations.apply", {
    sessionID: session.id,
    expectedRev: 0,
    ops: [{ op: "unread.set", unread: true }],
  });
  await expect(
    rpc("annotations.apply", {
      sessionID: session.id,
      expectedRev: 0,
      ops: [{ op: "unread.set", unread: false }],
    }),
  ).rejects.toMatchObject({ type: "annotations.policy", data: { code: "stale_rev" } });
  expect(
    await rpc("annotations.apply", {
      sessionID: session.id,
      expectedRev: 1,
      ops: [{ op: "unread.set", unread: false }],
    }),
  ).toEqual({ annotation: { v: 1, sessionID: session.id, rev: 2 } });
  await expect(
    rpc("annotations.apply", {
      sessionID: "ses_missing",
      ops: [{ op: "unread.set", unread: true }],
    }),
  ).rejects.toMatchObject({ type: "annotations.policy", data: { code: "session_not_found" } });
}, 30_000);

test("children and native forks keep copied annotations inert and start their own revision", async () => {
  const parent = await service.client.session.create({
    location: { directory: project },
    metadata: { other: "preserved" },
  });
  await service.client.session.prompt({ sessionID: parent.id, text: "Fork history" });
  await service.client.experimental.session.wait({ sessionID: parent.id });
  await rpc("annotations.apply", {
    sessionID: parent.id,
    ops: [{ op: "unread.set", unread: true }],
  });
  const saved = await service.client.session.get({ sessionID: parent.id });
  const child = await service.client.session.create({ parentID: parent.id });
  const fork = await service.client.session.fork({ sessionID: parent.id });
  for (const copy of [child, fork]) {
    expect(copy.metadata).toEqual(saved.metadata);
    expect(readAnnotation(copy)).toBeUndefined();
    expect(
      await rpc("annotations.apply", {
        sessionID: copy.id,
        expectedRev: 0,
        ops: [{ op: "unread.set", unread: false }],
      }),
    ).toEqual({ annotation: { v: 1, sessionID: copy.id, rev: 1 } });
    expect((await service.client.session.get({ sessionID: copy.id })).metadata?.other).toBe(
      "preserved",
    );
  }
  expect((await service.client.session.get({ sessionID: parent.id })).metadata).toEqual(
    saved.metadata,
  );
}, 30_000);

test("open Side chats are revisioned and disappear when closed, archived or deleted elsewhere", async () => {
  const parent = await service.client.session.create({
    location: { directory: project },
    metadata: { other: "keep" },
  });
  await service.client.session.prompt({ sessionID: parent.id, text: "Fork history" });
  await service.client.experimental.session.wait({ sessionID: parent.id });
  const fork = await service.client.session.fork({ sessionID: parent.id });
  const apply = (op: string, expectedRev: number) =>
    rpc("annotations.apply", {
      sessionID: parent.id,
      expectedRev,
      ops: [{ op, sessionID: fork.id }],
    });
  expect(await apply("side-chat.open", 0)).toEqual({
    annotation: { v: 1, sessionID: parent.id, rev: 1, sideChats: [fork.id] },
  });
  await expect(apply("side-chat.close", 0)).rejects.toMatchObject({
    type: "annotations.policy",
    data: { code: "stale_rev" },
  });
  expect(await apply("side-chat.close", 1)).toEqual({
    annotation: { v: 1, sessionID: parent.id, rev: 2 },
  });
  await apply("side-chat.open", 2);
  await service.client.session.update({ sessionID: fork.id, archived: true });
  await waitFor(async () => {
    const saved = await service.client.session.get({ sessionID: parent.id });
    expect(saved.metadata?.["opencode-improved"]).toEqual({ v: 1, sessionID: parent.id, rev: 4 });
  });
  const deleted = await service.client.session.fork({ sessionID: parent.id });
  await rpc("annotations.apply", {
    sessionID: parent.id,
    expectedRev: 4,
    ops: [{ op: "side-chat.open", sessionID: deleted.id }],
  });
  await service.client.session.remove({ sessionID: deleted.id });
  await waitFor(async () => {
    const saved = await service.client.session.get({ sessionID: parent.id });
    expect(saved.metadata?.["opencode-improved"]).toEqual({ v: 1, sessionID: parent.id, rev: 6 });
    expect(saved.metadata?.other).toBe("keep");
  });
}, 30_000);

test("open Side chat IDs must identify a native fork of this parent", async () => {
  const parent = await service.client.session.create({
    location: { directory: project },
    metadata: { other: "unchanged" },
  });

  const child = await service.client.session.create({ parentID: parent.id });
  for (const sessionID of [parent.id, child.id, "ses_missing"]) {
    await expect(
      rpc("annotations.apply", {
        sessionID: parent.id,
        expectedRev: 0,
        ops: [{ op: "side-chat.open", sessionID }],
      }),
    ).rejects.toMatchObject({ type: "annotations.policy", data: { code: "invalid_side_chat" } });
  }
  expect((await service.client.session.get({ sessionID: parent.id })).metadata).toEqual({
    other: "unchanged",
  });
}, 30_000);

test("Side chat observation survives removal of the folder that first opened it", async () => {
  const parent = await service.client.session.create({ location: { directory: other } });
  await service.client.session.prompt({ sessionID: parent.id, text: "Fork history" });
  await service.client.experimental.session.wait({ sessionID: parent.id });
  const fork = await service.client.session.fork({ sessionID: parent.id });
  await rpc("annotations.apply", {
    sessionID: parent.id,
    expectedRev: 0,
    ops: [{ op: "side-chat.open", sessionID: fork.id }],
  });
  expect(
    (await service.client.session.get({ sessionID: parent.id })).metadata?.["opencode-improved"],
  ).toMatchObject({ sideChats: [fork.id] });
  await service.client.debug.location.evict({ location: { directory: project } });
  await rm(project, { recursive: true });
  await service.client.session.update({ sessionID: fork.id, archived: true });
  await waitFor(
    async () => {
      expect(
        (await service.client.session.get({ sessionID: parent.id })).metadata?.[
          "opencode-improved"
        ],
      ).toEqual({ v: 1, sessionID: parent.id, rev: 2 });
    },
    { timeout: 3000 },
  );
}, 30_000);

test("opens descendant forks in their outer session and refuses unrelated forks", async () => {
  const parent = await service.client.session.create({
    location: { directory: project },
  });
  const child = await service.client.session.create({ parentID: parent.id });
  const grandchild = await service.client.session.create({ parentID: child.id });
  for (const source of [child, grandchild]) {
    await service.client.session.prompt({ sessionID: source.id, text: "Answer before forking" });
    await service.client.experimental.session.wait({ sessionID: source.id });
    const fork = await service.client.session.fork({ sessionID: source.id });
    await rpc("annotations.apply", {
      sessionID: parent.id,
      ops: [{ op: "side-chat.open", sessionID: fork.id }],
    });
    expect(
      readAnnotation(await service.client.session.get({ sessionID: parent.id }))?.sideChats,
    ).toContain(fork.id);
    const otherParent = await service.client.session.create({});
    await expect(
      rpc("annotations.apply", {
        sessionID: otherParent.id,
        ops: [{ op: "side-chat.open", sessionID: fork.id }],
      }),
    ).rejects.toMatchObject({ type: "annotations.policy", data: { code: "invalid_side_chat" } });
  }
}, 30_000);

test("legacy background and parent metadata do not affect unread updates", async () => {
  const session = await service.client.session.create({
    location: { directory: project },
  });
  await service.client.session.update({
    sessionID: session.id,
    metadata: {
      other: "preserved",
      "opencode-improved": {
        v: 1,
        sessionID: session.id,
        rev: 2,
        background: true,
        parent: { hostID: "old-host", sessionID: "ses_old", depth: 1 },
        unread: { at: 12 },
      },
    },
  });
  const read = () => service.client.session.get({ sessionID: session.id });
  expect(readAnnotation(await read())).toEqual({
    v: 1,
    sessionID: session.id,
    rev: 2,
    unread: { at: 12 },
  });
  await expect(
    rpc("annotations.apply", {
      sessionID: session.id,
      ops: [{ op: "background.set", background: false }],
    }),
  ).rejects.toMatchObject({ type: "rpc.invalid_input" });
  expect(
    await rpc("annotations.apply", {
      sessionID: session.id,
      expectedRev: 2,
      ops: [{ op: "unread.set", unread: false }],
    }),
  ).toEqual({ annotation: { v: 1, sessionID: session.id, rev: 3 } });
  const stored = await read();
  expect(stored.metadata).toMatchObject({ other: "preserved" });
  expect(readAnnotation(stored)).toEqual({ v: 1, sessionID: session.id, rev: 3 });
}, 30_000);

test("SQLite marks preserve native recency, require a settled stay, and clear on lifecycle changes", async () => {
  const { client, directory, url, password } = service;
  const session = await client.session.create({
    location: { directory },
    metadata: { other: "keep" },
  });
  const id = session.id;
  const apply = (action: JsonValue) => rpc("marks.apply", { sessionID: id, action });
  const snapshot = () => rpc("marks.snapshot", {});
  await expect(apply({ op: "done.set", stay: session.time.created })).rejects.toMatchObject({
    type: "annotations.policy",
    data: { code: "not_idle" },
  });
  expect(await snapshot()).toMatchObject({ revision: 0, rows: [] });

  await apply({ op: "pin.move", pinnedAt: 0.5 });
  expect(await snapshot()).toMatchObject({ revision: 0, rows: [] });
  await apply({ op: "pin.set", pinned: true });
  await apply({ op: "pin.move", pinnedAt: 0.5 });
  expect(await snapshot()).toMatchObject({
    revision: 2,
    rows: [{ sessionID: id, pinnedAt: 0.5, doneStay: null }],
  });
  expect(await client.session.get({ sessionID: id })).toMatchObject({
    metadata: session.metadata,
    time: { updated: session.time.updated },
  });

  await client.session.prompt({ sessionID: id, text: "Finish this turn" });
  await client.experimental.session.wait({ sessionID: id });
  const finished = await client.session.get({ sessionID: id });
  const { created, busy = 0, idle } = finished.time;
  expect(idle).toBeGreaterThan(0);
  const viewed = await fetch(`${url}/api/session/${id}/view`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ idle }),
  });
  expect(viewed.status).toBe(204);
  const beforeDone = await client.session.get({ sessionID: id });
  const boundary = Math.max(created, busy, idle!);
  await apply({ op: "done.set", stay: boundary });
  expect(await snapshot()).toMatchObject({
    revision: 3,
    rows: [{ sessionID: id, pinnedAt: 0.5, doneStay: boundary }],
  });
  expect(await client.session.get({ sessionID: id })).toEqual(beforeDone);

  await client.session.update({ sessionID: id, archived: true });
  await waitFor(async () => expect(await snapshot()).toMatchObject({ revision: 4, rows: [] }));
  await client.session.update({ sessionID: id, archived: false });
  expect(await snapshot()).toMatchObject({ rows: [] });

  await apply({ op: "pin.set", pinned: true });
  await client.session.remove({ sessionID: id });
  await waitFor(async () => expect(await snapshot()).toMatchObject({ rows: [] }));
}, 30_000);
