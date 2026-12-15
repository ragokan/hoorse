import { waitFor } from "../../../../test-utils/bun";
import { expect, test } from "bun:test";
import { OwnedSubscriptions, SubscriptionReleasedError } from "./owned.js";
import type { SessionOutboundMessage } from "@hoorse/protocol/messages";

interface Snapshot {
  subscriptionId: string;
  requestId: string;
}

function connection() {
  const released: string[] = [];
  const failures: unknown[] = [];
  const requests: Array<(id: string) => void> = [];
  const subscriptions = new OwnedSubscriptions({
    release: async (id) => {
      released.push(id);
    },
    failed: (error) => {
      failures.push(error);
    },
  });
  subscriptions.restore();
  return {
    subscriptions,
    released,
    failures,
    requests,
    observe: (signal?: AbortSignal) =>
      subscriptions.observe<Snapshot>(
        (accept) =>
          new Promise((resolve) => {
            requests.push((subscriptionId) => {
              const snapshot = { subscriptionId, requestId: `request-${requests.length}` };
              accept(snapshot);
              resolve(snapshot);
            });
          }),
        signal,
      ),
  };
}

function update(subscriptionId: string, seq: number): SessionOutboundMessage {
  return {
    type: "fs.file.update",
    payload: {
      subscriptionId,
      version: { status: "missing", cwd: `/folder-${seq}`, path: "note" },
    },
  };
}

test("a caller consuming the snapshot later receives its buffered updates in order", async () => {
  const c = connection();
  const a = c.observe();
  const b = c.observe();
  c.requests[0]!("a");
  c.requests[1]!("b");
  c.subscriptions.receive(update("a", 1));
  c.subscriptions.receive(update("b", 2));
  await a.ready;
  const seen: string[] = [];
  a.subscribe({
    snapshot: (s) => seen.push(s.subscriptionId),
    update: (m) => seen.push(JSON.stringify(m)),
  });
  expect(seen).toEqual(["a", JSON.stringify(update("a", 1))]);
  await a.release();
  c.subscriptions.receive(update("a", 3));
  expect(seen).toHaveLength(2);
  expect(c.released).toEqual(["a"]);
  expect(b.subscriptionId).toBe("b");
  await b.release();
});

test("cancellation before the ID waits for bootstrap and releases exactly that ID", async () => {
  const c = connection();
  const abort = new AbortController();
  const handle = c.observe(abort.signal);
  abort.abort();
  const released = handle.release();
  expect(c.released).toEqual([]);
  c.requests[0]!("cancelled");
  await released;
  await expect(handle.ready).rejects.toThrow("released");
  expect(c.released).toEqual(["cancelled"]);
});

test("a release before the host answers ends ready as a dropped read, and a refusal does not", async () => {
  const c = connection();
  const released = c.observe();
  const releasing = released.release();
  c.requests[0]!("late");
  await releasing;
  const releaseError = await released.ready.catch((error: unknown) => error);
  expect(releaseError instanceof SubscriptionReleasedError).toBe(true);
  expect(() => released.subscribe({ snapshot: () => {}, update: () => {} })).toThrow(
    "Subscription released",
  );

  const refused = c.subscriptions.observe<Snapshot>(() =>
    Promise.reject(new Error("Source not found")),
  );
  const refusal = await refused.ready.catch((error: unknown) => error);
  expect(refusal instanceof SubscriptionReleasedError).toBe(false);
  expect(c.failures).toEqual([refusal]);
});

test("surviving handles use new remote IDs after reconnect and released handles stay gone", async () => {
  const c = connection();
  const a = c.observe();
  const b = c.observe();
  c.requests[0]!("old-a");
  c.requests[1]!("old-b");
  await Promise.all([a.ready, b.ready]);
  await b.release();
  const seen: string[] = [];
  a.subscribe({ snapshot: (s) => seen.push(s.subscriptionId), update: () => seen.push("update") });
  c.subscriptions.disconnected();
  c.subscriptions.restore();
  expect(c.requests).toHaveLength(3);
  c.requests[2]!("new-a");
  c.subscriptions.receive(update("old-a", 1));
  c.subscriptions.receive(update("new-a", 2));
  expect(seen).toEqual(["old-a", "new-a", "update"]);
  expect(a.subscriptionId).toBe("new-a");
  await a.release();
});

test("a late listener after bounded replay overflow gets a fresh snapshot", async () => {
  const c = connection();
  const handle = c.observe();
  c.requests[0]!("old");
  await handle.ready;
  const first: string[] = [];
  handle.subscribe({ snapshot: (s) => first.push(s.subscriptionId), update: () => {} });
  for (let seq = 0; seq < 129; seq++) c.subscriptions.receive(update("old", seq));
  const late: string[] = [];
  handle.subscribe({
    snapshot: (s) => late.push(s.subscriptionId),
    update: () => late.push("update"),
  });
  await waitFor(() => expect(c.requests.length).toBe(2));
  expect(c.released).toEqual(["old"]);
  expect(late).toEqual([]);
  c.requests[1]!("fresh");
  c.subscriptions.receive(update("old", 130));
  c.subscriptions.receive(update("fresh", 131));
  expect(first).toEqual(["old", "fresh"]);
  expect(late).toEqual(["fresh", "update"]);
  await handle.release();
});
