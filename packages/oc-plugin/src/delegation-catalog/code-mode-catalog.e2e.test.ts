import { expect, test } from "bun:test";
import path from "node:path";
import { startFakeModel } from "../../test-utils/opencode-model";
import { startOpenCode } from "./test-server";

const delegationTools = [
  "models",
  "peer_status",
  "subagent_archive",
  "subagent_cancel",
  "subagent_list",
  "subagent_status",
  "subagent_wait",
];

/**
 * OpenCode inlines Code Mode catalog entries up to a token budget and leaves the rest to `search`.
 * A busy session (MCP servers, the app's browser tools) exceeds it, so unpinned delegation tools
 * would vanish from the instructions and an agent would have to know to look for `subagent_wait`.
 */
test("pinned delegation tools stay in the inlined catalog when it overflows", async () => {
  const model = startFakeModel({
    turns: Array.from({ length: 12 }, () => ({ text: "Nothing to run" })),
  });
  const server = await startOpenCode({
    managed: true,
    config: {
      ...model.config,
      plugins: [
        path.resolve(import.meta.dir, "../.."),
        path.resolve(import.meta.dir, "fixtures/catalog-bulk"),
      ],
    },
  });
  try {
    const session = await server.client.session.create({
      location: { directory: server.directory },
    });
    // The plugin's tools load asynchronously; wait until the request carries them.
    const deadline = Date.now() + 15_000;
    let instructions = "";
    while (!instructions.includes("tools.delegation.") && Date.now() < deadline) {
      model.requests.length = 0;
      await server.client.session.prompt({ sessionID: session.id, text: "Go" });
      await server.client.experimental.session.wait({ sessionID: session.id });
      instructions = JSON.stringify(
        model.requests.find((request) => request.kind === "primary")?.body,
      );
    }
    // The precondition: the bystander namespace overflowed the budget, so the catalog is partial.
    expect(instructions).toContain("The catalog is partial");
    expect(instructions).toMatch(/- bulk \(40 tools, (?:none|[1-9]\d*) shown\)/);
    // Every pinned delegation tool is still listed in full.
    expect(instructions).toContain(`- delegation (${delegationTools.length} tools)`);
    for (const name of delegationTools) expect(instructions).toContain(`tools.delegation.${name}(`);
  } finally {
    await server.stop();
    await model.stop();
  }
}, 60_000);
