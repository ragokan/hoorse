import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { SessionInfo } from "@opencode/client";
import { join } from "node:path";
import { waitFor } from "../../test-utils/bun";
import type { Fixture } from "../delegation/fixture-service";
import { sharedServices } from "../delegation/shared-service";
import { reported } from "../../test-utils/fixtures";
import { readAnnotation } from "./record";

const shared = sharedServices();

const notice = {
  role: "user",
  content: `<side-chat-notice>
This conversation is a Side chat.
The user opened it beside the original conversation, in a side panel, to talk without interrupting it while the original keeps working. Answer the user's messages here. The original still owns its task: don't continue it, redo it, or change what it is working on unless the user asks you to in this chat.
</side-chat-notice>`,
};
const isForkNotice = (message: { content: string }) => message.content.startsWith("<fork-notice>");
// A restarted service reconciles Side chats in the background: about 2-3 s here, and 9-31 s measured on a
// starved host (load above 25), where the 10 s it had failed.
const reconciliationTimeout = { timeout: 30_000 };
// A case that restarts its service adds the start, the restart and that reconciliation.
const restartTimeout = 90_000;
const storedAnnotationPrefix = `plugin:${Buffer.from("opencode-improved", "utf16le").swap16().toString("hex")}:annotations/`;
const transcript = (request: Fixture["model"]["requests"][number]) =>
  (request.body as { messages: { role: string; content: string }[] }).messages;

async function prompt(service: Fixture, sessionID: string, text: string) {
  const before = service.model.requests.length;
  await service.client.session.prompt({ sessionID, text });
  await service.client.experimental.session.wait({ sessionID });
  const request = service.model.requests
    .slice(before)
    .findLast((entry) => entry.kind === "primary");
  expect(request).toBeDefined();
  return transcript(request!);
}

async function seed(service: Fixture, parentID?: string) {
  const parent = await service.client.session.create({
    parentID,
    title: "Parent",
    location: { directory: service.directory },
  });
  const messages = await prompt(service, parent.id, "Original question");
  return { parent, messages };
}

async function annotate(
  service: Fixture,
  parent: SessionInfo,
  fork: SessionInfo,
  op: "open" | "close" = "open",
) {
  await service.client.rpc.call({
    rpcID: "opencode-improved",
    method: "annotations.apply",
    input: { sessionID: parent.id, ops: [{ op: `side-chat.${op}`, sessionID: fork.id }] },
    location: { directory: service.directory },
  });
}

// Seed only the isolated OpenCode database while its service is stopped.
function seedStoredEdges(
  service: Fixture,
  edges: Record<string, string | number>,
  replace = false,
) {
  using db = new Database(join(service.root, "opencode.db"));
  if (replace) db.run("DELETE FROM kv WHERE key LIKE ?", [storedAnnotationPrefix + "%"]);
  const now = Date.now();
  for (const [key, value] of Object.entries(edges)) {
    db.run("INSERT INTO kv (key, value, time_created, time_updated) VALUES (?, ?, ?, ?)", [
      storedAnnotationPrefix + key,
      JSON.stringify(value),
      now,
      now,
    ]);
  }
}

test(
  "a stored reverse reference alone does not enable the notice; reopening does",
  async () => {
    const service = await shared.fresh();
    try {
      const { parent } = await seed(service);
      const { client } = service;
      const location = { directory: service.directory };
      const sideChat = await client.session.fork({ sessionID: parent.id });
      const ordinary = await client.session.fork({ sessionID: parent.id });
      const unrelated = await client.session.create({ location });
      for (const [owner, fork] of [
        [parent, sideChat],
        [unrelated, ordinary],
      ] as const) {
        await client.session.update({
          sessionID: owner.id,
          metadata: {
            "opencode-improved": { v: 1, sessionID: owner.id, rev: 1, sideChats: [fork.id] },
          },
        });
      }

      // 2d7aede98 persisted an owned annotation and a single reverse reference.
      await service.stopForRestart();
      seedStoredEdges(service, { [`side-chats/${sideChat.id}`]: parent.id }, true);
      await service.restart();
      await service.client.rpc.call({
        rpcID: "opencode-improved",
        method: "annotations.reconcile_side_chats",
        input: {},
        location,
      });
      expect(
        readAnnotation(await service.client.session.get({ sessionID: parent.id }))?.sideChats,
      ).toEqual([sideChat.id]);
      const before = await prompt(service, sideChat.id, "Legacy Side chat before reopen");
      const ordinaryInput = await prompt(
        service,
        ordinary.id,
        "Ordinary fork with unrelated metadata",
      );
      await annotate(service, parent, sideChat);
      expect(await prompt(service, sideChat.id, "Legacy Side chat after reopen")).toContainEqual(
        notice,
      );
      expect({
        legacyBeforeReopen: before.filter((message) => message.content === notice.content).length,
        ordinary: ordinaryInput.filter((message) => message.content === notice.content).length,
      }).toEqual({ legacyBeforeReopen: 0, ordinary: 0 });
    } finally {
      await shared.release(service);
    }
  },
  restartTimeout,
);

test(
  "malformed current reverse references do not block reconnect or later native events",
  async () => {
    const service = await shared.fresh({ problems: true });
    try {
      const location = { directory: service.directory };
      const { parent: archivedOwner } = await seed(service);
      const archivedFork = await service.client.session.fork({ sessionID: archivedOwner.id });
      await annotate(service, archivedOwner, archivedFork);
      await service.client.session.update({ sessionID: archivedFork.id, archived: true });
      const { parent: liveOwner } = await seed(service);
      const liveFork = await service.client.session.fork({ sessionID: liveOwner.id });
      await annotate(service, liveOwner, liveFork);
      await service.stopForRestart();

      // Sort before generated ses_ IDs, so the malformed rows are read first on reconnect.
      const oversizedOwner = "ses_A" + "x".repeat(100 * 1024);
      const oversizedFork = "ses_B" + "中".repeat(100);
      const tooLongForRouter = "ses_C" + "x".repeat(96);
      const now = Date.now();
      const malformed: Record<string, string | number> = {
        [`side-chat-owners/ses_A/${tooLongForRouter}`]: now,
        [`side-chat-owners/${encodeURIComponent(oversizedFork)}/${liveOwner.id}`]: now,
        [`side-chat-owners/${liveFork.id}/${oversizedOwner}`]: now,
      };
      seedStoredEdges(service, malformed);
      await service.restart();
      const { client } = service;
      await client.agent.list({ location });
      await waitFor(async () => {
        const owner = await client.session.get({ sessionID: archivedOwner.id });
        expect(readAnnotation(owner)?.sideChats).toBeUndefined();
      }, reconciliationTimeout);

      expect(await prompt(service, liveFork.id, "Live Side chat before archive")).toContainEqual(
        notice,
      );
      await client.session.update({ sessionID: liveFork.id, archived: true });
      await waitFor(async () => {
        const owner = await client.session.get({ sessionID: liveOwner.id });
        expect(readAnnotation(owner)?.sideChats).toBeUndefined();
      }, reconciliationTimeout);
      await client.session.update({ sessionID: liveFork.id, archived: false });
      expect(await prompt(service, liveFork.id, "Restored without reopening")).not.toContainEqual(
        notice,
      );
      await waitFor(async () => {
        const { problems } = await reported(client, location.directory);
        expect(problems.filter((item) => item.code === "side_chat.invalid_reference")).toEqual([
          expect.objectContaining({ message: "Skipped a malformed stored Side chat reference." }),
        ]);
      }, reconciliationTimeout);
    } finally {
      await shared.release(service);
    }
  },
  restartTimeout,
);

test("adds one model-only notice after the native fork notice on both turns", async () => {
  const service = await shared();
  try {
    const { client } = service;
    const { parent, messages: parentInput } = await seed(service);
    const fork = await client.session.fork({ sessionID: parent.id });
    const beforeOpen = service.model.requests.length;
    await annotate(service, parent, fork);
    expect(service.model.requests).toHaveLength(beforeOpen);
    expect((await client.session.active())[fork.id]).toBeUndefined();
    expect(
      (await client.session.inbox.list({ sessionID: fork.id })).map((item) => item.id),
    ).toEqual([`msg_fork_notice_${fork.id}`]);
    const first = await prompt(service, fork.id, "Side chat first question");
    const second = await prompt(service, fork.id, "Side chat second question");
    const position = first.findIndex(isForkNotice) + 1;
    expect(position).toBeGreaterThan(0);
    expect(first[position]).toEqual(notice);
    expect(second[position]).toEqual(notice);
    for (const input of [first, second])
      expect(input.filter((message) => message.content === notice.content)).toHaveLength(1);
    expect(first[position + 1]).toEqual({ role: "user", content: "Side chat first question" });
    expect(JSON.stringify(first.slice(0, parentInput.length))).toBe(JSON.stringify(parentInput));
    expect(JSON.stringify(second.slice(0, first.length))).toBe(JSON.stringify(first));
    expect(await client.message.list({ sessionID: fork.id, type: "synthetic" })).toMatchObject({
      data: [{ id: `msg_fork_notice_${fork.id}` }],
    });
    expect(JSON.stringify(await client.message.list({ sessionID: fork.id }))).not.toContain(
      "<side-chat-notice>",
    );
    expect(await client.session.inbox.list({ sessionID: fork.id })).toEqual([]);

    for (const source of [parent, fork]) {
      const ordinary = await client.session.fork({ sessionID: source.id });
      expect(await prompt(service, ordinary.id, "Ordinary fork question")).not.toContainEqual(
        notice,
      );
    }
    await annotate(service, parent, fork, "close");
    expect(await prompt(service, fork.id, "Question after close")).not.toContainEqual(notice);
  } finally {
    await shared.release(service);
  }
}, 30_000);

test("when the fork notice is absent, inserts before the first local message, past inherited history", async () => {
  const service = await shared();
  try {
    const { client } = service;
    const { parent } = await seed(service);
    const inherited = await client.session.fork({ sessionID: parent.id });
    const inheritedInput = await prompt(service, inherited.id, "Inherited question");
    const fork = await client.session.fork({ sessionID: inherited.id });
    await client.session.inbox.cancel({
      sessionID: fork.id,
      inboxID: `msg_fork_notice_${fork.id}`,
    });
    const early = await prompt(service, fork.id, "Question before registration");
    expect(early).not.toContainEqual(notice);
    await annotate(service, inherited, fork);
    const input = await prompt(service, fork.id, "Question after registration");
    const position = early.length - 1;
    expect(JSON.stringify(input.slice(0, inheritedInput.length))).toBe(
      JSON.stringify(inheritedInput),
    );
    expect(input.slice(position, position + 2)).toEqual([
      notice,
      { role: "user", content: "Question before registration" },
    ]);
    expect(input.filter(isForkNotice)).toHaveLength(1);
    expect(input.filter((message) => message.content === notice.content)).toHaveLength(1);

    let before = service.model.requests.length;
    await client.session.generate({ sessionID: fork.id, prompt: "One-shot question" });
    expect(service.model.requests).toHaveLength(before + 1);
    expect(transcript(service.model.requests[before]!)).not.toContainEqual(notice);
    before = service.model.requests.length;
    await client.session.compact({ sessionID: fork.id });
    await client.experimental.session.wait({ sessionID: fork.id });
    const compaction = service.model.requests
      .slice(before)
      .find((request) => request.kind === "compaction");
    expect(compaction).toBeDefined();
    expect(transcript(compaction!)).not.toContainEqual(notice);
    const next = await prompt(service, fork.id, "Question after compaction");
    expect(next.filter((message) => message.content === notice.content)).toHaveLength(1);
  } finally {
    await shared.release(service);
  }
}, 30_000);

test(
  "uses the existing membership after restart and stops after archive",
  async () => {
    const service = await shared.fresh();
    try {
      const { parent } = await seed(service);
      const fork = await service.client.session.fork({ sessionID: parent.id });
      await annotate(service, parent, fork);
      const previousPID = service.pid;
      await service.restart();
      expect(service.pid).not.toBe(previousPID);
      const { client } = service;
      expect(readAnnotation(await client.session.get({ sessionID: parent.id }))?.sideChats).toEqual(
        [fork.id],
      );
      const messages = await prompt(service, fork.id, "First prompt after restart");
      expect(messages[messages.findIndex(isForkNotice) + 1]).toEqual(notice);

      await client.session.update({ sessionID: fork.id, archived: true });
      await waitFor(async () => {
        expect(
          readAnnotation(await client.session.get({ sessionID: parent.id }))?.sideChats,
        ).toBeUndefined();
      }, reconciliationTimeout);
      await client.session.update({ sessionID: fork.id, archived: false });
      expect(await prompt(service, fork.id, "Prompt after native restore")).not.toContainEqual(
        notice,
      );
    } finally {
      await shared.release(service);
    }
  },
  restartTimeout,
);

test("closing one owner keeps the other owner's notice even after deleting the fork source", async () => {
  const service = await shared();
  try {
    const outer = await service.client.session.create({
      location: { directory: service.directory },
    });
    const { parent } = await seed(service, outer.id);
    const fork = await service.client.session.fork({ sessionID: parent.id });
    await annotate(service, outer, fork);
    await annotate(service, parent, fork);
    await annotate(service, parent, fork, "close");
    expect(await prompt(service, fork.id, "Still open beside the outer session")).toContainEqual(
      notice,
    );
    await service.client.session.remove({ sessionID: parent.id });
    expect(
      readAnnotation(await service.client.session.get({ sessionID: outer.id }))?.sideChats,
    ).toEqual([fork.id]);
    expect(await prompt(service, fork.id, "The fork source has been deleted")).toContainEqual(
      notice,
    );
    await annotate(service, outer, fork, "close");
    expect(await prompt(service, fork.id, "No owner remains")).not.toContainEqual(notice);
  } finally {
    await shared.release(service);
  }
}, 30_000);

test.each([
  ["archive", "with a clean index"],
  ["delete", "with a clean index"],
  ["archive", "with a malformed entry"],
  ["delete", "with a malformed entry"],
] as const)(
  "native fork %s closes every owning tab %s",
  async (operation, indexState) => {
    const service = await (indexState === "with a malformed entry" ? shared.fresh() : shared());
    try {
      const location = { directory: service.directory };
      const outer = await service.client.session.create({ location });
      const { parent } = await seed(service, outer.id);
      const fork = await service.client.session.fork({ sessionID: parent.id });
      await Promise.all([annotate(service, outer, fork), annotate(service, parent, fork)]);
      expect(await prompt(service, fork.id, "While both tabs are open")).toContainEqual(notice);

      let unregistered: SessionInfo | undefined;
      if (indexState === "with a malformed entry") {
        const { client } = service;
        unregistered = await client.session.create({ location });
        await client.session.update({
          sessionID: unregistered.id,
          metadata: {
            "opencode-improved": { v: 1, sessionID: unregistered.id, rev: 1, sideChats: [fork.id] },
          },
        });
        await service.stopForRestart();
        seedStoredEdges(service, {
          [`side-chat-owners/${fork.id}/%invalid`]: Date.now(),
          [`side-chat-owners/${fork.id}/${unregistered.id}`]: 0,
        });
        await service.restart();
        await service.client.agent.list({ location });
      }
      const before = await prompt(service, fork.id, "Both tabs are still open");
      const { client } = service;
      if (operation === "archive")
        await client.session.update({ sessionID: fork.id, archived: true });
      else await client.session.remove({ sessionID: fork.id });
      await waitFor(async () => {
        for (const owner of [parent, outer]) {
          expect(
            readAnnotation(await client.session.get({ sessionID: owner.id }))?.sideChats,
          ).toBeUndefined();
        }
      }, reconciliationTimeout);
      expect(before).toContainEqual(notice);
      if (unregistered) {
        const owner = await client.session.get({ sessionID: unregistered.id });
        expect(readAnnotation(owner)?.sideChats).toEqual([fork.id]);
      }
      if (operation === "archive") {
        await client.session.update({ sessionID: fork.id, archived: false });
        expect(
          await prompt(service, fork.id, "Restored without reopening a tab"),
        ).not.toContainEqual(notice);
      }
    } finally {
      await shared.release(service);
    }
  },
  restartTimeout,
);
