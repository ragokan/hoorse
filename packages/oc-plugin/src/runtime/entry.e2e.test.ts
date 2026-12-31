import { expect, test } from "bun:test";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  eventually,
  improvedPlugin,
  problemsPlugin,
  reported,
  requests,
} from "../../test-utils/fixtures";
import { startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { object } from "../delegation/values";

const counter = join(import.meta.dir, "fixtures/module-count");
const held = (gate: string) => ({ text: ["one ", "two"], pauses: [{ after: 0, gate }] });

test("two folders share one evaluation of the plugin, and closing, reloading or reconfiguring one leaves the other working", async () => {
  const model = startFakeModel({
    turns: [{ text: "ok" }],
    scripts: {
      closed: [held("closed"), { text: "again" }],
      kept: [held("kept-1"), held("kept-2"), held("kept-3")],
    },
  });
  const service = await startOpenCode({
    config: model.config,
    plugins: [improvedPlugin, problemsPlugin, counter],
    plain: { env: { OPENCODE_DISABLE_PROJECT_CONFIG: undefined } },
  });
  try {
    const api = requests(service);
    const { client } = service;
    const folder = async (name: string) => {
      const directory = join(await realpath(service.root), name);
      await mkdir(directory);
      const session = await client.session.create({
        location: { directory },
        model: { providerID: "hoorse-test", id: name },
      });
      return { directory, sessionID: session.id };
    };
    const closed = await folder("closed");
    const kept = await folder("kept");
    const settlement = (from: string, sessionID: string) =>
      api.rpc(from, "sessions.settlement", { sessionID });
    const running = { settlement: "subtree-v1", running: true, settled: false };
    const settled = { settlement: "subtree-v1", running: false, settled: true };
    const counts = async () =>
      (
        await client.rpc.call({
          rpcID: "test-module-count",
          method: "read",
          input: null,
          location: { directory: kept.directory },
        })
      ).output;
    /** Every area with state of its own answers in `directory` while the other folder is as the step left it. */
    const works = async (directory: string, sessionID: string, pinned: boolean) => {
      await api.rpc(directory, "marks.apply", { sessionID, action: { op: "pin.set", pinned } });
      const marks = await api.rpc(directory, "marks.snapshot", {});
      expect(JSON.stringify(marks).includes(sessionID)).toBe(pinned);
      expect(
        await api.rpc(directory, "sessions.pending.list", {
          sessions: [{ id: sessionID, location: { directory } }],
        }),
      ).toEqual({ permissions: [], forms: [] });
      expect(await api.rpc(directory, "mcp.folder.get", null)).toMatchObject({ directory });
      expect(await api.rpc(directory, "work.state", { sessionID })).toMatchObject({ links: {} });
    };

    await client.session.prompt({ sessionID: closed.sessionID, text: "Start" });
    await client.session.prompt({ sessionID: kept.sessionID, text: "Start" });
    await model.pauseReached("closed");
    await model.pauseReached("kept-1");
    expect(await settlement(kept.directory, kept.sessionID)).toEqual(running);
    expect(await counts()).toMatchObject({ loaded: true, modules: 1 });

    // Close one folder while both sessions run.
    await client.debug.location.evict({ location: { directory: closed.directory } });
    await works(kept.directory, kept.sessionID, true);
    expect(await settlement(kept.directory, kept.sessionID)).toEqual(running);
    model.releaseGate("kept-1");
    await client.experimental.session.wait({ sessionID: kept.sessionID });
    expect(await settlement(kept.directory, kept.sessionID)).toEqual(settled);

    // Opened again, it works like a new one.
    model.releaseGate("closed");
    await works(closed.directory, closed.sessionID, true);

    // Reload every folder while a session runs in one. Only a config change reloads one alone: the step after this.
    await client.session.prompt({ sessionID: kept.sessionID, text: "Again" });
    await model.pauseReached("kept-2");
    await client.location.reload();
    await works(kept.directory, kept.sessionID, false);
    await works(closed.directory, closed.sessionID, false);
    model.releaseGate("kept-2");
    await client.experimental.session.wait({ sessionID: kept.sessionID });

    // Change its config while its session runs: the plugin's part in that folder follows it, the other's doesn't.
    await client.session.prompt({ sessionID: kept.sessionID, text: "Once more" });
    await model.pauseReached("kept-3");
    await Bun.write(
      join(kept.directory, "opencode.json"),
      JSON.stringify({
        // Other options set a plugin up again; both get one, as only the counter shows that it happened.
        plugins: [improvedPlugin, counter].map((plugin) => ({
          package: plugin,
          options: { changed: true },
        })),
        mcp: { servers: { added: { type: "local", command: ["true"], disabled: true } } },
      }),
    );
    await eventually(async () =>
      expect(JSON.stringify(await api.rpc(kept.directory, "mcp.folder.get", null))).toContain(
        "added",
      ),
    );
    expect(JSON.stringify(await api.rpc(closed.directory, "mcp.folder.get", null))).not.toContain(
      "added",
    );
    // Each folder at first, both on the reload, one after it was closed and one for its config.
    await eventually(async () => expect(object(await counts()).setups).toBeGreaterThanOrEqual(6));
    await works(kept.directory, kept.sessionID, true);
    model.releaseGate("kept-3");
    await client.experimental.session.wait({ sessionID: kept.sessionID });
    expect((await client.session.get({ sessionID: kept.sessionID })).outcome).toBe("succeeded");
    expect(await settlement(closed.directory, kept.sessionID)).toEqual(settled);

    expect(await counts()).toMatchObject({ loaded: true, modules: 1 });
    expect((await reported(client, kept.directory)).problems).toEqual([]);
  } finally {
    await service.stop();
    await model.stop();
  }
}, 90_000);
