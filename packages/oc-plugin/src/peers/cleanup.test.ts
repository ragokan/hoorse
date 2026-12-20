import { expect, test } from "bun:test";
import type { SessionInfo } from "@opencode/client";
import { memoryContext } from "../runtime/fixtures/storage.js";
import { locked } from "../runtime/locks.js";
import { makeClient } from "../runtime/own-service.js";
import { sweepPeerStorage } from "./cleanup.js";
import { admitPeer, received, receiptStatus } from "./delivery.js";
import {
  operationPrefix,
  PEER_SOURCE,
  readOperation,
  RECENT_OPERATIONS,
  requireArchiveSpace,
  reserveOperation,
  saveArchiveRefusal,
  signReceipt,
  type Receipt,
} from "./operations.js";
import { advanceUser, pairKey, RATE_PREFIX, readPair } from "./state.js";

function session(id: string): SessionInfo {
  return {
    id,
    projectID: "project",
    location: { directory: "/work" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: 0 },
  };
}

test("peer storage sweeps bounded pages, keeps live pairs, and skips active keys", async () => {
  const now = 180_000;
  const livePair = pairKey("ses_root", "ses_live");
  const deadPair = pairKey("ses_root", "ses_deleted");
  const busyRate = RATE_PREFIX + "ses_00";
  const recentRate = RATE_PREFIX + "ses_recent";
  const data = new Map<string, unknown>([
    [livePair, { count: 6 }],
    [deadPair, { count: 6 }],
    [recentRate, [{ id: "new", at: now - 59_000 }]],
    ...Array.from({ length: 32 }, (_entry, i): [string, unknown] => [
      RATE_PREFIX + "ses_" + String(i).padStart(2, "0"),
      [{ id: "old", at: now - 60_000 }],
    ]),
  ]);
  const ctx = memoryContext(data);
  const client = {
    session: {
      async get({ sessionID }: { sessionID: string }) {
        if (sessionID === "ses_deleted") throw { _tag: "SessionNotFoundError" };
        return session(sessionID);
      },
    },
  };
  const signal = new AbortController().signal;
  let cursor = await locked(busyRate, () => sweepPeerStorage(ctx, client, {}, now, signal));
  expect(cursor.rate).toBeDefined();
  expect(data.has(busyRate)).toBe(true);
  expect(data.has(deadPair)).toBe(false);
  expect(data.get(livePair)).toEqual({ count: 6 });
  expect(data.size).toBe(19);
  cursor = await sweepPeerStorage(ctx, client, cursor, now, signal);
  cursor = await sweepPeerStorage(ctx, client, cursor, now, signal);
  expect(cursor.rate).toBeUndefined();
  await sweepPeerStorage(ctx, client, cursor, now, signal);
  expect([...data.keys()].sort()).toEqual([livePair, recentRate].sort());
});

test("a peer lookup error other than native not-found cannot remove a live pair", async () => {
  const pair = pairKey("ses_receiver", "ses_sender");
  const data = new Map([[pair, { count: 6 }]]);
  const client = {
    session: {
      async get(): Promise<SessionInfo> {
        throw new Error("read dropped");
      },
    },
  };
  const signal = new AbortController().signal;
  await sweepPeerStorage(memoryContext(data), client, {}, Date.now(), signal);
  expect(data.has(pair)).toBe(true);
});

test("many quota resets retain bounded lookups without losing a live delivery or an archive refusal", async () => {
  const from = "ses_alice";
  const to = "ses_bob";
  const key = pairKey(from, to);
  const prefix = operationPrefix(key);
  const data = new Map<string, unknown>();
  const ctx = memoryContext(data);
  const signal = new AbortController().signal;
  const receipt = (i: number): Receipt => ({
    id: "msg_" + i.toString(16).padStart(26, "0"),
    from,
    to,
  });
  const denied = receipt(0);
  const allowed = receipt(1);
  const missing = receipt(2);
  // Re-read the bounded quota row on each reset, as separate tool calls would.
  for (let i = 0; i < RECENT_OPERATIONS * 4; i++) {
    const pair = await readPair(ctx, key);
    advanceUser(pair, 0, { id: "prompt-" + i, at: i });
    expect(pair.count).toBe(0);
    await reserveOperation(ctx, key, pair, receipt(i), 0);
    if (i === 0) await saveArchiveRefusal(ctx, key, denied, 0);
  }
  expect(await readPair(ctx, key)).toEqual({
    count: 1,
    users: [{ id: "prompt-255", at: 255 }, null],
    slot: 0,
    rotated: true,
  });
  expect((await ctx.storage.scan({ prefix, limit: RECENT_OPERATIONS * 3 })).entries).toHaveLength(
    RECENT_OPERATIONS * 2 + 1,
  );
  expect(await readOperation(ctx, key, denied.id, 0)).toBe("archived");
  expect(await readOperation(ctx, key, allowed.id, 0)).toBeUndefined();
  expect(await readOperation(ctx, key, receipt(RECENT_OPERATIONS * 4 - 1).id, 0)).toBe("recent");

  const row = async (draft: Receipt) => ({
    id: draft.id,
    type: "synthetic" as const,
    time: { created: 0 },
    text: "",
    metadata: {
      source: PEER_SOURCE,
      operationID: draft.id,
      fromSessionID: from,
      toSessionID: to,
      receiptTag: await signReceipt(ctx, draft),
    },
  });
  const forged = {
    ...(await row(missing)),
    metadata: { ...(await row(missing)).metadata, receiptTag: "not-an-oci-receipt" },
  };
  const rows = [await row(denied), forged, await row(allowed)];
  const receiver = session(to);
  let live = receiver;
  const client = makeClient({ url: "http://peer.invalid" });
  client.session = {
    ...client.session,
    async get() {
      return live;
    },
    message: {
      async list() {
        return { data: rows, cursor: {} };
      },
      async get({ messageID }: { messageID: string }) {
        const found = rows.find((entry) => entry.id === messageID);
        if (!found) throw { _tag: "MessageNotFoundError" };
        return found;
      },
    },
    inbox: {
      ...client.session.inbox,
      async list() {
        return [];
      },
    },
  };
  expect(await receiptStatus(ctx, client, allowed, undefined, signal)).toBe("delivered");
  expect(await receiptStatus(ctx, client, missing, undefined, signal)).toBe("not-retained");
  expect(
    await receiptStatus(ctx, client, denied, await readOperation(ctx, key, denied.id, 0), signal),
  ).toBe("archived");
  expect(await received(ctx, client, receiver, from, key, 0, signal)).toBe(true);
  live = { ...receiver, time: { ...receiver.time, archived: 123 } };
  expect(await received(ctx, client, receiver, from, key, 0, signal)).toBe(false);
  live = receiver;
  rows.pop(); // Native reverts can remove the only authorized receipt.
  expect(await received(ctx, client, receiver, from, key, 0, signal)).toBe(false);
  expect((await readPair(ctx, key)).count).toBe(1);
});

test("admission reads the target again before its write and never writes into an archived one", async () => {
  // OpenCode runs an archived session like any other, so the one write that admits and wakes must not reach it.
  const receipt: Receipt = { id: "msg_archived", from: "ses_from", to: "ses_to" };
  const archived = session(receipt.to);
  archived.time.archived = 123;
  const writes: unknown[] = [];
  let refusals = 0;
  const client = makeClient({ url: "http://peer.invalid" });
  client.session = {
    ...client.session,
    async get() {
      return archived;
    },
    async synthetic(input) {
      writes.push(input);
      throw new Error("Wrote into an archived session");
    },
    inbox: {
      ...client.session.inbox,
      async list() {
        return [];
      },
    },
  };
  const outcome = await admitPeer({
    ctx: memoryContext(),
    client,
    receipt,
    input: { sessionID: receipt.to, id: receipt.id, text: "Do not wake the archived target" },
    saveRefusal: async () => {
      refusals++;
    },
    signal: new AbortController().signal,
  });
  expect(outcome).toMatchObject({ status: "archived" });
  expect(writes).toEqual([]);
  expect(refusals).toBe(1);
});

test("archive refusals are never evicted to admit another send and deleted pairs lose their indexes incrementally", async () => {
  const ctx = memoryContext();
  const key = pairKey("ses_from", "ses_to");
  const prefix = operationPrefix(key);
  const pair = await readPair(ctx, key);
  for (let i = 0; i < 64; i++) {
    const draft = { id: "msg_" + i, from: "ses_from", to: "ses_to" };
    await requireArchiveSpace(ctx, key);
    await reserveOperation(ctx, key, pair, draft, 0);
    await saveArchiveRefusal(ctx, key, draft, 0);
  }
  await expect(requireArchiveSpace(ctx, key)).rejects.toThrow("too many archive refusals");
  expect(await readOperation(ctx, key, "msg_0", 0)).toBe("archived");
  const client = {
    session: {
      async get(): Promise<SessionInfo> {
        throw { _tag: "SessionNotFoundError" };
      },
    },
  };
  const signal = new AbortController().signal;
  await sweepPeerStorage(ctx, client, {}, 0, signal);
  expect(await ctx.storage.get(key)).toBeDefined();
  expect((await ctx.storage.scan({ prefix, limit: 256 })).entries).toHaveLength(64 * 3 - 16);
  for (let i = 0; i < 12; i++) await sweepPeerStorage(ctx, client, {}, 0, signal);
  expect(await ctx.storage.get(key)).toBeUndefined();
  expect((await ctx.storage.scan({ prefix })).entries).toEqual([]);
});
