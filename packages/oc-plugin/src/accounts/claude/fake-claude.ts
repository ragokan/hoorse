/**
 * A fake Claude Agent SDK session, as OpenCode's claude-agent provider drives `claude` through the
 * launcher: stream-json frames, session IDs and resume, transcripts under CLAUDE_CONFIG_DIR, a
 * `--settings` modelPicker, MCP calls and hook callbacks. Tests in this directory run it through
 * the OpenCode harness (isolated.ts) or a stand-in cc-proxy (fixtures/cc-proxy.ts).
 *
 * Not the native CLI the pool's home layer talks to: `cc-proxy/testing` fakes `auth
 * login` and the credential-renewal initialize hand-shake and enforces CC_PROXY_HOME containment.
 * The protocols differ, so the two are separate files.
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";

const argv = process.argv.slice(2);
const log = process.env.S1_LOG!;
process.stdin.on("end", () => appendFileSync(log + ".stdin-closed", "closed\n"));
appendFileSync(
  log,
  JSON.stringify({
    pid: process.pid,
    argv,
    home: process.env.CLAUDE_CONFIG_DIR,
    cwd: process.cwd(),
    maxOutput: process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS,
  }) + "\n",
);
const sessionID = argument("--resume") ?? argument("--session-id") ?? crypto.randomUUID();
// Claude Code replaces its built-in list with a `--settings` modelPicker, as cc-proxy injects it.
const picker = (() => {
  const value = argument("--settings");
  if (!value) return undefined;
  const settings = JSON.parse(value) as {
    modelPicker?: {
      replaceBuiltInOptions?: boolean;
      options?: { model: string; label: string; behavesAs?: string }[];
    };
  };
  return settings.modelPicker?.replaceBuiltInOptions ? settings.modelPicker.options : undefined;
})();
const models = picker
  ? picker.map((option) => ({
      value: option.model,
      displayName: option.label,
      description: "picker",
      supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
    }))
  : [
      {
        value: "sonnet",
        displayName: "Sonnet",
        description: "fake",
        supportedEffortLevels: ["low", "high"],
      },
      { value: "haiku", displayName: "Haiku", description: "fake" },
    ];
// Picker models stand for the 1M models; built-in aliases keep the conservative window.
const contextWindow = (model: string) =>
  picker?.some((option) => option.model === model) ? 1_000_000 : 200_000;
let currentModel = argument("--model") ?? "default";
function send(value: unknown) {
  process.stdout.write(JSON.stringify(value) + "\n");
}
function argument(flag: string) {
  const i = argv.indexOf(flag);
  return i < 0
    ? argv.find((value) => value.startsWith(flag + "="))?.slice(flag.length + 1)
    : argv[i + 1];
}
let parentUuid: string | null = null;
let hookID = "";
let toolPending = false;
function answer(text = "OK") {
  const assistant = {
    type: "assistant",
    session_id: sessionID,
    uuid: crypto.randomUUID(),
    parent_tool_use_id: null,
    message: {
      id: crypto.randomUUID(),
      role: "assistant",
      type: "message",
      model: "sonnet",
      content: [{ type: "text", text }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  };
  save(assistant);
  send(assistant);
  send({
    type: "result",
    subtype: "success",
    session_id: sessionID,
    uuid: crypto.randomUUID(),
    is_error: false,
    result: text,
    duration_ms: 1,
    duration_api_ms: 1,
    num_turns: 1,
    total_cost_usd: 0,
    usage: { input_tokens: 1, output_tokens: 1 },
    modelUsage: {},
    permission_denials: [],
  });
}
function save(message: Record<string, unknown>) {
  if (argv.includes("--no-session-persistence")) return;
  const directory = join(
    process.env.CLAUDE_CONFIG_DIR!,
    "projects",
    process.cwd().replace(/[^a-zA-Z0-9]/g, "-"),
  );
  mkdirSync(directory, { recursive: true });
  const uuid = typeof message.uuid === "string" ? message.uuid : crypto.randomUUID();
  const entry = {
    ...message,
    uuid,
    parentUuid,
    sessionId: sessionID,
    timestamp: new Date().toISOString(),
    cwd: process.cwd(),
    version: "2.1.312",
    userType: "external",
    isSidechain: false,
  };
  appendFileSync(join(directory, sessionID + ".jsonl"), JSON.stringify(entry) + "\n");
  parentUuid = uuid;
}
/**
 * SEARCH_CALL uses full Code Mode through the native MCP execute bridge; SEARCH_DIRECT uses the
 * native direct tool available in partial Code Mode.
 */
const SEARCH_SCRIPT = 'return await tools.websearch({ query: "fixture query" });';
/**
 * The tool patterns the launch allows. The CLI takes `--allowedTools` and its `--allowed-tools`
 * alias, as `--flag=value` or `--flag value ...` (every value up to the next flag), any number of
 * times, with commas or spaces between patterns; spaces inside parentheses belong to the pattern.
 */
function allowedPatterns() {
  const patterns: string[] = [];
  const split = (value: string) => {
    let depth = 0;
    let current = "";
    for (const character of value) {
      if (character === "(") depth++;
      if (character === ")") depth = Math.max(0, depth - 1);
      if (depth === 0 && /[\s,]/.test(character)) {
        if (current) patterns.push(current);
        current = "";
      } else current += character;
    }
    if (current) patterns.push(current);
  };
  argv.forEach((entry, index) => {
    const flag = ["--allowedTools", "--allowed-tools"].find((name) => entry.startsWith(name));
    if (flag === undefined) return;
    if (entry === flag) {
      for (const value of argv.slice(index + 1)) {
        if (value.startsWith("-")) break;
        split(value);
      }
    } else if (entry.startsWith(flag + "=")) split(entry.slice(flag.length + 1));
  });
  return patterns;
}
/** Whether the launch allows the tool, exactly or by a trailing-`*` prefix such as `mcp__opencode__*`. */
function allowedByArgv(tool: string) {
  return allowedPatterns().some((pattern) =>
    pattern.endsWith("*") ? tool.startsWith(pattern.slice(0, -1)) : tool === pattern,
  );
}
/**
 * Whether a PreToolUse hook's output stops the tool. Claude Code stops it for a `deny` decision, a
 * `block` decision or `continue: false`; under `--permission-mode=dontAsk` an `ask` is a refusal too.
 */
function hookStops(output: unknown) {
  if (typeof output !== "object" || output === null) return false;
  const { hookSpecificOutput, decision, continue: proceed } = output as Record<string, unknown>;
  const permission =
    typeof hookSpecificOutput === "object" && hookSpecificOutput !== null
      ? (hookSpecificOutput as Record<string, unknown>).permissionDecision
      : undefined;
  return permission === "deny" || permission === "ask" || decision === "block" || proceed === false;
}
function refusalReason(hookOutput: unknown, tool: string) {
  if (hookStops(hookOutput)) return "hook";
  return allowedByArgv(tool) ? undefined : "allowedTools";
}
let errorAfterTool = "";
function sendResultError(result: string) {
  send({
    type: "result",
    subtype: "success",
    is_error: true,
    result,
    session_id: sessionID,
    uuid: crypto.randomUUID(),
    duration_ms: 1,
    duration_api_ms: 1,
    num_turns: 1,
    total_cost_usd: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
    modelUsage: {},
    permission_denials: [],
  });
}
let searchCall = {
  tool: "mcp__opencode__execute",
  input: { code: SEARCH_SCRIPT } as Record<string, unknown>,
  params: { name: "execute", arguments: { code: SEARCH_SCRIPT } } as Record<string, unknown>,
};
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.type === "control_response" && message.response.request_id === "search-catalog") {
    appendFileSync(log + ".search-catalog", JSON.stringify(message.response) + "\n");
    answer();
  }
  if (message.type === "control_response" && message.response.request_id === "before-search") {
    // A hook that stops the tool, or a tool `--allowedTools` does not cover, never reaches the MCP
    // server: Claude answers its turn without making the call.
    const reason = refusalReason(message.response.response, searchCall.tool);
    if (reason !== undefined) {
      appendFileSync(
        log + ".search-refused",
        JSON.stringify({ tool: searchCall.tool, reason }) + "\n",
      );
      answer(`${searchCall.tool} was refused: ${reason}`);
      continue;
    }
    send({
      type: "control_request",
      request_id: "search-result",
      request: {
        subtype: "mcp_message",
        server_name: "opencode",
        message: {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: searchCall.params,
        },
      },
    });
  }
  if (message.type === "control_response" && message.response.request_id === "search-result") {
    appendFileSync(log + ".search-results", JSON.stringify(message.response) + "\n");
    // Claude hands the tool's result back to the model, which answers from it. The fake has no model,
    // so its answering turn repeats the result: what a test sees was returned to Claude's next turn.
    const reply = message.response.response.mcp_response;
    const resultText =
      reply.error?.message ??
      (reply.result?.content ?? []).map((part: { text?: string }) => part.text ?? "").join("\n");
    save({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "search-once", content: resultText }],
      },
    });
    answer(`Tool result: ${resultText}`);
  }
  if (message.type === "control_response" && message.response.request_id === "before-read") {
    send({
      type: "control_request",
      request_id: "read-result",
      request: {
        subtype: "mcp_message",
        server_name: "opencode",
        message: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "read", arguments: { path: "parked.txt" } },
        },
      },
    });
  }
  // What Claude would be offered: the in-process `opencode` MCP server's own tools/list answer.
  if (message.type === "control_response" && message.response.request_id === "list-tools") {
    appendFileSync(log + ".mcp-tools", JSON.stringify(message.response) + "\n");
    answer();
  }
  if (message.type === "control_response" && message.response.request_id === "read-result") {
    save({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "read-once", content: "READ" }],
      },
    });
    toolPending = false;
    if (errorAfterTool) {
      sendResultError(errorAfterTool);
      errorAfterTool = "";
    } else answer();
  }
  if (message.type === "control_request") {
    const initialize = message.request.subtype === "initialize";
    if (message.request.subtype === "set_model") currentModel = message.request.model ?? "default";
    appendFileSync(
      log + ".controls",
      JSON.stringify({ pid: process.pid, subtype: message.request.subtype, model: currentModel }) +
        "\n",
    );
    if (initialize) hookID = message.request.hooks?.PreToolUse?.[0]?.hookCallbackIds?.[0] ?? "";
    if (initialize)
      appendFileSync(
        log + ".init",
        JSON.stringify({ uuid: sessionID, request: message.request }) + "\n",
      );
    const response = initialize
      ? {
          commands: [],
          agents: [],
          models,
          account: { tokenSource: "fake", apiProvider: "firstParty" },
          claude_code_version: "2.1.312",
        }
      : {
          rawMaxTokens: contextWindow(currentModel),
          maxTokens: contextWindow(currentModel),
          usage: 0,
        };
    send({
      type: "control_response",
      response: { subtype: "success", request_id: message.request_id, response },
    });
    if (message.request.subtype === "interrupt" && toolPending) {
      toolPending = false;
      send({
        type: "result",
        subtype: "error_during_execution",
        session_id: sessionID,
        uuid: crypto.randomUUID(),
        is_error: true,
        errors: ["interrupted"],
        duration_ms: 1,
        duration_api_ms: 1,
        num_turns: 1,
        total_cost_usd: 0,
        usage: { input_tokens: 1, output_tokens: 1 },
        modelUsage: {},
        permission_denials: [],
      });
    }
  }
  if (message.type === "user") {
    appendFileSync(
      log + ".prompts",
      JSON.stringify({ home: process.env.CLAUDE_CONFIG_DIR, message }) + "\n",
    );
    save(message);
    send({
      type: "system",
      subtype: "init",
      session_id: sessionID,
      uuid: crypto.randomUUID(),
      tools: [],
      mcp_servers: [{ name: "opencode", status: "connected" }],
      model: "sonnet",
      permissionMode: "dontAsk",
      apiKeySource: "none",
      slash_commands: [],
      agents: [],
      skills: [],
      plugins: [],
      claude_code_version: "2.1.312",
    });
    if (toolPending) continue;
    // S1_OUTPUT_TOKENS names the length of the next reply. Claude Code refuses a reply over its output
    // cap: 32 000 tokens by default, CLAUDE_CODE_MAX_OUTPUT_TOKENS when set, capped at the model's own
    // maximum (64 000 here).
    const wanted = process.env.S1_OUTPUT_TOKENS
      ? Number(readFileSync(process.env.S1_OUTPUT_TOKENS, "utf8") || 0)
      : 0;
    const cap = Math.min(Number(process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS) || 32_000, 64_000);
    if (wanted > cap) {
      sendResultError(
        `API Error: Claude's response exceeded the ${cap} output token maximum. To configure this behavior, set the CLAUDE_CODE_MAX_OUTPUT_TOKENS environment variable.`,
      );
      continue;
    }
    if (wanted > 0) {
      // The long reply is a compaction summary: it fills in the template's headings.
      const content: unknown = message.message.content;
      const text = Array.isArray(content)
        ? content.map((block: { text?: string }) => block.text ?? "").join("\n")
        : String(content);
      answer(
        text
          .split("\n")
          .filter((row) => row.startsWith("## "))
          .join("\n\n"),
      );
      continue;
    }
    const resultError = process.env.S1_RESULT_ERROR
      ? readFileSync(process.env.S1_RESULT_ERROR, "utf8")
      : "";
    // TOOL_THEN_ERROR runs the parked read tool first and fails the turn after it, like a login
    // that expires mid-turn.
    if (resultError && JSON.stringify(message.message.content).includes("TOOL_THEN_ERROR"))
      errorAfterTool = resultError;
    else if (resultError) {
      sendResultError(resultError);
      continue;
    }
    const searchText = JSON.stringify(message.message.content);
    if (searchText.includes("SEARCH_CALL") || searchText.includes("SEARCH_DIRECT")) {
      searchCall = searchText.includes("SEARCH_DIRECT")
        ? {
            tool: "mcp__opencode__websearch",
            input: { query: "fixture query" },
            params: { name: "websearch", arguments: { query: "fixture query" } },
          }
        : {
            tool: "mcp__opencode__execute",
            input: { code: SEARCH_SCRIPT },
            params: { name: "execute", arguments: { code: SEARCH_SCRIPT } },
          };
      send({
        type: "assistant",
        session_id: sessionID,
        uuid: crypto.randomUUID(),
        parent_tool_use_id: null,
        message: {
          id: crypto.randomUUID(),
          role: "assistant",
          type: "message",
          model: "sonnet",
          content: [
            {
              type: "tool_use",
              id: "search-once",
              name: searchCall.tool,
              input: searchCall.input,
            },
          ],
          stop_reason: "tool_use",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      });
      send({
        type: "stream_event",
        session_id: sessionID,
        uuid: crypto.randomUUID(),
        parent_tool_use_id: null,
        event: { type: "message_stop" },
      });
      send({
        type: "control_request",
        request_id: "before-search",
        request: {
          subtype: "hook_callback",
          callback_id: hookID,
          input: {
            hook_event_name: "PreToolUse",
            session_id: sessionID,
            cwd: process.cwd(),
            tool_name: searchCall.tool,
            tool_input: searchCall.input,
            tool_use_id: "search-once",
          },
          tool_use_id: "search-once",
        },
      });
      continue;
    }
    if (JSON.stringify(message.message.content).includes("SEARCH_CATALOG")) {
      send({
        type: "control_request",
        request_id: "search-catalog",
        request: {
          subtype: "mcp_message",
          server_name: "opencode",
          message: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        },
      });
      continue;
    }
    if (JSON.stringify(message.message.content).includes("LIST_TOOLS")) {
      send({
        type: "control_request",
        request_id: "list-tools",
        request: {
          subtype: "mcp_message",
          server_name: "opencode",
          message: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        },
      });
      continue;
    }
    if (JSON.stringify(message.message.content).includes("PARKED")) {
      toolPending = true;
      const assistant = {
        type: "assistant",
        session_id: sessionID,
        uuid: crypto.randomUUID(),
        parent_tool_use_id: null,
        message: {
          id: crypto.randomUUID(),
          role: "assistant",
          type: "message",
          model: "sonnet",
          content: [
            {
              type: "tool_use",
              id: "read-once",
              name: "mcp__opencode__read",
              input: { path: "parked.txt" },
            },
          ],
          stop_reason: "tool_use",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      };
      save(assistant);
      send(assistant);
      send({
        type: "stream_event",
        session_id: sessionID,
        uuid: crypto.randomUUID(),
        parent_tool_use_id: null,
        event: { type: "message_stop" },
      });
      send({
        type: "control_request",
        request_id: "before-read",
        request: {
          subtype: "hook_callback",
          callback_id: hookID,
          input: {
            hook_event_name: "PreToolUse",
            session_id: sessionID,
            cwd: process.cwd(),
            tool_name: "mcp__opencode__read",
            tool_input: { path: "parked.txt" },
            tool_use_id: "read-once",
          },
          tool_use_id: "read-once",
        },
      });
      continue;
    }
    answer();
  }
}
