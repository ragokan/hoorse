import { expect, test } from "bun:test";
import { startIsolated } from "./isolated";

interface McpAnswer {
  response: {
    mcp_response: {
      result?: { content: { text: string }[]; isError: boolean };
      error?: { message: string };
    };
  };
}

/** The text a Claude MCP call came back with, or the protocol error that refused it. */
function answered(record: McpAnswer) {
  const { result, error } = record.response.mcp_response;
  return error?.message ?? result?.content.map((part) => part.text).join("\n") ?? "";
}

// Covered: the MCP list and Code Mode catalog, the PreToolUse hook and `--allowedTools` gates, the
// search itself, and the result coming back to Claude's next turn (the fake has no model, so its
// answering turn repeats the tool result and the test reads that turn from the OpenCode session).
// Not covered: a real model choosing to write the script or reading the result well.
test("Claude reaches native full Code Mode websearch through the MCP execute tool", async () => {
  const service = await startIsolated({
    config: {
      websearch: { provider: "fixture-search" },
      experimental: { full_codemode: true },
      permissions: [{ action: "websearch", resource: "*", effect: "allow" }],
      agents: {
        searchchild: { description: "Search child", mode: "subagent" },
        nosearch: {
          description: "Search denied",
          mode: "subagent",
          permissions: [{ action: "websearch", resource: "*", effect: "deny" }],
        },
      },
    },
    env: { S1_FAKE_SEARCH: "1" },
  });
  try {
    await service.claudeReady();
    const create = async (title: string, extra: Record<string, unknown> = {}) =>
      service.claudeSession({ title, ...extra });
    const prompt = async (sessionID: string, text: string) => {
      await service.call(`/api/session/${sessionID}/prompt`, { text });
      await service.call(`/api/experimental/session/${sessionID}/wait`, {});
    };
    // What Claude's turn after the tool call said, as OpenCode recorded it.
    const lastAnswer = async (sessionID: string) => {
      const history = await service.client.session.context({ sessionID });
      const turn = history.findLast((message) => message.type === "assistant");
      if (turn?.type !== "assistant") throw new Error("No assistant turn");
      return turn.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    };
    const catalogs = async () =>
      (await service.records(".search-catalog")).map(
        (record) =>
          record.response.mcp_response.result.tools.map(
            (tool: { name: string }) => tool.name,
          ) as string[],
      );

    // (1) The MCP list offers `execute`, and the Code Mode catalog Claude is given lists the tool.
    const session = await create("Web search");
    await prompt(session, "SEARCH_CATALOG");
    const [rootTools] = await catalogs();
    expect(rootTools).toContain("execute");
    expect(rootTools).not.toContain("websearch");
    expect(rootTools).not.toContain("webfetch");

    // (4) `--allowedTools=mcp__opencode__*` is what lets `execute` run: the fake Claude enforces it.
    expect(
      (await service.records()).some((entry) =>
        entry.argv.includes("--allowedTools=mcp__opencode__*"),
      ),
    ).toBe(true);

    // (2) A script running `tools.websearch` gets the native flat result list.
    await prompt(session, "SEARCH_CALL");
    expect(await service.records(".search-executions")).toEqual([{ query: "fixture query" }]);
    const [rootResult] = await service.records(".search-results");
    expect(rootResult.response.mcp_response.result.isError).toBe(false);
    expect(JSON.parse(answered(rootResult))).toEqual([
      { url: "https://example.test/result", title: "Fixture result" },
    ]);
    expect(await lastAnswer(session)).toContain("Tool result:");
    expect(await lastAnswer(session)).toContain("Fixture result");
    expect(await service.records(".search-refused")).toEqual([]);

    // The bare tool name is gone: Claude calling `websearch` directly is refused.
    await prompt(session, "SEARCH_DIRECT");
    expect(await service.records(".search-executions")).toHaveLength(1);
    expect(answered((await service.records(".search-results"))[1])).toContain(
      "unregistered OpenCode tool",
    );

    // (2) ...and for a subagent session.
    const child = await create("Search child", { parentID: session, agent: "searchchild" });
    await prompt(child, "SEARCH_CATALOG");
    expect((await catalogs())[1]).toContain("execute");
    await prompt(child, "SEARCH_CALL");
    expect(await service.records(".search-executions")).toEqual([
      { query: "fixture query" },
      { query: "fixture query" },
    ]);
    expect(answered((await service.records(".search-results"))[2])).toContain("Fixture result");
    expect(await lastAnswer(child)).toContain("Fixture result");

    // (3) An Agent that denies websearch is not offered it, and the script cannot run it.
    const denied = await create("Search denied", { parentID: session, agent: "nosearch" });
    await prompt(denied, "SEARCH_CATALOG");
    expect((await catalogs())[2]).toContain("execute");
    await prompt(denied, "SEARCH_CALL");
    expect(await service.records(".search-executions")).toHaveLength(2);
    const refused = answered((await service.records(".search-results"))[3]);
    expect(refused).toContain("Unknown tool 'websearch'");
    expect(refused).not.toContain("Fixture result");
    // The denied script's answer reaches Claude's next turn too, and it carries no search result.
    expect(await lastAnswer(denied)).toContain("Unknown tool 'websearch'");
    expect(await lastAnswer(denied)).not.toContain("Fixture result");

    // Native can leave an unpinned tool out of the inlined catalog. The script result above
    // proves availability in the complete runtime inventory, not just an advertised name.
    expect(await service.records(".search-refused")).toEqual([]);
  } finally {
    await service.cleanup();
  }
}, 120_000);

test.each([false, true])(
  "native direct Claude websearch with websearch enabled=%s",
  async (enabled) => {
    const service = await startIsolated({
      config: { websearch: enabled ? { provider: "fixture-search" } : false },
      env: { S1_FAKE_SEARCH: "1" },
    });
    try {
      await service.claudeReady();
      const session = await service.claudeSession({ title: "Disabled search" });
      const prompt = async (text: string) => {
        await service.call(`/api/session/${session}/prompt`, { text });
        await service.call(`/api/experimental/session/${session}/wait`, {});
      };
      await prompt("SEARCH_CATALOG");
      const tools = (await service.records(".search-catalog"))[0].response.mcp_response.result
        .tools as { name: string }[];
      expect(tools.map((tool) => tool.name).includes("websearch")).toBe(enabled);
      await prompt("SEARCH_DIRECT");
      expect(await service.records(".search-executions")).toEqual(
        enabled ? [{ query: "fixture query" }] : [],
      );
      const results = await service.records(".search-results");
      expect(results).toHaveLength(1);
      const answer = answered(results[0]);
      expect(answer).toContain(enabled ? "Fixture result" : "unregistered OpenCode tool");
      const history = await service.client.session.context({ sessionID: session });
      const turn = history.findLast((message) => message.type === "assistant");
      if (turn?.type !== "assistant") throw new Error("No assistant turn");
      expect(
        turn.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
      ).toContain(answer);
      expect(await service.records(".search-refused")).toEqual([]);
    } finally {
      await service.cleanup();
    }
  },
  120_000,
);
