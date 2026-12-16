import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The fake Claude stands in for the real CLI in the websearch test, so it must refuse a tool call
 * for the reasons the real one would: a PreToolUse hook that denies, and a tool `--allowedTools`
 * does not cover. These tests play Claude's side of the stdio protocol against the fake directly.
 */

const fake = join(import.meta.dir, "fake-claude.ts");
const EXECUTE = "mcp__opencode__execute";
const WILDCARD = "mcp__opencode__*";

interface Frame {
  type: string;
  request_id?: string;
  request?: { subtype: string; message?: { params?: Record<string, unknown> } };
  message?: { content?: { type: string; text?: string }[] };
}

interface Outcome {
  /** The MCP `tools/call` params the fake sent, if it sent one. */
  mcpCalls: Record<string, unknown>[];
  /** What the fake recorded when it did not make the call. */
  refused: { tool: string; reason: string }[];
  /** The text of the assistant turn that ends the prompt. */
  answer: string;
}

/** Runs one SEARCH_CALL turn; `hook` is the PreToolUse hook output Claude's callback returns. */
async function run(argv: string[], hook: Record<string, unknown> = {}): Promise<Outcome> {
  const directory = await mkdtemp(join(tmpdir(), "fake-claude-"));
  const log = join(directory, "claude.jsonl");
  const child = Bun.spawn([process.execPath, fake, "--no-session-persistence", ...argv], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    env: { ...process.env, S1_LOG: log },
  });
  const write = (frame: unknown) => {
    child.stdin.write(JSON.stringify(frame) + "\n");
    child.stdin.flush();
  };
  const respond = (requestID: string, response: unknown) =>
    write({
      type: "control_response",
      response: { subtype: "success", request_id: requestID, response },
    });
  const mcpCalls: Record<string, unknown>[] = [];
  let answer = "";
  try {
    write({
      type: "control_request",
      request_id: "initialize",
      request: { subtype: "initialize", hooks: { PreToolUse: [{ hookCallbackIds: ["hook_1"] }] } },
    });
    write({ type: "user", message: { role: "user", content: "SEARCH_CALL" } });
    // Plays Claude's side of each frame; true once the turn's result has arrived.
    const handle = (frame: Frame) => {
      if (frame.type === "control_request" && frame.request?.subtype === "hook_callback")
        respond(frame.request_id!, hook);
      if (frame.type === "control_request" && frame.request?.subtype === "mcp_message") {
        mcpCalls.push(frame.request.message?.params ?? {});
        respond(frame.request_id!, {
          mcp_response: {
            jsonrpc: "2.0",
            id: 3,
            result: { content: [{ type: "text", text: "Fixture result" }], isError: false },
          },
        });
      }
      if (frame.type === "assistant")
        answer = frame.message?.content?.find((part) => part.type === "text")?.text ?? answer;
      return frame.type === "result";
    };
    let buffered = "";
    const decoder = new TextDecoder();
    const deadline = Date.now() + 15_000;
    for await (const chunk of child.stdout) {
      buffered += decoder.decode(chunk);
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      const finished = lines.map((line) => handle(JSON.parse(line) as Frame)).includes(true);
      if (finished || Date.now() > deadline) break;
    }
    const refused = (
      await Bun.file(log + ".search-refused")
        .text()
        .catch(() => "")
    )
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    return { mcpCalls, refused, answer };
  } finally {
    child.stdin.end();
    child.kill();
    await child.exited;
    await rm(directory, { recursive: true, force: true });
  }
}

const proceeds = (outcome: Outcome) => {
  expect(outcome.mcpCalls).toHaveLength(1);
  expect(outcome.mcpCalls[0]).toMatchObject({ name: "execute" });
  expect(outcome.refused).toEqual([]);
  // The MCP result comes back to Claude's next turn, which is what the websearch test reads.
  expect(outcome.answer).toBe("Tool result: Fixture result");
};

test("a PreToolUse hook that allows or says nothing lets the MCP call through", async () => {
  proceeds(await run([`--allowedTools=${WILDCARD}`]));
  proceeds(
    await run([`--allowedTools=${WILDCARD}`], {
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" },
    }),
  );
});

test.each([
  [
    "permissionDecision deny",
    { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny" } },
  ],
  [
    "permissionDecision ask, which dontAsk mode refuses",
    { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" } },
  ],
  ["decision block", { decision: "block", reason: "blocked by hook" }],
  ["continue false", { continue: false, stopReason: "stopped by hook" }],
])(
  "a hook that returns %s stops the call before it reaches the MCP server",
  async (_name, hook) => {
    const outcome = await run([`--allowedTools=${WILDCARD}`], hook);
    expect(outcome.mcpCalls).toEqual([]);
    expect(outcome.refused).toEqual([{ tool: EXECUTE, reason: "hook" }]);
    expect(outcome.answer).toBe(`${EXECUTE} was refused: hook`);
  },
);

test.each([
  ["space-separated value", ["--allowedTools", WILDCARD]],
  ["kebab-case alias", [`--allowed-tools=${WILDCARD}`]],
  ["kebab-case alias, space-separated", ["--allowed-tools", WILDCARD, "--model=sonnet"]],
  ["several values after one flag", ["--allowedTools", "Read", WILDCARD, "--model=sonnet"]],
  ["comma-separated list", [`--allowedTools=Read,${WILDCARD}`]],
  ["space-separated list in one value", ["--allowedTools", `Read ${WILDCARD}`]],
  ["repeated flags", ["--allowedTools=Read", "--allowed-tools", WILDCARD]],
  ["the exact tool name", [`--allowedTools=Read,${EXECUTE}`]],
])("--allowedTools covers the tool in the %s", async (_name, argv) => {
  proceeds(await run(argv));
});

test.each([
  ["another server's wildcard", [`--allowedTools=mcp__other__*`]],
  ["a sibling tool name", [`--allowedTools=mcp__opencode__read`]],
  ["no allowed tools at all", []],
  ["a value that belongs to the next flag", ["--allowedTools", "Read", "--model=sonnet", WILDCARD]],
  ["repeated flags that all miss", ["--allowedTools=Read", "--allowed-tools=Edit"]],
])("--allowedTools leaves the tool out: %s", async (_name, argv) => {
  const outcome = await run(argv);
  expect(outcome.mcpCalls).toEqual([]);
  expect(outcome.refused).toEqual([{ tool: EXECUTE, reason: "allowedTools" }]);
  expect(outcome.answer).toBe(`${EXECUTE} was refused: allowedTools`);
});
