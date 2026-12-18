import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { startOpenCode } from "./test-server";
import { copyPlugin, reloadCopiedPlugin } from "./fixtures/plugin-copy";
import { startFakeModel } from "../../test-utils/opencode-model";
import { problemsPlugin } from "../../test-utils/fixtures";
import { waitFor } from "../../test-utils/bun";

test("native agents and authored overrides survive agent, plugin and Location reloads", async () => {
  const plugin = await copyPlugin();
  const server = await startOpenCode({
    config: {
      plugins: [
        plugin.directory,
        path.resolve(import.meta.dir, "fixtures/catalog-probe"),
        problemsPlugin,
      ],
    },
  });
  try {
    const directory = path.join(server.root, "config/opencode/agents");
    await mkdir(directory, { recursive: true });
    await Bun.write(
      path.join(directory, "general.md"),
      "---\nmode: subagent\ndescription: Authored General\n---\nReturn a short answer.\n",
    );
    // This test covers retained overrides, not the timing of first discovery by the file watcher.
    await server.request("/api/rpc/catalog-probe/reloadAgents", {
      method: "POST",
      body: '{"input":null}',
    });
    for (const reload of [null, "agents", "plugin", "location"]) {
      if (reload === "agents")
        await server.request("/api/rpc/catalog-probe/reloadAgents", {
          method: "POST",
          body: '{"input":null}',
        });
      if (reload === "plugin") await reloadCopiedPlugin(server, plugin);
      if (reload === "location") await server.request("/api/location/reload", { method: "POST" });
      // A Location reload boots the Location again, plugins included: past waitFor's 1 s default on a busy host.
      await waitFor(
        async () => {
          const current = await server.request("/api/agent");
          expect(current.data, `reload=${reload}`).toContainEqual(
            expect.objectContaining({ id: "general", description: "Authored General" }),
          );
          expect(current.data).toContainEqual(expect.objectContaining({ id: "explore" }));
        },
        { timeout: 30_000 },
      );
      const info = await server.request("/api/rpc/test-problems/list", {
        method: "POST",
        body: '{"input":null}',
      });
      expect(
        info.output.problems.filter((problem: { code: string }) =>
          problem.code.startsWith("delegation."),
        ),
      ).toEqual([]);
    }
  } finally {
    await server.stop();
    await plugin.stop();
  }
}, 60_000);

// The CLI route: a native Agent without a configured model gives its child the model the parent ran on.
// The precedence (caller, then Agent, then parent) is asserted through the API route in
// ../delegation/subagent-launch.e2e.test.ts.
test.each(["general", "explore"] as const)(
  "%s delegation inherits the parent's model",
  async (agent) => {
    const model = startFakeModel({
      turns: [
        {
          toolCalls: [
            {
              name: "subagent",
              args: { agent, description: `Probe ${agent}`, prompt: "Return allowed child" },
            },
          ],
        },
        { text: "Allowed child" },
        // Parent continuation and inherited child may race for the shared model cursor.
        { text: "Allowed child" },
        { text: "Parent acknowledged the native child report" },
      ],
    });
    const server = await startOpenCode({
      managed: true,
      config: {
        ...model.config,
        plugins: [
          "-opencode.provider.*",
          "-opencode.models.dev",
          path.resolve(import.meta.dir, "../.."),
        ],
        permissions: [{ action: "*", resource: "*", effect: "allow" }],
      },
    });
    try {
      const cli = server.startCli([
        "run",
        "--model",
        "hoorse-test/scripted",
        "--format",
        "json",
        "--title",
        "Native model contract",
        "Delegate once",
      ]);
      const [code] = await cli.completed;
      expect(code, cli.output()).toBe(0);
      const sessions = (await server.client.session.list()).data;
      const parent = sessions.find(
        (session) => session.title === "Native model contract" && session.parentID === undefined,
      );
      expect(parent).toBeDefined();
      const children = (await server.client.session.list({ parentID: parent!.id })).data;
      expect(children).toHaveLength(1);
      expect(children[0].agent).toBe(agent);
      expect(children[0].model).toMatchObject({ providerID: "hoorse-test", id: "scripted" });
      await server.client.experimental.session.wait({ sessionID: children[0]!.id });
      expect((await server.client.session.get({ sessionID: children[0]!.id })).outcome).toBe(
        "succeeded",
      );
      const context = await server.client.session.context({ sessionID: children[0]!.id });
      expect(JSON.stringify(context)).toContain("Allowed child");
      await waitFor(
        async () => {
          const reports = (await server.client.session.context({ sessionID: parent!.id })).filter(
            (message) => message.metadata?.source === "subagent",
          );
          expect(reports).toMatchObject([
            {
              metadata: { childID: children[0]!.id, state: "completed" },
              text: expect.stringContaining("Allowed child"),
            },
          ]);
        },
        { timeout: 30_000 },
      );
      await server.client.experimental.session.wait({ sessionID: parent!.id });
      expect((await server.client.session.get({ sessionID: parent!.id })).outcome).toBe(
        "succeeded",
      );
    } finally {
      await server.stop();
      await model.stop();
    }
  },
  60_000,
);
