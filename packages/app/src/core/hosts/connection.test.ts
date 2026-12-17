import { until } from "../fixtures/test-helpers";
import { describe, expect, test } from "nsh/test";
import { buildFixture, FakeTransport, FOLDERS } from "../fixtures";
import { OpenCodeApi } from "../api";
import { HostConnection, toServerInfo } from "./connection";
import { HostRegistry } from "./registry";
import type { FileVersion } from "../transport";

describe("server_info", () => {
  test("carries deleteMovesToTrash into ServerInfo, false when the daemon does not report it", () => {
    expect(
      toServerInfo({
        status: "server_info",
        serverId: "srv_trash",
        permissions: ["files.write"],
        deleteMovesToTrash: true,
      }),
    ).toMatchObject({
      serverId: "srv_trash",
      permissions: ["files.write"],
      deleteMovesToTrash: true,
    });
    expect(
      toServerInfo({ status: "server_info", serverId: "srv_permanent", permissions: [] }),
    ).toMatchObject({ serverId: "srv_permanent", deleteMovesToTrash: false });
    expect(toServerInfo(null)).toBe(null);
  });
});

describe("the connection facade", () => {
  /** A HostConnection whose clients' transports are fakes (the dial to port 1 is refused; the client and its transport are still built). */
  async function facadeWithFakes(connect = true) {
    const registry = new HostRegistry({ persist: false, includeLocal: false });
    const { entry } = await registry.upsertHost({ serverId: "srv_facade", url: "127.0.0.1:1" }, { localServerId: null });
    const fakes: FakeTransport[] = [];
    const connection = new HostConnection(() => registry.entry(entry.id)!, registry, {
      createTransport: () => {
        const fake = new FakeTransport(buildFixture());
        // The second client's daemon holds a different pin: a replaced client must re-observe and read it.
        if (fakes.length === 1) fake.pins = [{ sessionID: "ses_replaced", pinnedAt: 9 }];
        fakes.push(fake);
        return fake;
      },
    });
    if (connect) {
      void connection.connect().catch(() => {});
      await until(() => fakes.length === 1, "the first client's transport");
    }
    return { connection, fakes };
  }

  describe("HostConnection's transport facade", () => {
    test("presence and completion listeners follow the first client and a replacement", async () => {
      const { connection, fakes } = await facadeWithFakes(false);
      const statuses: boolean[] = [];
      const completions: string[] = [];
      let ticks = 0;
      const announcement = {
        turnId: "turn_1",
        notification: { title: "Complete", body: "Done", data: { serverId: "srv_facade", sessionID: "ses_one" } },
      };
      const stop = [
        connection.transport.subscribeHeartbeatTick!(() => ticks++, 15_000),
        connection.transport.subscribeConnectionStatus!((connected) => statuses.push(connected)),
        connection.transport.subscribeCompletionNotifications!(({ turnId }) => completions.push(turnId)),
      ];
      try {
        expect(connection.daemonClient()).toBe(null);
        void connection.connect().catch(() => {});
        await until(() => fakes.length === 1, "the first client's transport");
        const first = fakes[0]!;
        first.setConnected(false);
        first.setConnected(true);
        first.emitHeartbeatTick();
        first.emitCompletion(announcement);
        expect(statuses.slice(-2)).toEqual([false, true]);
        expect(ticks).toBe(1);
        expect(completions).toEqual(["turn_1"]);

        await connection.daemonClient()?.close();
        void connection.reconnect().catch(() => {});
        await until(() => fakes.length === 2, "the replaced client's transport");
        const second = fakes[1]!;
        first.emitHeartbeatTick();
        first.emitCompletion(announcement);
        second.emitHeartbeatTick();
        second.emitCompletion({ ...announcement, turnId: "turn_2" });
        expect(ticks).toBe(2);
        expect(completions).toEqual(["turn_1", "turn_2"]);

        for (const unsubscribe of stop) unsubscribe();
        second.emitHeartbeatTick();
        second.emitCompletion(announcement);
        expect(ticks).toBe(2);
        expect(completions).toEqual(["turn_1", "turn_2"]);
      } finally {
        for (const unsubscribe of stop) unsubscribe();
        await connection.close();
      }
    });

    test("marks use the live client before and after replacement", async () => {
      const { connection, fakes } = await facadeWithFakes();
      const api = new OpenCodeApi(connection.transport);
      const snapshot = () => api.marksSnapshot(new AbortController().signal);
      try {
        const first = fakes[0]!;
        first.pins = [{ sessionID: "ses_one", pinnedAt: 3 }];
        expect((await snapshot()).rows).toContainEqual({ sessionID: "ses_one", pinnedAt: 3, doneStay: null });
        await api.applyMark("ses_two", { op: "pin.set", pinned: true });
        expect(first.pinRequests).toEqual([["ses_two", true]]);

        await connection.daemonClient()?.close().catch(() => {});
        void connection.reconnect().catch(() => {});
        await until(() => fakes.length === 2, "the replaced client's transport");
        const replaced = fakes[1]!;
        expect((await snapshot()).rows).toContainEqual({ sessionID: "ses_replaced", pinnedAt: 9, doneStay: null });
        expect(replaced.marksSnapshotReads).toBe(1);
        await api.applyMark("ses_three", { op: "pin.move", pinnedAt: 0.5 });
        expect(replaced.moveRequests).toEqual([["ses_three", 0.5]]);
      } finally {
        await connection.close();
      }
    });

    test("every optional HostTransport member is forwarded by the facade", async () => {
      const { connection } = await facadeWithFakes();
      try {
        const transport = connection.transport as unknown as Record<string, unknown>;
        const optional = [
          "uploadFile",
          "observeConnectedClients",
          "createDirectory",
          "getDirectorySuggestions",
          "requestDownloadToken",
          "subscribeFile",
          "downloadBaseUrl",
          "sendHeartbeat",
          "subscribeHeartbeatTick",
          "subscribeConnectionStatus",
          "subscribeCompletionNotifications",
          "eventsState",
          "onEventsState",
          "retryEvents",
        ];
        const missing = optional.filter((member) => typeof transport[member] !== "function");
        expect(missing).toEqual([]);
      } finally {
        await connection.close();
      }
    });
  });

  describe("the return-to-primary hop", () => {
    test("connected to connecting (ROUTE_SWITCH) stays online; landing re-notifies online", async () => {
      const { connection } = await facadeWithFakes();
      try {
        const fakeClient = {
          getActiveRouteId: () => "route:1",
          getLastServerInfoMessage: () => null,
          authFailureReason: null,
          serverMismatch: false,
          incompatibleProtocol: false,
          lastError: null,
          close: async () => {},
        };
        const internals = connection as unknown as {
          client: unknown;
          onState(client: unknown, state: { status: string; reason?: string }): void;
        };
        internals.client = fakeClient;
        const statuses: string[] = [];
        const off = connection.onStatus((status) => statuses.push(status));
        internals.onState(fakeClient, { status: "connected" });
        expect(connection.status()).toBe("online");
        internals.onState(fakeClient, { status: "connecting", reason: "retry" });
        expect(connection.status()).toBe("online");
        expect(statuses.filter((status) => status === "connecting")).toEqual([]);
        internals.onState(fakeClient, { status: "connected" });
        expect(connection.status()).toBe("online");
        // Landing on the primary refetches data as after a reconnect.
        expect(statuses.filter((status) => status === "online").length).toBeGreaterThanOrEqual(2);
        off();
      } finally {
        await connection.close();
      }
    });
  });
});

describe("re-observing after a client replacement", () => {
  const root = FOLDERS.harbor;
  const readme = `${root}/README.md`;

  /** A HostConnection whose clients' transports are fakes (the dial to port 1 is refused). */
  async function connectionWithFakes(secondContent: string) {
    const registry = new HostRegistry({ persist: false, includeLocal: false });
    const { entry } = await registry.upsertHost({ serverId: "srv_replaced", url: "127.0.0.1:1" }, { localServerId: null });
    const fakes: FakeTransport[] = [];
    const connection = new HostConnection(() => registry.entry(entry.id)!, registry, {
      createTransport: () => {
        const fake = new FakeTransport(buildFixture());
        // The replaced client's daemon holds a different README: redelivery reads it.
        if (fakes.length === 1) fake.touchFile(readme, secondContent);
        fakes.push(fake);
        return fake;
      },
    });
    void connection.connect().catch(() => {});
    await until(() => fakes.length === 1, "the first client's transport");
    return { connection, fakes };
  }

  describe("subscribeFile across a client replacement", () => {
    test("the new client's initial version is redelivered as an update, edits follow it alone, unsubscribe stops it", async () => {
      const replacedContent = "# replaced client\n";
      const { connection, fakes } = await connectionWithFakes(replacedContent);
      try {
        const versions: FileVersion[] = [];
        const sub = await connection.transport.subscribeFile({ cwd: root, path: "README.md" }, (version) => versions.push(version));
        expect(sub.initial).toMatchObject({ status: "ready", path: "README.md", kind: "text", mimeType: "text/plain" });
        const initialSize = sub.initial.status === "ready" ? sub.initial.size : -1;

        // Live edits on the first client arrive while it is current.
        fakes[0]!.touchFile(readme, "# first edit\n");
        await until(() => versions.length === 1, "the first client's edit");
        expect(versions[0]).toMatchObject({ status: "ready", size: "# first edit\n".length });
        expect(versions[0]!.status === "ready" && versions[0]!.size === initialSize).toBe(false);

        // Replacing the client (as connection.test.ts does for pins) re-subscribes the file on
        // the new transport and redelivers its initial version as an update.
        await connection.daemonClient()?.close().catch(() => {});
        void connection.reconnect().catch(() => {});
        await until(() => fakes.length === 2, "the replaced client's transport");
        await until(() => versions.length === 2, "the redelivered initial version");
        expect(versions[1]).toMatchObject({ status: "ready", path: "README.md", size: replacedContent.length });

        // Edits on the replaced-away client no longer arrive; edits on the new one do.
        fakes[0]!.touchFile(readme, "# stale\n");
        fakes[1]!.touchFile(readme, "# second edit\n");
        await until(
          () => versions.some((version) => version.status === "ready" && version.size === "# second edit\n".length),
          "the new client's edit",
        );
        expect(versions.some((version) => version.status === "ready" && version.size === "# stale\n".length)).toBe(false);

        // Unsubscribing after the replacement stops the new client's subscription. The fake
        // notifies watchers synchronously from touchFile, and unsubscribe is awaited, so the
        // absence of a further delivery is checkable at once — no settling wait.
        await sub.unsubscribe();
        const delivered = versions.length;
        fakes[1]!.touchFile(readme, "# after unsubscribe\n");
        expect(versions).toHaveLength(delivered);
      } finally {
        await connection.close();
      }
    });
  });
});
