// The tunnel's state on NSH's reactive runtime. The rest of its cases run once, in packages/client/src/opencode/tunnel.test.ts.
import { expect, test } from "nsh/test";
import { effect } from "nsh";
import type { OpenCodeInbound, OpenCodeOutbound } from "@hoorse/protocol/opencode/index";
import { SessionInboundMessageSchema } from "@hoorse/protocol/messages";
import type { ConnectionState } from "../../daemon-client";
import { OpenCodeTunnel, type OpenCodeTunnelHost } from "../../opencode/tunnel";

// The message type of the shared client (packages/protocol's), which the host hands the tunnel.
type SessionOutboundMessage = Parameters<Parameters<OpenCodeTunnelHost["subscribeRawMessages"]>[0]>[0];

// The daemon side of one client socket: what the tunnel sent and what the daemon answers.
function wire(initial: ConnectionState = { status: "connected" }) {
  const sent: OpenCodeInbound[] = [];
  // A send the client itself rejects while connected, as a schema or frame check would.
  let refuse: ((message: OpenCodeInbound) => Error | undefined) | undefined;
  const messages = new Set<(message: SessionOutboundMessage) => void>();
  const statuses = new Set<(state: ConnectionState) => void>();
  let state = initial;
  const host: OpenCodeTunnelHost = {
    subscribeRawMessages(handler) {
      messages.add(handler);
      return () => messages.delete(handler);
    },
    subscribeConnectionStatus(listener) {
      statuses.add(listener);
      listener(state);
      return () => statuses.delete(listener);
    },
    getConnectionState: () => state,
  };
  // Shaped like DaemonClient.sendSessionMessageOrThrow: while connected it validates and
  // frames the message synchronously, so a bad message throws before any Promise exists;
  // only a closed socket answers with a rejected Promise.
  const tunnel = new OpenCodeTunnel(host, (message) => {
    if (state.status !== "connected") return Promise.reject(new Error("Transport not connected"));
    SessionInboundMessageSchema.assert(message);
    const refused = refuse?.(message);
    if (refused) throw refused;
    sent.push(message);
    return Promise.resolve();
  });
  return {
    tunnel,
    sent,
    listeners: () => messages.size + statuses.size,
    deliver(message: OpenCodeOutbound) {
      for (const handler of messages) handler(message);
    },
    setState(next: ConnectionState) {
      state = next;
      for (const listener of statuses) listener(next);
    },
    last<Type extends OpenCodeInbound["type"]>(type: Type) {
      const found = sent.findLast((message) => message.type === type);
      if (!found) throw new Error(`Nothing sent of type ${type}`);
      return found as Extract<OpenCodeInbound, { type: Type }>;
    },
    count(type: OpenCodeInbound["type"]) {
      return sent.filter((message) => message.type === type).length;
    },
    refuseSends(next: typeof refuse) {
      refuse = next;
    },
  };
}
type Wire = ReturnType<typeof wire>;

function accept(connection: Wire, subscriptionId = "sub-1", epoch = "epoch-1") {
  const request = connection.last("opencode.events.subscribe.request");
  connection.deliver({
    type: "opencode.events.subscribe.response",
    payload: { requestId: request.requestId, subscriptionId, epoch, error: null },
  });
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("an NSH effect that reads getState() runs once across state changes: the read is untracked", async () => {
  const connection = wire();
  let runs = 0;
  effect(() => {
    runs++;
    connection.tunnel.getState();
  });
  expect(runs).toBe(1);
  connection.tunnel.events({ discovery: true }, () => {});
  await tick();
  expect(connection.tunnel.getState().events.status).toBe("subscribing");
  expect(runs).toBe(1);
  accept(connection);
  expect(connection.tunnel.getState().events.status).toBe("live");
  expect(runs).toBe(1);
});

test("a subscribeState listener is not called for an equal patch, and still hears a real change", async () => {
  const connection = wire({ status: "disconnected", reason: "closed" });
  const states: unknown[] = [];
  connection.tunnel.subscribeState((state) => states.push(state));
  expect(states.length).toBe(1);
  // The connect sets versionMismatch to null, where it already is: an equal patch notifies nobody.
  connection.setState({ status: "connected" });
  await tick();
  expect(states.length).toBe(1);
  connection.tunnel.events({ discovery: true }, () => {});
  await tick();
  expect(states.length).toBe(2);
});
