import { OC_PLUGIN_ROOT } from "../../../../test-utils/opencode-plugin";
import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { waitFor } from "../../../../test-utils/bun.js";
import { awaitLocationActivation } from "../../../../test-utils/opencode.js";
import { OpenCodeBridge } from "./index.js";
import { isolatedOpenCode } from "./test-utils/isolated.js";
import { createTestHoorseDaemon } from "../server/test-utils/hoorse-daemon.js";
import { openSessionSocket } from "../server/test-utils/websocket-client.js";
import { OWNER, eventsOf, json, slowActivation } from "./test-utils/bridge-calls.js";
import type { OpenCodeOutbound } from "@hoorse/protocol/opencode";

// Split from bridge.e2e.test.ts: each case starts its own OpenCode, so these run beside the rest of
// that file instead of after it.

test("a read that needs a cold Location's plugins waits for their activation, then is answered", async () => {
  // Hold the local batch across multiple readiness polls.
  const slow = await slowActivation(`() => new Promise((resolve) => setTimeout(resolve, 5_500))`);
  const cold = await isolatedOpenCode({ plugins: [slow.href] });
  const coldBridge = new OpenCodeBridge({ serviceFile: cold.serviceFile });
  try {
    const waitStarted = performance.now();
    const limits = await coldBridge.call(OWNER, {
      type: "opencode.call.request",
      requestId: randomUUID(),
      method: "GET",
      path: "/api/experimental/usage/limits",
      query: { "location[directory]": cold.directory },
    });
    expect(performance.now() - waitStarted).toBeGreaterThanOrEqual(5_000);
    expect(limits.payload.error).toBeNull();
    expect(limits.payload.status).toBe(200);
    expect(json<{ location: { directory: string } }>(limits).location.directory).toBe(
      cold.directory,
    );
  } finally {
    await coldBridge.close();
    await cold.close();
    await slow.remove();
  }
}, 60_000);

test("a Location that never finishes activating ends the wait with a named, bounded error", async () => {
  const hung = await slowActivation(`() => new Promise(() => {})`);
  const cold = await isolatedOpenCode({ plugins: [hung.href] });
  const coldBridge = new OpenCodeBridge({ serviceFile: cold.serviceFile, activationWaitMs: 500 });
  try {
    const limits = await coldBridge.call(OWNER, {
      type: "opencode.call.request",
      requestId: randomUUID(),
      method: "GET",
      path: "/api/experimental/usage/limits",
      query: { "location[directory]": cold.directory },
    });
    expect(limits.payload).toMatchObject({
      status: 0,
      error: {
        code: "location_not_ready",
        message: "OpenCode is still activating this folder's plugins. Try again in a moment.",
      },
    });
  } finally {
    await coldBridge.close();
    await cold.close();
    await hung.remove();
  }
}, 60_000);

test("two Hoorse clients share OpenCode marks and recover them only on the same database", async () => {
  const scoped = await isolatedOpenCode({ plugins: [OC_PLUGIN_ROOT] });
  const controlFolder = join(scoped.env.XDG_DATA_HOME!, "opencode-improved/control");
  let allowNative = true;
  const daemon = await createTestHoorseDaemon({
    opencodeBridge: {
      serviceFile: scoped.serviceFile,
      controlFolder,
      endpointProvider: async () => {
        if (!allowNative) throw new Error("Native HTTP is blocked for the local snapshot");
        return { url: scoped.url, password: scoped.password };
      },
    },
  });
  const sockets: Awaited<ReturnType<typeof openSessionSocket>>[] = [];
  try {
    await awaitLocationActivation({ client: scoped.client, directory: scoped.directory });
    for (const id of ["marks-device-a", "marks-device-b"]) {
      const socket = await openSessionSocket(daemon.port, id);
      sockets.push(socket);
      socket.send({
        type: "opencode.events.subscribe.request",
        requestId: "discovery",
        discovery: true,
        folders: [],
        sessions: [],
      });
      expect(await socket.reply("opencode.events.subscribe.response", "discovery")).toMatchObject({
        payload: { error: null },
      });
    }
    const [first, second] = [sockets[0]!, sockets[1]!];
    const marks = async (
      socket: typeof first,
      method: "snapshot" | "apply",
      input: object = {},
    ) => {
      const requestId = randomUUID();
      socket.send({
        type: "opencode.call.request",
        method: "POST",
        path: `/api/rpc/opencode-improved/marks.${method}`,
        body: { input },
        requestId,
      });
      return socket
        .reply("opencode.call.response", requestId, { timeout: 8_000 })
        .catch((error: unknown) => {
          const failure = socket.messages.find(
            (message) => message.type === "rpc_error" && message.payload.requestId === requestId,
          );
          throw failure ? new Error(JSON.stringify(failure.payload), { cause: error }) : error;
        });
    };
    const pin = (socket: typeof first, sessionID: string) =>
      marks(socket, "apply", { sessionID, action: { op: "pin.set", pinned: true } });
    interface Snapshot {
      output: {
        epoch: string;
        revision: number;
        rows: { sessionID: string; pinnedAt: number | null; doneStay: number | null }[];
      };
    }
    const rows = [];
    for (let i = 0; i < 21; i++)
      rows.push(await scoped.client.session.create({ location: { directory: scoped.directory } }));
    for (const row of rows.slice(0, 19))
      expect((await pin(first, row.id)).payload.status).toBe(200);

    const done = await marks(first, "apply", {
      sessionID: rows[19]!.id,
      action: { op: "done.set", stay: rows[19]!.time.created },
    });
    expect(JSON.stringify(done.payload.body)).toContain(
      "Only an Idle session can be marked as done",
    );

    const race = await Promise.all([pin(first, rows[19]!.id), pin(second, rows[20]!.id)]);
    expect(race.filter(({ payload }) => payload.status === 200)).toHaveLength(1);
    expect(
      JSON.stringify(race.find(({ payload }) => payload.status !== 200)?.payload.body),
    ).toContain("Pin at most 20 chats");
    // This freshly admitted reader has no discovery subscription or cached marks. It must see
    // the acknowledged write with the daemon's native HTTP path blocked.
    const viewer = await openSessionSocket(daemon.port, "marks-viewer", ["session.read"]);
    sockets.push(viewer);
    const localSnapshot = async () => {
      allowNative = false;
      try {
        return json<Snapshot>(await marks(viewer, "snapshot")).output;
      } finally {
        allowNative = true;
      }
    };
    const snapshot = await localSnapshot();
    expect(snapshot.revision).toBe(20);
    expect(snapshot.rows).toHaveLength(20);
    const competing = new Set(rows.slice(19).map((row) => row.id));
    const winners = snapshot.rows.filter(({ sessionID }) => competing.has(sessionID));
    expect(winners).toHaveLength(1);
    const winner = winners[0]!.sessionID;
    for (const socket of [first, second]) {
      await waitFor(() =>
        expect(
          eventsOf(
            socket.messages.filter((m): m is OpenCodeOutbound => m.type === "opencode.event"),
          ),
        ).toContainEqual(
          expect.objectContaining({
            type: "rpc.opencode-improved.marks.changed",
            data: {
              epoch: snapshot.epoch,
              revision: 20,
              change: { sessionID: winner, pinnedAt: expect.any(Number), doneStay: null },
            },
          }),
        ),
      );
    }
    const before = rows.find((row) => row.id === winner)!;
    expect((await scoped.client.session.get({ sessionID: winner })).time.updated).toBe(
      before.time.updated,
    );

    const denied = await marks(viewer, "apply", {
      sessionID: winner,
      action: { op: "pin.set", pinned: false },
    });
    expect(denied.payload.error?.code).toBe("permission_denied");

    await scoped.client.session.prompt({ sessionID: winner, text: "Finish the fixture turn" });
    await scoped.client.experimental.session.wait({ sessionID: winner });
    const settled = await scoped.client.session.get({ sessionID: winner });
    const idle = settled.time.idle!;
    const viewed = await fetch(new URL(`/api/session/${winner}/view`, scoped.url), {
      method: "POST",
      headers: { ...scoped.headers, "content-type": "application/json" },
      body: JSON.stringify({ idle }),
    });
    expect(viewed.status).toBe(204);
    const stay = Math.max(settled.time.created, settled.time.busy ?? 0, idle);
    const marked = await marks(first, "apply", {
      sessionID: winner,
      action: { op: "done.set", stay },
    });
    expect(marked.payload.status).toBe(200);
    const withDone = await localSnapshot();
    expect(withDone.revision).toBe(21);
    expect(withDone.rows.find((row) => row.sessionID === winner)?.doneStay).toBe(stay);

    const restart = async () => {
      await scoped.restart();
      await awaitLocationActivation(
        { client: scoped.client, directory: controlFolder },
        { pluginID: "opencode-improved" },
      );
    };
    await restart();
    await waitFor(async () => expect(await localSnapshot()).toEqual(withDone), { timeout: 10_000 });
    scoped.env.OPENCODE_DB = join(scoped.root, "different.db");
    await restart();
    let fresh: Snapshot["output"] | undefined;
    await waitFor(
      async () => {
        fresh = await localSnapshot();
      },
      { timeout: 10_000 },
    );
    expect(fresh).toMatchObject({ revision: 0, rows: [] });
    expect(fresh?.epoch).not.toBe(snapshot.epoch);
  } finally {
    await Promise.all(sockets.map((socket) => socket.close()));
    await daemon.close();
    await scoped.close();
  }
}, 60_000);
