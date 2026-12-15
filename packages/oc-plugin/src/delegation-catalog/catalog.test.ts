import { expect, test } from "bun:test";
import path from "node:path";
import { startOpenCode } from "./test-server";
import { waitForWrappedTool } from "./fixtures/plugin-copy";

test("one wrapped subagent and native agents survive tool and location reloads", async () => {
  const server = await startOpenCode({
    config: {
      plugins: [
        path.resolve(import.meta.dir, "../.."),
        path.resolve(import.meta.dir, "fixtures/catalog-probe"),
        "-opencode.config.command",
      ],
      agents: {
        worker: { mode: "all" },
        commandOnly: { mode: "subagent" },
      },
      commands: {
        explicit: { template: "Delegate", subagent: true },
        alias: { template: "Delegate", subtask: true },
        inferred: { template: "Delegate", agent: "commandOnly" },
      },
      experimental: { subagent_depth: 3 },
    },
  });
  async function catalog() {
    return (
      await server.request("/api/rpc/catalog-probe/catalog", {
        method: "POST",
        body: '{"input":null}',
      })
    ).output;
  }
  try {
    await waitForWrappedTool(server, "opencode-improved:");
    for (const reload of [null, "tools", "location"]) {
      if (reload === "tools")
        await server.request("/api/rpc/catalog-probe/reloadTools", {
          method: "POST",
          body: '{"input":null}',
        });
      if (reload === "location") await server.request("/api/location/reload", { method: "POST" });
      const current = await catalog();
      const subagents = current.tools.filter((tool: { id: string }) => tool.id === "subagent");
      expect(subagents).toHaveLength(1);
      expect(subagents[0].description).toStartWith("opencode-improved:");
      expect(current.agents.map((agent: { id: string }) => agent.id)).toEqual(
        expect.arrayContaining(["worker", "general", "explore"]),
      );
      const commands = current.commands.map((command: { name: string }) => command.name);
      expect(commands).toContain("init");
      for (const name of ["explicit", "alias", "inferred"]) expect(commands).not.toContain(name);
    }
  } finally {
    await server.stop();
  }
}, 60_000);

test("entry combines delegation and RPC contributions with MCP through every reload", async () => {
  const server = await startOpenCode({
    config: {
      plugins: [
        path.resolve(import.meta.dir, "fixtures/plugin-contributions"),
        path.resolve(import.meta.dir, "fixtures/catalog-probe"),
      ],
    },
  });
  async function rpc(method: string) {
    return (
      await server.request(`/api/rpc/opencode-improved/${method}`, {
        method: "POST",
        body: '{"input":null}',
      })
    ).output;
  }
  try {
    for (const reload of [null, "tools", "location"]) {
      if (reload === "tools")
        await server.request("/api/rpc/catalog-probe/reloadTools", {
          method: "POST",
          body: '{"input":null}',
        });
      if (reload === "location") await server.request("/api/location/reload", { method: "POST" });
      const subagent = await waitForWrappedTool(server, "Catalog contribution.");
      expect(subagent.description.match(/opencode-improved:/g)).toHaveLength(1);
      const catalog = await rpc("integration.catalog");
      expect(catalog.input.properties.catalogProbe).toEqual({ type: "boolean" });
      expect(catalog.options.codemode).toBe(false);
      expect(catalog.closed).toBe(reload === "location");
      expect(await rpc("integration.second")).toEqual({ ok: true });
      expect((await rpc("mcp.folder.get")).directory).toBe(server.directory);
      const current = (
        await server.request("/api/rpc/catalog-probe/catalog", {
          method: "POST",
          body: '{"input":null}',
        })
      ).output;
      expect(
        current.tools.filter((tool: { id: string }) => tool.id === "catalog_companion"),
      ).toHaveLength(1);
    }
  } finally {
    await server.stop();
  }
}, 60_000);
