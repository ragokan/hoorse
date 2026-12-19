import { expect, test } from "bun:test";
import type { SessionOutboundMessage } from "@hoorse/protocol/messages";
import { SessionDelivery } from "./index.js";

// The daemon's runtime: the fixture measures Bun's AsyncLocalStorage, in a heap of its own.
function retainedPromiseBytes(cycles: number): number {
  const fixture = Bun.fileURLToPath(new URL("./test-utils/memory-repro.ts", import.meta.url));
  const run = Bun.spawnSync([process.execPath, fixture, String(cycles)], { stderr: "inherit" });
  if (!run.success) throw new Error(`memory-repro exited ${run.exitCode}`);
  return Number(run.stdout.toString());
}

test("closed deliveries do not increase memory used by unrelated promises", () => {
  const control = retainedPromiseBytes(0);
  const afterChurn = retainedPromiseBytes(40);
  expect(control).toBeGreaterThan(0);
  expect(afterChurn).toBeLessThan(control * 4);
});

test("concurrent requests keep their source through asynchronous work", async () => {
  const delivery = new SessionDelivery(() => {});
  const sources = [{}, {}];
  for (const source of sources) delivery.attach(source);

  const requests: Promise<void>[] = [];
  for (const [index, source] of sources.entries()) {
    requests.push(
      delivery.request(source, { type: "ping", requestId: String(index) }, async () => {
        await Promise.resolve();
        expect(delivery.currentSource).toBe(source);
      }),
    );
  }
  await Promise.all(requests);
  await delivery.close();
});

test("close finishes with a paused request and late work sees cancellation without leaking a reply", async () => {
  const sent: string[] = [];
  const delivery = new SessionDelivery((_source, message) => {
    sent.push(message.type);
  });
  const other = new SessionDelivery((_source, message) => {
    sent.push(`other:${message.type}`);
  });
  const source = {};
  const otherSource = {};
  delivery.attach(source);
  other.attach(otherSource);
  let resume!: () => void;
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let stopped = false;
  const request = delivery.request(source, { type: "ping", requestId: "pending" }, async () => {
    delivery.begin("test", undefined, () => {
      stopped = true;
    });
    await paused;
    expect(delivery.currentSource).toBe(source);
    expect(other.currentSource).toBeUndefined();
    expect(
      delivery.reply({
        type: "pong",
        payload: { requestId: "pending", clientSentAt: 1, serverReceivedAt: 1, serverSentAt: 1 },
      }),
    ).toBe(true);
  });
  const closing = delivery.close();
  let closed = false;
  void closing.then(() => {
    closed = true;
    return undefined;
  });
  const outcome = await Promise.race([
    closing.then(() => "closed"),
    new Promise<string>((resolve) => setImmediate(() => resolve("blocked"))),
  ]);
  resume();
  await request;
  await closing;
  expect(outcome).toBe("closed");
  expect(closed).toBe(true);
  expect(stopped).toBe(true);
  await other.request(otherSource, { type: "ping", requestId: "other" }, async () => {
    await Promise.resolve();
    expect(other.currentSource).toBe(otherSource);
    expect(delivery.currentSource).toBeUndefined();
    expect(
      other.reply({
        type: "pong",
        payload: { requestId: "other", clientSentAt: 1, serverReceivedAt: 1, serverSentAt: 1 },
      }),
    ).toBe(true);
  });
  expect(sent).toEqual(["other:pong"]);
  await other.close();
});

test("a failed in-flight request does not fail delivery teardown", async () => {
  const delivery = new SessionDelivery(() => {});
  const source = {};
  delivery.attach(source);
  let resume!: () => void;
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const request = delivery.request(source, { type: "ping", requestId: "failed" }, async () => {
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
  const source = {};
  delivery.attach(source);
  await delivery.request(source, { type: "ping", requestId: "subscribe" }, async () => {
    delivery.begin("test", undefined, () => {
      throw new Error("teardown failed");
    });
  });

  await expect(delivery.close()).rejects.toThrow("teardown failed");
  await expect(delivery.close()).rejects.toThrow("teardown failed");
  expect(() => delivery.attach({})).toThrow("Session delivery is closed");
  await expect(
    delivery.request(source, { type: "ping", requestId: "late" }, async () => {}),
  ).rejects.toThrow("Session delivery is closed");
});

test("owned send completion retains source proofs and reports physical failures to awaiting producers", async () => {
  const source = {};
  const failure = new Error("Physical send failed");
  const delivery = new SessionDelivery(async (socket, message) => {
    expect(socket).toBe(source);
    expect(delivery.permits(socket, message)).toBe(true);
    throw failure;
  });
  delivery.attach(source);
  await delivery.request(
    source,
    {
      type: "opencode.events.subscribe.request",
      requestId: "open",
      discovery: true,
      folders: [],
      sessions: [],
    },
    async () => {
      const owner = delivery.begin("opencode.events", undefined, () => {});
      await expect(
        owner.emitAndWait({
          type: "opencode.events.gap",
          payload: { subscriptionId: owner.id, epoch: "epoch", reason: "overflow" },
        }),
      ).rejects.toBe(failure);
      await owner.release();
      await expect(
        owner.emitAndWait({
          type: "opencode.events.gap",
          payload: { subscriptionId: owner.id, epoch: "epoch", reason: "overflow" },
        }),
      ).rejects.toThrow("Subscription source is closed");
    },
  );
  await delivery.close();
});

test("a daemon-owned desktop notification, a completion or a Board alert, is permitted once the handshake is done", () => {
  const delivery = new SessionDelivery(() => {});
  const source = {};
  delivery.attach(source);
  const notification = { title: "Title", body: "Body" };
  const completion: SessionOutboundMessage = {
    type: "notifications.completion",
    payload: {
      turnId: "turn",
      notification: { ...notification, data: { serverId: "srv", sessionID: "ses" } },
    },
  };
  const board: SessionOutboundMessage = {
    type: "notifications.board",
    payload: {
      id: "northwind/harbor#702|checks-failing|1",
      notification: { ...notification, data: { serverId: "srv", board: "northwind/harbor#702" } },
    },
  };
  // Before server_info neither is a reply to anything, so neither goes out.
  expect(delivery.permits(source, completion)).toBe(false);
  expect(delivery.permits(source, board)).toBe(false);
  expect(
    delivery.permits(source, {
      type: "status",
      payload: { status: "server_info", serverId: "srv", permissions: [] },
    }),
  ).toBe(true);
  expect(delivery.permits(source, completion)).toBe(true);
  expect(delivery.permits(source, board)).toBe(true);
});
