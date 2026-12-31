import { AsyncLocalStorage } from "node:async_hooks";
import { expect, test } from "bun:test";
import type { SessionOutboundMessage } from "@hoorse/protocol/messages";
import { SessionDelivery } from "./index.js";

const pong = (requestId: string): SessionOutboundMessage => ({
  type: "pong",
  payload: { requestId, clientSentAt: 1, serverReceivedAt: 1, serverSentAt: 1 },
});

test("a request answers only itself, and only while it runs", async () => {
  const sent: SessionOutboundMessage[] = [];
  const delivery = new SessionDelivery((message) => void sent.push(message));
  const other = new SessionDelivery((message) => void sent.push(message));
  let late!: () => boolean;
  const answer = async (requestId: string) => {
    await Promise.resolve();
    expect(delivery.reply(pong(requestId))).toBe(true);
    expect(delivery.reply(pong("someone-else"))).toBe(false);
    expect(other.reply(pong(requestId))).toBe(false);
    late = AsyncLocalStorage.bind(() => delivery.reply(pong(requestId)));
  };
  await Promise.all(
    ["one", "two"].map((requestId) =>
      delivery.request({ type: "ping", requestId }, () => answer(requestId)),
    ),
  );
  expect(delivery.reply(pong("one"))).toBe(false);
  expect(late()).toBe(true);
  expect(sent).toEqual([pong("one"), pong("two")]);
  await delivery.close();
  await other.close();
});

test("close finishes with a paused request and late work sees cancellation without leaking a reply", async () => {
  const sent: SessionOutboundMessage[] = [];
  const delivery = new SessionDelivery((message) => void sent.push(message));
  const paused = Promise.withResolvers<void>();
  let stopped = false;
  const stop = () => {
    stopped = true;
  };
  const request = delivery.request({ type: "ping", requestId: "pending" }, async () => {
    const owner = delivery.begin("test", stop);
    await paused.promise;
    expect(owner.signal.aborted).toBe(true);
    expect(delivery.reply(pong("pending"))).toBe(true);
    expect(() => delivery.begin("test", stop)).toThrow("Subscription source is closed");
  });
  const closing = delivery.close();
  const turn = Bun.sleep(0).then(() => "blocked");
  const outcome = await Promise.race([closing.then(() => "closed"), turn]);
  paused.resolve();
  await request;
  expect(outcome).toBe("closed");
  expect(stopped).toBe(true);
  expect(sent).toEqual([]);
});

test("a failed in-flight request does not fail delivery teardown", async () => {
  const delivery = new SessionDelivery(() => {});
  let resume!: () => void;
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const request = delivery.request({ type: "ping", requestId: "failed" }, async () => {
    await paused;
    throw new Error("request canceled");
  });

  const closing = delivery.close();
  resume();
  await expect(request).rejects.toThrow("request canceled");
  await expect(closing).resolves.toBeUndefined();
});

test("failed teardown still closes the delivery and rejects late work", async () => {
  const delivery = new SessionDelivery(() => {});
  await delivery.request({ type: "ping", requestId: "subscribe" }, async () => {
    delivery.begin("test", () => {
      throw new Error("teardown failed");
    });
  });

  await expect(delivery.close()).rejects.toThrow("teardown failed");
  await expect(delivery.close()).rejects.toThrow("teardown failed");
  await expect(
    delivery.request({ type: "ping", requestId: "late" }, async () => {}),
  ).rejects.toThrow("Session delivery is closed");
});

test("a subscription's awaited send reports a physical failure, and a released one sends nothing", async () => {
  const failure = new Error("Physical send failed");
  const sent: SessionOutboundMessage[] = [];
  const delivery = new SessionDelivery(async (message) => {
    sent.push(message);
    throw failure;
  });
  await delivery.request({ type: "ping", requestId: "open" }, async () => {
    const owner = delivery.begin("opencode.events", () => {});
    const gap = {
      type: "opencode.events.gap",
      payload: { subscriptionId: owner.id, epoch: "epoch", reason: "overflow" },
    } as const;
    await expect(owner.emitAndWait(gap)).rejects.toBe(failure);
    await owner.release();
    await expect(owner.emitAndWait(gap)).rejects.toThrow("Subscription source is closed");
    owner.emit(gap);
    expect(sent).toEqual([gap]);
  });
  await delivery.close();
});

test("a subscription outlives its request, and stops sending what its client may no longer have", async () => {
  const sent: SessionOutboundMessage[] = [];
  let allowed = true;
  const delivery = new SessionDelivery(
    (message) => void sent.push(message),
    () => allowed,
  );
  let owner!: ReturnType<SessionDelivery["begin"]>;
  await delivery.request({ type: "ping", requestId: "watch" }, async () => {
    owner = delivery.begin("test", () => {});
  });
  const gap = {
    type: "opencode.events.gap",
    payload: { subscriptionId: owner.id, epoch: "epoch", reason: "overflow" },
  } as const;
  owner.emit(gap);
  allowed = false;
  owner.emit(gap);
  await owner.emitAndWait(gap);
  expect(sent).toEqual([gap]);
  await delivery.close();
});
