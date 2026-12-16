import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { createLogger } from "../../logger.js";
import {
  DaemonSession,
  type DaemonRuntimeConfig,
  type DaemonSessionHost,
} from "./daemon-session.js";
import type { SessionOutboundMessage } from "@hoorse/protocol/messages";
import type { DaemonConfigReloadResult } from "../../daemon-config-store.js";
import { DaemonProblemStore } from "../../problem-log/store.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeHome(): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "daemon-session-test-")));
  tempDirs.push(home);
  return home;
}

function makeSubsystem(overrides: {
  serverId?: string;
  daemonVersion?: string;
  daemonRuntimeConfig?: DaemonRuntimeConfig;
  reloadConfig?: () => Promise<DaemonConfigReloadResult>;
}) {
  const emitted: SessionOutboundMessage[] = [];
  const host: DaemonSessionHost = {
    emit: (msg) => emitted.push(msg),
  };
  const hoorseHome = makeHome();
  const subsystem = new DaemonSession({
    host,
    hoorseHome,
    serverId: overrides.serverId,
    daemonVersion: overrides.daemonVersion,
    daemonRuntimeConfig: overrides.daemonRuntimeConfig,
    reloadConfig:
      overrides.reloadConfig ??
      (async () => ({
        appliedPaths: [],
        restartRequiredPaths: [],
        overrideControlledPaths: [],
      })),
    logger: createLogger({ level: "silent" }),
  });
  return { subsystem, emitted, hoorseHome };
}

describe("DaemonSession", () => {
  test("config reload returns the daemon-owned classification", async () => {
    const { subsystem, emitted } = makeSubsystem({
      reloadConfig: async () => ({
        appliedPaths: ["daemon.hostnames"],
        restartRequiredPaths: ["daemon.listen"],
        overrideControlledPaths: ["daemon.push.expoAccessToken"],
      }),
    });

    await subsystem.handleConfigReloadRequest({
      type: "daemon.config.reload.request",
      requestId: "reload-1",
    });

    expect(emitted).toEqual([
      {
        type: "daemon.config.reload.response",
        payload: {
          requestId: "reload-1",
          appliedPaths: ["daemon.hostnames"],
          restartRequiredPaths: ["daemon.listen"],
          overrideControlledPaths: ["daemon.push.expoAccessToken"],
        },
      },
    ]);
  });

  test("config reload failures return a correlated RPC error", async () => {
    const { subsystem, emitted } = makeSubsystem({
      reloadConfig: async () => {
        throw new Error("Invalid config");
      },
    });

    await subsystem.handleConfigReloadRequest({
      type: "daemon.config.reload.request",
      requestId: "reload-2",
    });

    expect(emitted).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "reload-2",
          requestType: "daemon.config.reload.request",
          error: "Invalid config",
          code: "handler_error",
        },
      },
    ]);
  });

  test("status reads the listen addresses on each request, so it follows interface changes", async () => {
    const addresses = [{ address: "127.0.0.1", port: 3737, kind: "loopback", interface: "lo" }];
    const { subsystem, emitted } = makeSubsystem({
      serverId: "srv-1",
      daemonRuntimeConfig: { listen: "127.0.0.1:3737", addresses: () => [...addresses] },
    });

    await subsystem.handleGetStatusRequest({ type: "daemon.get_status.request", requestId: "a-1" });
    addresses.push({
      address: "100.64.0.10",
      port: 3737,
      kind: "tailscale",
      interface: "utun4",
    });
    await subsystem.handleGetStatusRequest({ type: "daemon.get_status.request", requestId: "a-2" });

    expect(
      emitted.map((message) =>
        message.type === "daemon.get_status.response" ? message.payload.addresses : message.type,
      ),
    ).toEqual([
      [{ address: "127.0.0.1", port: 3737, kind: "loopback", interface: "lo" }],
      [
        { address: "127.0.0.1", port: 3737, kind: "loopback", interface: "lo" },
        { address: "100.64.0.10", port: 3737, kind: "tailscale", interface: "utun4" },
      ],
    ]);
  });
});

describe("DaemonSession problem log", () => {
  test("lists, deletes one entry, and clears", () => {
    const problemLog = new DaemonProblemStore({ hoorseHome: makeHome() });
    problemLog.record({ level: "warn", source: "daemon", message: "first" });
    problemLog.record({ level: "error", source: "daemon", message: "second" });
    const { subsystem, emitted } = makeSubsystem({
      daemonRuntimeConfig: { listen: null, problemLog },
    });

    subsystem.handleLogsRequest({ type: "daemon.logs.list.request", requestId: "list-1" });
    const listed = emitted.pop();
    if (listed?.type !== "daemon.logs.list.response") throw new Error("expected a list response");
    expect(listed.payload.daemon.entries.map((entry) => entry.message).sort()).toEqual([
      "first",
      "second",
    ]);

    const first = listed.payload.daemon.entries.find((entry) => entry.message === "first");
    subsystem.handleLogsRequest({
      type: "daemon.logs.delete.request",
      requestId: "delete-1",
      log: { kind: "daemon" },
      ids: [first!.id],
    });
    expect(emitted.pop()).toEqual({
      type: "daemon.logs.delete.response",
      payload: { requestId: "delete-1", deleted: [first!.id] },
    });
    expect(problemLog.list().daemon.entries.map((entry) => entry.message)).toEqual(["second"]);

    subsystem.handleLogsRequest({ type: "daemon.logs.clear.request", requestId: "clear-1" });
    expect(emitted.pop()).toEqual({
      type: "daemon.logs.clear.response",
      payload: { requestId: "clear-1" },
    });
    expect(problemLog.list().daemon.entries).toEqual([]);
    problemLog.close();
  });

  // Ports still send delete and clear with a client target; those shapes stay, and name nothing.
  test("a client log target deletes and clears nothing", async () => {
    const problemLog = new DaemonProblemStore({ hoorseHome: makeHome() });
    try {
      problemLog.record({ level: "warn", source: "daemon", message: "kept" });
      const keptId = problemLog.list().daemon.entries[0]!.id;
      const { subsystem, emitted } = makeSubsystem({
        daemonRuntimeConfig: { listen: null, problemLog },
      });

      subsystem.handleLogsRequest({
        type: "daemon.logs.delete.request",
        requestId: "delete-1",
        log: { kind: "client", clientId: "cid_pixel" },
        ids: [keptId],
      });
      subsystem.handleLogsRequest({
        type: "daemon.logs.clear.request",
        requestId: "clear-1",
        log: { kind: "client", clientId: "cid_pixel" },
      });
      subsystem.handleLogsRequest({ type: "daemon.logs.list.request", requestId: "list-1" });

      expect(emitted).toEqual([
        {
          type: "daemon.logs.delete.response",
          payload: { requestId: "delete-1", deleted: [] },
        },
        { type: "daemon.logs.clear.response", payload: { requestId: "clear-1" } },
        {
          type: "daemon.logs.list.response",
          payload: {
            requestId: "list-1",
            daemon: expect.objectContaining({
              entries: [expect.objectContaining({ id: keptId, message: "kept" })],
            }),
          },
        },
      ]);
      expect(await problemLog.flush()).toBe(true);
    } finally {
      problemLog.close();
    }
  });

  test("answers with an error when the daemon keeps no problem log", () => {
    const { subsystem, emitted } = makeSubsystem({ daemonRuntimeConfig: { listen: null } });
    subsystem.handleLogsRequest({ type: "daemon.logs.list.request", requestId: "list-2" });
    expect(emitted).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "list-2",
          requestType: "daemon.logs.list.request",
          error: "This daemon keeps no problem log",
          code: "handler_error",
        },
      },
    ]);
  });
});
