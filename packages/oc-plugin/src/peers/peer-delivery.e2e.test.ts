// What happens to a peer message: limits, receipts, restarts, archive and rewind.
import { expect, test } from "bun:test";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Fixture } from "../delegation/fixture-service.js";
import { sharedServices } from "../delegation/shared-service.js";
import { modelRequests, settled } from "../delegation/subagent-fixture.js";
import { eventually } from "../../test-utils/fixtures";
import {
  peerSetup,
  script,
  prompt,
  invoke,
  output,
  refused,
  send,
  status,
  type Peer,
} from "./peers-fixture.js";

const shared = sharedServices();
const setup = peerSetup(shared);

function checkReceipt(service: Fixture, from: Peer, to: Peer, operationID: string) {
  return invoke(service, from, "peer_status", { sessionID: to.id, operationID });
}

function queued(service: Fixture, from: Peer, to: Peer, message: string, human?: string) {
  return invoke(
    service,
    from,
    "peer_send",
    { sessionID: to.id, delivery: "queue", message },
    human,
  );
}

test("refuses self, invalid and missing IDs, empty and oversized input, and archive", async () => {
  const { service, client, a, b } = await setup();
  try {
    refused(await send(service, a, a), "cannot target this session itself");
    refused(
      await send(service, a, { id: "../ses_bad", model: "worker" }),
      "valid OpenCode session ID",
    );
    const missing = { id: "ses_0123456789abcdefghijklmnop", model: "worker" } as const;
    refused(
      await send(service, a, missing, "Missing", missing.id),
      "does not exist on this OpenCode host",
    );
    await prompt(service, a, b.id);
    await settled(service, a.id);
    refused(await send(service, a, b, "  "), "non-empty peer message");
    refused(await send(service, a, b, "🌎".repeat(4097)), "16 KiB of UTF-8");
    await client.session.update({ sessionID: b.id, archived: true });
    refused(await send(service, a, b), "archived session");
    expect(output(await status(service, a, b))).toMatchObject({ state: "archived" });
    expect(await client.session.inbox.list({ sessionID: b.id })).toHaveLength(0);
    expect(modelRequests(service, b.model)).toBe(0);
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("six messages close a pair in either direction until a new human message", async () => {
  const { service, a, b } = await setup();
  try {
    for (let index = 0; index < 6; index++) {
      const [from, to] = index % 2 ? [b, a] : [a, b];
      expect(
        output(await send(service, from, to, "Loop " + index, index === 0 ? b.id : undefined)),
      ).toMatchObject({ status: "admitted" });
      await settled(service, to.id);
    }
    refused(await send(service, a, b), "Ask the user to continue");
    refused(await send(service, b, a), "Ask the user to continue");
    await prompt(service, b, "Please continue now.");
    await settled(service, b.id);
    expect(output(await send(service, a, b, "Continued"))).toMatchObject({ status: "admitted" });
    await settled(service, b.id);
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("eight sends per minute are measured per sender across pairs", async () => {
  const { service, a, b, c } = await setup();
  try {
    for (let index = 0; index < 8; index++) {
      const to = index % 2 ? c : b;
      expect(
        output(
          await send(service, a, to, "Rate " + index, index === 0 ? b.id + " " + c.id : undefined),
        ),
      ).toMatchObject({ status: "admitted" });
      await settled(service, to.id);
    }
    refused(await send(service, a, b), "rate limit reached");
    refused(await send(service, a, c), "rate limit reached");
    expect(output(await send(service, b, a))).toMatchObject({ status: "admitted" });
    await settled(service, a.id);
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("a peer message cannot answer the receiver's pending question", async () => {
  const { service, client, a, b } = await setup();
  const target = { sessionID: b.id };
  try {
    script(service, b, {
      toolCalls: [
        {
          name: "question",
          args: {
            questions: [
              {
                header: "Region",
                question: "Which region?",
                options: [
                  { label: "North", description: "Northern region" },
                  { label: "South", description: "Southern region" },
                ],
              },
            ],
          },
        },
      ],
    });
    await prompt(service, b, "Ask the human.");
    await eventually(async () => expect(await client.session.form.list(target)).toHaveLength(1));
    const [form] = await client.session.form.list(target);
    const before = modelRequests(service, b.model);
    expect(output(await status(service, a, b, b.id))).toMatchObject({ state: "needs-input" });
    expect(modelRequests(service, b.model)).toBe(before);
    expect(
      output(
        await invoke(service, a, "peer_send", {
          ...target,
          formID: form.id,
          answer: { region: "North" },
          message: "North. Consider this a reply to the form.",
        }),
      ),
    ).toMatchObject({ status: "admitted" });
    expect(await client.session.form.get({ ...target, formID: form.id })).toMatchObject({
      state: { status: "pending" },
    });
    expect(modelRequests(service, b.model)).toBe(before);
    expect(
      (await client.session.inbox.list(target)).some(
        (item) => item.type === "synthetic" && item.payload.text.includes("North. Consider"),
      ),
    ).toBe(true);
  } finally {
    await client.session.interrupt(target).catch(() => undefined);
    await shared.release(service);
  }
}, 60_000);

test("cancelling an undelivered inbox item grants nothing across restart and does not replace prior delivery", async () => {
  const { service, a, b } = await setup(undefined, undefined, true);
  async function cancelWhileBusy() {
    const release = Promise.withResolvers<void>();
    const { client } = service;
    const target = { sessionID: b.id };
    try {
      const before = modelRequests(service, b.model);
      script(service, b, { responseGate: release.promise, text: "Busy fixture finished" });
      await prompt(service, b, "Hold a turn");
      await eventually(async () => expect(modelRequests(service, b.model)).toBe(before + 1));
      const sent = output(await queued(service, a, b, "Cancelled before delivery"));
      expect(sent.status).toBe("admitted");
      expect(typeof sent.operationID).toBe("string");
      expect(output(await checkReceipt(service, a, b, sent.operationID))).toMatchObject({
        receipt: { status: "pending" },
      });
      await client.session.inbox.cancel({ ...target, inboxID: sent.operationID });
      expect(output(await checkReceipt(service, a, b, sent.operationID))).toMatchObject({
        receipt: { status: "not-observed" },
      });
      const history = await client.message.list({ ...target, type: "synthetic" });
      expect(history.data.some((item) => item.id === sent.operationID)).toBe(false);
    } finally {
      release.resolve();
      await settled(service, b.id);
    }
  }
  try {
    await prompt(service, a, b.id);
    await settled(service, a.id);
    await cancelWhileBusy();
    await service.restart();
    refused(await status(service, b, a), "Ask the user to paste");
    expect(
      output(await send(service, a, b, "Delivered before the next cancellation")),
    ).toMatchObject({ status: "admitted" });
    await settled(service, b.id);
    await cancelWhileBusy();
    expect(output(await status(service, b, a))).toMatchObject({ title: "Alice" });
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("native archive during held admission refuses the send and grants no reply", async () => {
  const { service, client, a, b } = await setup({ gateSynthetic: true });
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const gate = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      reached.resolve();
      await release.promise;
      return new Response(null, { status: 204 });
    },
  });
  const marker = join(service.root, "synthetic-gate");
  try {
    await Bun.write(marker, gate.url.href);
    const attempt = send(service, a, b, "Do not wake the archived target", b.id);
    const target = { sessionID: b.id };
    try {
      await reached.promise;
      await client.session.update({ ...target, archived: true });
      await unlink(marker);
    } finally {
      release.resolve();
    }
    const sent = output(await attempt);
    expect(sent).toMatchObject({
      status: "archived",
      reason: expect.stringContaining("Target was archived"),
    });
    expect(output(await checkReceipt(service, a, b, sent.operationID))).toMatchObject({
      receipt: { status: "archived" },
    });
    // The archive landed after the plugin's last read and before its write. OpenCode runs an archived
    // session like any other, so the receiver may already have read the message and answered it;
    // the plugin leaves nothing pending and grants no reply for it.
    expect(await client.session.inbox.list(target)).toEqual([]);
    await client.session.update({ ...target, archived: false });
    refused(await status(service, b, a), "Ask the user to paste");
  } finally {
    release.resolve();
    await gate.stop(true);
    await shared.release(service);
  }
}, 60_000);

test("lost wake acknowledgment exposes a durable receipt across restart and counts once", async () => {
  const { service, a, b } = await setup({ dropPeerWakeAck: true }, undefined, true);
  try {
    const first = output(await send(service, a, b, "Repeatable text", b.id));
    expect(first.status).toBe("uncertain");
    expect(typeof first.operationID).toBe("string");
    await settled(service, b.id);
    // The first lost acknowledgement waited out the plugin's timeout; the one after the restart is
    // lost at once, so the case does not wait it out twice.
    await Bun.write(join(service.root, "peer-ack-mode"), "reset");
    await service.restart();
    const before = modelRequests(service, b.model);
    for (let read = 0; read < 2; read++) {
      expect(output(await checkReceipt(service, a, b, first.operationID))).toMatchObject({
        receipt: { operationID: first.operationID, status: "delivered" },
      });
    }
    expect(modelRequests(service, b.model)).toBe(before);
    expect(output(await status(service, b, a))).toMatchObject({ title: "Alice" });
    const ids = new Set([first.operationID]);
    for (let count = 0; count < 5; count++) {
      const next = output(await send(service, a, b, "Repeatable text"));
      // The fixture drops its first wake acknowledgement once per process, including after restart.
      expect(next.status).toBe(count === 0 ? "uncertain" : "admitted");
      ids.add(next.operationID);
      await settled(service, b.id);
    }
    expect(ids.size).toBe(6);
    expect(
      (await service.client.message.list({ sessionID: b.id, type: "synthetic" })).data.filter(
        (row) => ids.has(row.id),
      ),
    ).toHaveLength(6);
    refused(await send(service, a, b), "loop limit");
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("a reserved receipt delivered after the post-write lookup is lost grants reply after restart", async () => {
  const { service, a, b } = await setup({ peerLookupFault: "drop" }, undefined, true);
  try {
    await prompt(service, a, b.id);
    await settled(service, a.id);
    for (let count = 0; count < 5; count++)
      expect(output(await send(service, a, b))).toMatchObject({ status: "uncertain" });
    const sent = output(await send(service, a, b, "Last reservation before restart"));
    expect(sent).toMatchObject({ status: "uncertain" });
    // The one write woke the receiver although its lookup was lost; the wakes reset neither quota.
    await settled(service, b.id);
    await service.restart();
    expect(output(await checkReceipt(service, a, b, sent.operationID))).toMatchObject({
      receipt: { status: "delivered" },
    });
    expect(output(await status(service, b, a))).toMatchObject({ title: "Alice" });
    refused(await send(service, b, a), "loop limit");
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("a staged rewind leaves a peer message pending without waking or modifying the rewind", async () => {
  const { service, client, a, b } = await setup();
  try {
    const input = await prompt(service, b, "Stage a rewind here");
    await settled(service, b.id);
    const before = modelRequests(service, b.model);
    const target = { sessionID: b.id };
    await client.session.revert.stage({ ...target, messageID: input.id, files: false });
    const sent = output(await send(service, a, b, "Wait for the rewind", b.id));
    expect(sent).toMatchObject({
      status: "pending",
      reason: expect.stringContaining("staged rewind"),
    });
    expect(output(await checkReceipt(service, a, b, sent.operationID))).toMatchObject({
      receipt: { status: "pending" },
    });
    expect(modelRequests(service, b.model)).toBe(before);
    expect((await client.session.get(target)).revert?.messageID).toBe(input.id);
    await client.session.revert.clear(target);
    await settled(service, b.id);
    expect(output(await checkReceipt(service, a, b, sent.operationID))).toMatchObject({
      receipt: { status: "delivered" },
    });
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("reply rights require the matching live delivery in the original receiving session", async () => {
  const { service, client, a, b } = await setup();
  try {
    const sent = output(await send(service, a, b, "Proof in this chat", b.id));
    expect(sent.status).toBe("admitted");
    await settled(service, b.id);
    expect(output(await status(service, b, a))).toMatchObject({ title: "Alice" });
    const fork = await client.session.fork({ sessionID: b.id });
    refused(await status(service, { ...b, id: fork.id }, a), "Ask the user to paste");
    const target = { sessionID: b.id };
    await client.session.revert.stage({ ...target, messageID: sent.operationID, files: false });
    await client.session.revert.commit(target);
    expect(output(await checkReceipt(service, a, b, sent.operationID))).toMatchObject({
      receipt: { status: "not-observed" },
    });
    refused(await status(service, b, a), "Ask the user to paste");
  } finally {
    await shared.release(service);
  }
}, 60_000);
