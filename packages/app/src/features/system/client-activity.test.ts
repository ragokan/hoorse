// The client-activity tracker: session focus, app visibility, system idle and the
// completion-notifications flag as the daemon's presence reads them (docs/notifications.md).
//   nsh test src/features/system/client-activity.test.ts
import { describe, expect, test } from "nsh/test";
import {
  ACTIVITY_HEARTBEAT_THROTTLE_MS,
  createClientActivityTracker,
  type ClientActivityTracker,
  type ClientActivityTrackerInput,
  type HeartbeatClient,
  type HeartbeatPayload,
} from "./client-activity";

const START_MS = new Date("2026-04-19T10:00:00.000Z").getTime();

function createTestClock(initial = START_MS) {
  let t = initial;
  return {
    now: () => t,
    set(ms: number) {
      t = ms;
    },
    advance(ms: number) {
      t += ms;
    },
  };
}

interface FakeHeartbeatClient extends HeartbeatClient {
  isConnected: boolean;
  recordedHeartbeats: HeartbeatPayload[];
  latest(): HeartbeatPayload;
}

function createFakeHeartbeatClient(): FakeHeartbeatClient {
  const recorded: HeartbeatPayload[] = [];
  return {
    isConnected: true,
    recordedHeartbeats: recorded,
    sendHeartbeat(payload) {
      recorded.push(payload);
    },
    latest() {
      const last = recorded.at(-1);
      if (!last) throw new Error("Expected a heartbeat");
      return last;
    },
  };
}

function buildTracker(
  overrides: Partial<ClientActivityTrackerInput> & {
    client?: FakeHeartbeatClient;
    clock?: ReturnType<typeof createTestClock>;
  } = {},
): {
  tracker: ClientActivityTracker;
  client: FakeHeartbeatClient;
  clock: ReturnType<typeof createTestClock>;
} {
  const client = overrides.client ?? createFakeHeartbeatClient();
  const clock = overrides.clock ?? createTestClock();
  const tracker = createClientActivityTracker({
    client,
    deviceType: overrides.deviceType ?? "web",
    initialAppVisible: overrides.initialAppVisible ?? true,
    now: clock.now,
    readSystemIdleMs: overrides.readSystemIdleMs,
    initialFocusedSessionID: overrides.initialFocusedSessionID,
    completionNotifications: overrides.completionNotifications,
    boardNotifications: overrides.boardNotifications,
  });
  return { tracker, client, clock };
}

describe("client activity tracker", () => {
  test("reports session focus immediately and clears it while the app is backgrounded", () => {
    const { tracker, client } = buildTracker({ initialFocusedSessionID: "session-a" });
    tracker.sendHeartbeat();
    expect(client.latest()).toMatchObject({ focusedSessionID: "session-a", appVisible: true });
    tracker.setFocusedSessionID("session-b");
    expect(client.recordedHeartbeats).toHaveLength(2);
    expect(client.latest().focusedSessionID).toBe("session-b");
    tracker.notifyAppVisibility(false);
    expect(client.latest()).toMatchObject({ appVisible: false });
    expect(client.latest().focusedSessionID).toBeUndefined();
    tracker.notifyAppVisibility(true);
    expect(client.latest().focusedSessionID).toBe("session-b");
    tracker.setFocusedSessionID(null);
    expect(client.latest().focusedSessionID).toBeUndefined();
  });

  test("includes the latest user-activity time in the next heartbeat", () => {
    const { tracker, client, clock } = buildTracker();

    clock.advance(5_250);
    tracker.recordUserActivity();
    tracker.maybeSendImmediateHeartbeat();

    expect(client.latest()).toMatchObject({
      deviceType: "web",
      appVisible: true,
      lastActivityAt: new Date(START_MS + 5_250).toISOString(),
    });
  });

  test("throttles repeated immediate heartbeats within the throttle window", () => {
    const { tracker, client, clock } = buildTracker();

    tracker.recordUserActivity();
    tracker.maybeSendImmediateHeartbeat();
    expect(client.recordedHeartbeats).toHaveLength(1);

    clock.advance(ACTIVITY_HEARTBEAT_THROTTLE_MS - 1);
    tracker.recordUserActivity();
    tracker.maybeSendImmediateHeartbeat();
    expect(client.recordedHeartbeats).toHaveLength(1);

    clock.advance(1);
    tracker.recordUserActivity();
    tracker.maybeSendImmediateHeartbeat();
    expect(client.recordedHeartbeats).toHaveLength(2);
  });

  test("sets lastActivityAt to now minus the system idle time", () => {
    const { tracker, client, clock } = buildTracker();

    clock.advance(15_000);
    tracker.notifySystemIdleMs(2_000);
    tracker.sendHeartbeat();

    expect(client.latest().lastActivityAt).toBe(new Date(START_MS + 13_000).toISOString());
  });

  test("ignores failed system idle polls", () => {
    const { tracker, client, clock } = buildTracker();
    tracker.sendHeartbeat();
    const before = client.latest().lastActivityAt;

    clock.advance(15_000);
    tracker.notifySystemIdleMs(null);
    tracker.sendHeartbeat();

    expect(client.latest().lastActivityAt).toBe(before);
  });

  test("never moves lastActivityAt backward from a system idle poll", () => {
    const { tracker, client, clock } = buildTracker();

    clock.advance(5_000);
    tracker.recordUserActivity();
    const userActivityAt = new Date(clock.now()).toISOString();

    clock.advance(10_000);
    tracker.notifySystemIdleMs(20_000); // would imply activity 5_000 ms before start
    tracker.sendHeartbeat();

    expect(client.latest().lastActivityAt).toBe(userActivityAt);
  });

  test("becoming visible after backgrounding records activity", () => {
    const { tracker, client, clock } = buildTracker();
    clock.advance(2_000);
    tracker.notifyAppVisibility(false);
    clock.advance(8_000);
    tracker.notifyAppVisibility(true);
    tracker.sendHeartbeat();
    expect(client.latest()).toMatchObject({
      appVisible: true,
      lastActivityAt: new Date(START_MS + 10_000).toISOString(),
    });
  });

  test("sends exactly one heartbeat per visibility transition, including background", () => {
    const { tracker, client } = buildTracker();
    tracker.notifyAppVisibility(true);
    expect(client.recordedHeartbeats).toHaveLength(0);
    tracker.notifyAppVisibility(false);
    expect(client.recordedHeartbeats).toHaveLength(1);
    expect(client.latest().appVisible).toBe(false);
    tracker.notifyAppVisibility(false);
    expect(client.recordedHeartbeats).toHaveLength(1);
    tracker.notifyAppVisibility(true);
    expect(client.recordedHeartbeats).toHaveLength(2);
    expect(client.latest().appVisible).toBe(true);
    tracker.notifyAppVisibility(true);
    expect(client.recordedHeartbeats).toHaveLength(2);
  });

  test("does not duplicate a foreground heartbeat when focus also reports activity", () => {
    const { tracker, client, clock } = buildTracker();
    tracker.notifyAppVisibility(false);
    clock.advance(6_000);
    tracker.notifyAppVisibility(true);
    tracker.recordUserActivity();
    tracker.maybeSendImmediateHeartbeat();
    expect(client.recordedHeartbeats.map((heartbeat) => heartbeat.appVisible)).toEqual([
      false,
      true,
    ]);
  });

  test("uses foreground visibility as native activity and freezes it while hidden", async () => {
    const { tracker, client, clock } = buildTracker({ deviceType: "mobile" });
    clock.advance(360_000);
    await tracker.sendPeriodicHeartbeat();
    const lastVisibleActivity = new Date(START_MS + 360_000).toISOString();
    expect(client.latest().lastActivityAt).toBe(lastVisibleActivity);
    clock.advance(1_000);
    tracker.notifyAppVisibility(false);
    expect(client.latest()).toMatchObject({
      appVisible: false,
      lastActivityAt: lastVisibleActivity,
    });
    clock.advance(360_000);
    tracker.recordUserActivity();
    await tracker.sendPeriodicHeartbeat();
    expect(client.latest()).toMatchObject({
      appVisible: false,
      lastActivityAt: lastVisibleActivity,
    });
    tracker.notifyAppVisibility(true);
    expect(client.latest().lastActivityAt).toBe(new Date(clock.now()).toISOString());
  });

  test("does not treat visible web heartbeats as user activity", async () => {
    const { tracker, client, clock } = buildTracker();
    clock.advance(360_000);
    await tracker.sendPeriodicHeartbeat();
    expect(client.latest().lastActivityAt).toBe(new Date(START_MS).toISOString());
  });

  test("reads system idle time on periodic heartbeats only while connected", async () => {
    let reads = 0;
    const { tracker, client, clock } = buildTracker({
      readSystemIdleMs: async () => {
        reads += 1;
        return 2_000;
      },
    });
    tracker.notifyAppVisibility(false);
    expect(reads).toBe(0);
    expect(client.latest().appVisible).toBe(false);
    clock.advance(15_000);
    await tracker.sendPeriodicHeartbeat();
    expect(reads).toBe(1);
    expect(client.latest().lastActivityAt).toBe(new Date(START_MS + 13_000).toISOString());
    client.isConnected = false;
    await tracker.sendPeriodicHeartbeat();
    expect(reads).toBe(1);
    expect(client.recordedHeartbeats).toHaveLength(2);
  });

  test("does not send a canceled periodic heartbeat after an idle read completes", async () => {
    let finishRead!: (idleMs: number) => void;
    const { tracker, client } = buildTracker({
      readSystemIdleMs: () =>
        new Promise<number>((resolve) => {
          finishRead = resolve;
        }),
    });
    const controller = new AbortController();
    const heartbeat = tracker.sendPeriodicHeartbeat(controller.signal);
    controller.abort();
    finishRead(0);
    await heartbeat;
    expect(client.recordedHeartbeats).toHaveLength(0);
  });

  test("still sends a periodic heartbeat when the system idle read throws, rejects or returns invalid data", async () => {
    const unavailable = () => { throw new Error("system idle unavailable"); };
    for (const readSystemIdleMs of [unavailable, async () => unavailable(), async () => -1, async () => Infinity]) {
      const { tracker, client, clock } = buildTracker({ readSystemIdleMs });
      clock.advance(15_000);
      await tracker.sendPeriodicHeartbeat();
      expect(client.latest().lastActivityAt).toBe(new Date(START_MS).toISOString());
    }
  });

  test("skips heartbeats while the client is disconnected", () => {
    const client = createFakeHeartbeatClient();
    client.isConnected = false;
    const { tracker, clock } = buildTracker({ client });

    tracker.sendHeartbeat();
    tracker.recordUserActivity();
    tracker.maybeSendImmediateHeartbeat();
    clock.advance(10_000);
    tracker.setFocusedSessionID("session-2");

    expect(client.recordedHeartbeats).toHaveLength(0);
  });

  test("advertises completionNotifications only when the client has an OS sender", () => {
    let sender = true;
    const { tracker, client } = buildTracker({ completionNotifications: () => sender });
    tracker.sendHeartbeat();
    expect(client.latest().completionNotifications).toBe(true);
    sender = false;
    tracker.sendHeartbeat();
    expect(client.latest().completionNotifications).toBe(false);
  });

  test("advertises boardNotifications only when the client gives the flag, as it stands at each heartbeat", () => {
    const plain = buildTracker();
    plain.tracker.sendHeartbeat();
    expect("boardNotifications" in plain.client.latest()).toBe(false);
    let alerts = true;
    const { tracker, client } = buildTracker({ completionNotifications: () => true, boardNotifications: () => alerts });
    tracker.sendHeartbeat();
    expect(client.latest()).toMatchObject({ completionNotifications: true, boardNotifications: true });
    alerts = false;
    tracker.sendHeartbeat();
    expect(client.latest().boardNotifications).toBe(false);
  });
});
