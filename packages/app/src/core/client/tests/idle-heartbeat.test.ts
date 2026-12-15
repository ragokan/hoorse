// Measurement only (no production change): the shared DaemonClient's 10 s liveness ping and a
// 15 s presence heartbeat subscription over five simulated minutes, before and after the app is
// hidden (HostConnection.setVisible(false) disables suspend detection and pauses route checks; it
// does not stop either timer). For docs/idle-wakeups.md.
//   nsh test src/core/client/tests/idle-heartbeat.test.ts
import { expect, test } from "nsh/test";
import { DaemonClient, type DaemonTransport } from "../daemon-client.js";
import { fakeTime, flushMicrotasks } from "./fake-time";

const FIVE_MINUTES = 5 * 60_000;

function scriptedClient() {
  const sent: { type: string; message?: { type: string; requestId?: string } }[] = [];
  let receive = (_data: unknown) => {};
  let open = () => {};
  const transport: DaemonTransport = {
    send(data) {
      const frame = JSON.parse(String(data));
      sent.push(frame);
      if (frame.type === "hello") {
        receive(
          JSON.stringify({
            type: "session",
            message: {
              type: "status",
              payload: { permissions: ["daemon.read"], status: "server_info", serverId: "test", hostname: null, version: null },
            },
          }),
        );
      } else if (frame.type === "ping") {
        // The daemon answers a ping with a pong (and renews the socket lease on the inbound ping).
        receive('{"type":"pong"}');
      }
    },
    close() {},
    onMessage(handler) {
      receive = (data) => handler(data, typeof data !== "string");
      return () => {};
    },
    onOpen(handler) {
      open = handler;
      return () => {};
    },
    onClose() {
      return () => {};
    },
    onError() {
      return () => {};
    },
  };
  const client = new DaemonClient({ url: "ws://test", clientId: "test", transportFactory: () => ({ ...transport }) });
  return { client, sent, open: () => open() };
}

test("measure: liveness pings and the presence heartbeat tick keep firing hidden", async () => {
  const clock = fakeTime({ baseDate: 1_800_000_000_000 });
  const { client, sent, open } = scriptedClient();
  let ticks = 0;
  const stopTicks = client.subscribeHeartbeatTick(() => {
    ticks += 1;
  }, 15_000);
  try {
    const connecting = client.connect();
    open();
    await connecting;
    await flushMicrotasks();
    expect(client.isConnected).toBe(true);
    const pings = () => sent.filter((frame) => frame.type === "ping").length;
    const run = async () => {
      for (let elapsed = 0; elapsed < FIVE_MINUTES; elapsed += 1000) {
        clock.advance(1000);
        await flushMicrotasks();
      }
    };

    await run();
    const visible = { pings: pings(), ticks };

    // What HostConnection.setVisible(false) does to the client: no more than this.
    client.setSuspendDetection(false, { verifyBeforeReconnect: true });
    client.setRouteChecksPaused(true);
    const beforePings = pings();
    const beforeTicks = ticks;
    await run();
    const hidden = { pings: pings() - beforePings, ticks: ticks - beforeTicks };

    console.log(`IDLE_HEARTBEAT ${JSON.stringify({ visible, hidden })}`);
    expect(visible).toEqual({ pings: 30, ticks: 20 });
    expect(hidden).toEqual({ pings: 30, ticks: 20 });
  } finally {
    stopTicks();
    await client.close();
    clock.restore();
  }
});
