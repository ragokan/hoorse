import { expect, test } from "bun:test";
import path from "node:path";
import { startOpenCode } from "./test-server";
import { startFakeModel } from "../../test-utils/opencode-model";
import { reactivatePlugin, waitForWrappedTool } from "./fixtures/plugin-copy";
import { waitFor } from "../../test-utils/bun";

interface FunctionTool {
  function: { name: string; description: string };
}

test("run, TUI and API send one wrapped subagent to the model; mentions create no children", async () => {
  const childRelease = Promise.withResolvers<void>();
  const model = startFakeModel({
    turns: [
      ...Array.from({ length: 9 }, () => ({ text: "catalog captured" })),
      {
        toolCalls: [
          {
            name: "subagent",
            args: {
              agent: "worker",
              description: "Native executor probe",
              prompt: "Return catalog captured",
            },
          },
        ],
      },
      { text: "catalog captured" },
      { text: "Native child report acknowledged" },
    ],
    scripts: { child: [{ text: "catalog captured", responseGate: childRelease.promise }] },
  });
  const server = await startOpenCode({
    managed: true,
    config: {
      ...model.config,
      plugins: [
        "-opencode.provider.*",
        "-opencode.models.dev",
        path.resolve(import.meta.dir, "../.."),
        path.resolve(import.meta.dir, "fixtures/catalog-probe"),
        "-opencode.config.command",
      ],
      agents: {
        ...model.config.agents,
        general: { disabled: true },
        explore: { disabled: true },
        worker: { mode: "all", model: { providerID: "hoorse-test", model: "child" } },
      },
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    },
  });
  function calls() {
    return model.requests.flatMap((request) => {
      const body = request.body;
      if (!body || typeof body !== "object" || !("tools" in body) || !Array.isArray(body.tools))
        return [];
      const subagents = body.tools.filter((tool: unknown): tool is FunctionTool => {
        if (!tool || typeof tool !== "object" || !("function" in tool)) return false;
        const definition = tool.function;
        return (
          !!definition &&
          typeof definition === "object" &&
          "name" in definition &&
          definition.name === "subagent" &&
          "description" in definition &&
          typeof definition.description === "string"
        );
      });
      return subagents.length ? [subagents] : [];
    });
  }
  async function waitForCalls(count: number, output: () => string) {
    const deadline = Date.now() + 20_000;
    while (calls().length < count) {
      if (Date.now() > deadline)
        throw new Error(
          `Model saw ${calls().length}/${count} catalogs; ${output()}; requests=${JSON.stringify(model.requests)}`,
        );
      await Bun.sleep(50);
    }
  }
  async function exerciseClients() {
    const before = calls().length;
    const run = server.startCli([
      "run",
      "--model",
      "hoorse-test/scripted",
      "--agent",
      "build",
      "--format",
      "json",
      "--title",
      "Run catalog",
      "probe",
    ]);
    await waitForCalls(before + 1, run.output);
    const [code] = await run.completed;
    expect(code).toBe(0);
    expect(run.output()).toContain("catalog captured");
    const tui = server.startCli(
      [server.directory, "--prompt", "@general @explore @worker probe"],
      true,
    );
    await waitForCalls(before + 2, tui.output);
    expect(tui.output().length).toBeGreaterThan(0);
    const tuiRequest = model.requests.findLast((request) => request.kind === "primary");
    for (const mention of ["@general", "@explore", "@worker"])
      expect(JSON.stringify(tuiRequest?.body)).toContain(mention);
    await tui.stop();
    const created = await server.request("/api/session", {
      method: "POST",
      body: JSON.stringify({
        title: "API catalog",
        location: { directory: server.directory },
        model: { providerID: "hoorse-test", id: "scripted" },
      }),
    });
    await server.request(`/api/session/${created.data.id}/prompt`, {
      method: "POST",
      body: JSON.stringify({
        text: "@general @explore @worker probe",
        agents: [
          { name: "general", mention: { start: 0, end: 8, text: "@general" } },
          { name: "explore", mention: { start: 9, end: 17, text: "@explore" } },
          { name: "worker", mention: { start: 18, end: 25, text: "@worker" } },
        ],
      }),
    });
    await waitForCalls(before + 3, () => "API prompt");
    const sessions = await server.request("/api/session");
    expect(sessions.data.filter((session: { parentID?: string }) => session.parentID)).toEqual([]);
    const context = JSON.stringify(await server.request(`/api/session/${created.data.id}/context`));
    for (const mention of ["@general", "@explore", "@worker"]) expect(context).toContain(mention);
  }
  try {
    await waitForWrappedTool(server, "opencode-improved:");
    await exerciseClients();
    await reactivatePlugin(server);
    await exerciseClients();
    await server.request("/api/location/reload", { method: "POST" });
    await exerciseClients();
    for (const subagents of calls()) {
      expect(subagents).toHaveLength(1);
      expect(subagents[0].function.description).toStartWith("opencode-improved:");
      expect(subagents[0].function.description.match(/opencode-improved:/g)).toHaveLength(1);
    }
    const delegated = server.startCli([
      "run",
      "--model",
      "hoorse-test/scripted",
      "--agent",
      "build",
      "--format",
      "json",
      "--title",
      "Native executor",
      "catalog-child-task",
    ]);
    // A CLI that starts, connects and runs a turn: seconds on a busy machine.
    await waitFor(
      async () => {
        const sessions = (await server.client.session.list()).data;
        const parent = sessions.find(
          (session) => session.title === "Native executor" && session.parentID === undefined,
        );
        expect(
          parent !== undefined && sessions.some((session) => session.parentID === parent.id),
        ).toBe(true);
      },
      { timeout: 20_000, interval: 50 },
    );
    const finalSessions = await server.request("/api/session");
    const parent = finalSessions.data.find(
      (session: { title?: string; parentID?: string }) =>
        session.title === "Native executor" && session.parentID === undefined,
    );
    expect(parent).toBeDefined();
    const children = finalSessions.data.filter(
      (session: { parentID?: string }) => session.parentID,
    );
    expect(children).toHaveLength(1);
    expect(children[0].agent).toBe("worker");
    await server.client.experimental.session.wait({ sessionID: parent.id });
    childRelease.resolve();
    expect((await delegated.completed)[0], delegated.output()).toBe(0);
    await server.client.experimental.session.wait({ sessionID: children[0].id });
    expect((await server.client.session.get({ sessionID: children[0].id })).outcome).toBe(
      "succeeded",
    );
    await waitFor(async () => {
      const reports = (await server.client.session.context({ sessionID: parent.id })).filter(
        (message) => message.metadata?.source === "subagent",
      );
      expect(reports).toMatchObject([
        { metadata: { childID: children[0].id, state: "completed" } },
      ]);
    });
    await server.client.experimental.session.wait({ sessionID: parent.id });
    expect((await server.client.session.get({ sessionID: parent.id })).outcome).toBe("succeeded");
    expect(
      model.requests.filter(
        (request) => request.kind === "primary" && request.model === "scripted",
      ),
    ).toHaveLength(12);
    expect(
      model.requests.filter((request) => request.kind === "primary" && request.model === "child"),
    ).toHaveLength(1);
  } finally {
    childRelease.resolve();
    await server.stop();
    await model.stop();
  }
}, 80_000);
