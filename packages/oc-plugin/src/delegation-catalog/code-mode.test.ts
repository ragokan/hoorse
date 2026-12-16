import { expect, test } from "bun:test";
import path from "node:path";
import { startOpenCode } from "./test-server";

interface Listed {
  id: string;
  name: string;
  description: string;
  options: {
    codemode?: boolean | { pinned?: boolean };
    namespace?: string;
    permission?: string;
  } | null;
}

const delegationTools = [
  "models",
  "subagent_archive",
  "subagent_cancel",
  "subagent_list",
  "subagent_status",
  "subagent_wait",
];
const webTools = ["webfetch", "websearch"];
const directTools = ["subagent", "subagent_send"];

test("the read, wait, cancel and archive tools register in Code Mode; launch and send stay direct", async () => {
  const server = await startOpenCode({
    config: {
      plugins: [
        path.resolve(import.meta.dir, "../.."),
        path.resolve(import.meta.dir, "fixtures/catalog-probe"),
      ],
    },
  });
  async function tools(): Promise<Listed[]> {
    const deadline = Date.now() + 15_000;
    for (;;) {
      try {
        return (
          await server.request("/api/rpc/catalog-probe/catalog", {
            method: "POST",
            body: '{"input":null}',
          })
        ).output.tools;
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await Bun.sleep(50);
      }
    }
  }
  try {
    for (const reload of [null, "tools", "location"]) {
      if (reload === "tools")
        await server.request("/api/rpc/catalog-probe/reloadTools", {
          method: "POST",
          body: '{"input":null}',
        });
      if (reload === "location") await server.request("/api/location/reload", { method: "POST" });
      const listed = await tools();
      const byID = new Map(listed.map((tool) => [tool.id, tool]));
      for (const name of delegationTools)
        // The permission action stays the bare name: a rule for `subagent_wait` still applies.
        expect(byID.get(`delegation_${name}`)?.options).toEqual({
          codemode: { pinned: true },
          namespace: "delegation",
          permission: name,
        });
      for (const name of [...directTools, ...webTools]) {
        expect(byID.get(name)?.options?.codemode).toBe(false);
        expect(byID.get(name)?.options?.namespace).toBeUndefined();
      }
      // Moved, not duplicated: no direct copy of a Code Mode tool remains.
      for (const id of [
        ...delegationTools,
        ...webTools.map((name) => `web_${name}`),
        "opencode_models",
      ])
        expect(byID.has(id)).toBe(false);
      for (const name of [...delegationTools, ...webTools])
        expect(listed.filter((tool) => tool.name === name)).toHaveLength(1);
      for (const name of ["subagent_wait", "subagent_status"]) {
        const description = byID.get(`delegation_${name}`)!.description;
        expect(description).toContain("Inside execute, call tools.delegation.subagent_wait");
        expect(description).toContain(
          "delegation_subagent_wait or delegation_subagent_status when execute is unavailable",
        );
        expect(description).not.toContain("Use subagent_wait/status");
      }
      expect(byID.get("subagent")!.description).toContain("tools.delegation.subagent_status");
    }
  } finally {
    await server.stop();
  }
}, 60_000);
