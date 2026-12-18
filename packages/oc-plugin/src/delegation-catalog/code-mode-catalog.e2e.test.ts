import { expect, test } from "bun:test";
import path from "node:path";
import { startFakeModel } from "../../test-utils/opencode-model";
import { startOpenCode } from "./test-server";

/** Pinned: an agent must see how to wait for a child without having to look for the tool. */
const pinnedTools = ["subagent_status", "subagent_wait"];
/** Left to `search`, which the namespace line points to. */
const searchedTools = ["peer_status", "subagent_archive", "subagent_cancel", "subagent_list"];

/**
 * Since OpenCode 2.6.0 the Code Mode catalog lists only pinned tools with a signature; every other
 * namespace appears by name and its tools are left to `search`. The two delegation tools an agent
 * needs on sight are pinned, and the rest cost nothing until an agent looks for them.
 */
test("pinned delegation tools are listed with signatures beside an unpinned namespace", async () => {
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
    // The bystander namespace is listed by name only.
    expect(instructions).toContain("- bulk //");
    expect(instructions).not.toContain("tools.bulk.");
    // Every pinned delegation tool is listed in full, and the others only through `search`.
    for (const name of pinnedTools) expect(instructions).toContain(`tools.delegation.${name}(`);
    for (const name of [...searchedTools, "models"])
      expect(instructions).not.toContain(`.${name}(`);
    expect(instructions).toContain("(more: search)");
  } finally {
    await server.stop();
    await model.stop();
  }
}, 60_000);

/** The first primary request that carries the plugin's tools, as the fake model received it. */
async function primaryRequest(disable: readonly string[]) {
  const model = startFakeModel({
    turns: Array.from({ length: 12 }, () => ({ text: "Nothing to run" })),
  });
  const server = await startOpenCode({
    managed: true,
    config: { ...model.config, plugins: [path.resolve(import.meta.dir, "../.."), ...disable] },
  });
  try {
    const session = await server.client.session.create({
      location: { directory: server.directory },
    });
    const deadline = Date.now() + 15_000;
    let body = "";
    while (!body.includes("tools.delegation.") && Date.now() < deadline) {
      model.requests.length = 0;
      await server.client.session.prompt({ sessionID: session.id, text: "Go" });
      await server.client.experimental.session.wait({ sessionID: session.id });
      body = JSON.stringify(model.requests.find((request) => request.kind === "primary")?.body);
    }
    return body;
  } finally {
    await server.stop();
    await model.stop();
  }
}

/**
 * OpenCode 2.6.0's `opencode.session.create` and `opencode.session.prompt` reach other sessions without
 * peer_send's guards (no admission, no rate or loop limit). A host that denies them removes the plugin that
 * adds them; the plugin's peer tools stay.
 */
test("-opencode.tool.cross-session removes the native session tools and keeps the peer tools", async () => {
  const native = /opencode[._]session[._](?:create|prompt)\b/;
  const [stock, denied] = await Promise.all([
    primaryRequest([]),
    primaryRequest(["-opencode.tool.cross-session"]),
  ]);
  // The precondition: a stock 2.6.0 session offers them, so their absence below is the setting's doing.
  expect(stock).toMatch(native);
  expect(denied).not.toMatch(native);
  for (const body of [stock, denied]) {
    expect(body).toContain('"peer_send"');
    // peer_status is left to `search`; the delegation namespace is still named.
    expect(body).toContain("- delegation //");
  }
}, 90_000);
