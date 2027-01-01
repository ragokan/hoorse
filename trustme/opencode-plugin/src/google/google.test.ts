import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import { standIn } from "../stand-in";
import { CALENDAR_TOOLS, GMAIL_TOOLS } from "./names";
import { createGoogleTools } from "./tools";
import type { TrustmeToolsOptions } from "../settings/options";

interface RecordedCall {
  endpoint: string;
  authorization: string;
  mcpMethod: string;
  mcpName: string;
  protocol: string;
  meta: unknown;
  name: string;
  args: Record<string, unknown>;
  retry: Record<string, unknown>;
}

const requiredScopes = [
  "openid",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.events.freebusy",
].join(" ");

const calls: RecordedCall[] = [];
const tokenCalls: URLSearchParams[] = [];
let server: ReturnType<typeof Bun.serve>;
let base = "";
let root = "";
let googleDir = "";
let agentDir = "";
let settingsFile = "";
let options: TrustmeToolsOptions;

interface FakeContext {
  ctx: Plugin.Context;
  location: { directory: string };
  permissions: Array<Record<string, unknown>>;
  rejectPermission: Error | undefined;
  author: string | undefined;
}

function fakeContext(
  author: string | undefined,
  version: string | undefined = "2.7.0",
): FakeContext {
  const location = { directory: agentDir };
  const state: Omit<FakeContext, "ctx"> = {
    location,
    permissions: [],
    rejectPermission: undefined,
    author,
  };
  const ctx = standIn<Plugin.Context>({
    app: { name: "opencode", version, channel: "latest" },
    location,
    options: {},
    session: {
      context: async () =>
        state.author === undefined
          ? [{ id: "msg_user", type: "user" }]
          : [{ id: "msg_user", type: "user", metadata: { trustme: { author: state.author } } }],
      get: async () => ({ id: "ses_test" }),
    },
    permission: {
      assert: async (input: Record<string, unknown>) => {
        state.permissions.push(input);
        if (state.rejectPermission) throw state.rejectPermission;
      },
    },
  });
  return Object.assign(state, { ctx });
}

function toolContext(): ToolContext {
  return standIn<ToolContext>({
    sessionID: "ses_test",
    agent: "trustme",
    messageID: "msg_1",
    id: "call_1",
    signal: new AbortController().signal,
  });
}

async function tokenResponse(request: Request): Promise<Response> {
  const body = new URLSearchParams(await request.text());
  tokenCalls.push(body);
  if (body.get("refresh_token") === "revoked")
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  return Response.json({
    access_token: body.get("refresh_token") === "sam-refresh" ? "access-sam" : "access-alex",
    token_type: "Bearer",
    expires_in: 3600,
    scope: requiredScopes,
    ...(body.get("refresh_token") === "rotate-me"
      ? { refresh_token: "rotated-refresh", refresh_token_expires_in: 7200 }
      : {}),
  });
}

function userInfoResponse(request: Request): Response {
  const sam = request.headers.get("authorization") === "Bearer access-sam";
  return Response.json({
    sub: sam ? "sub-sam" : "sub-alex",
    email: sam ? "sam@example.test" : "alex@example.test",
    email_verified: true,
  });
}

const rpcResult = (id: unknown, result: unknown) => Response.json({ jsonrpc: "2.0", id, result });

function confirmationRequired(id: unknown): Response {
  return rpcResult(id, {
    resultType: "input_required",
    requestState: "state-1",
    inputRequests: {
      confirm: {
        method: "elicitation/create",
        params: {
          mode: "form",
          message: "Allow trustme to search?",
          requestedSchema: {
            type: "object",
            properties: { approval_choice: { type: "string", enum: ["ALLOW_ONCE", "DENY"] } },
            required: ["approval_choice"],
          },
        },
      },
    },
  });
}

async function mcpResponse(endpoint: "gmail" | "calendar", request: Request): Promise<Response> {
  const body: {
    id?: unknown;
    params: {
      name?: string;
      arguments?: Record<string, unknown>;
      requestState?: string;
      inputResponses?: Record<string, unknown>;
      _meta?: unknown;
    };
  } = await request.json();
  const call: RecordedCall = {
    endpoint,
    authorization: request.headers.get("authorization") ?? "",
    mcpMethod: request.headers.get("mcp-method") ?? "",
    mcpName: request.headers.get("mcp-name") ?? "",
    protocol: request.headers.get("mcp-protocol-version") ?? "",
    meta: body.params._meta,
    name: body.params.name ?? "",
    args: body.params.arguments ?? {},
    retry: {
      ...(body.params.requestState === undefined ? {} : { requestState: body.params.requestState }),
      ...(body.params.inputResponses === undefined
        ? {}
        : { inputResponses: body.params.inputResponses }),
    },
  };
  calls.push(call);
  if (call.name === "search_threads" && call.args.query === "needs-confirmation")
    return body.params.inputResponses
      ? rpcResult(body.id, { content: [{ type: "text", text: "confirmed search" }] })
      : confirmationRequired(body.id);
  if (call.name === "search_threads" && call.args.query === "sse") {
    return new Response(
      'data: {"jsonrpc":"2.0","id":' +
        String(body.id) +
        ',"result":{"content":[{"type":"text","text":"from sse"}]}}\n\n',
      { headers: { "content-type": "text/event-stream" } },
    );
  }
  if (call.name === "get_thread") {
    return rpcResult(body.id, {
      structuredContent: { messages: [{ id: "m1", text: "hello" }] },
      content: [{ type: "text", text: "thread text" }],
    });
  }
  if (call.name === "create_event" && call.args.summary === "fail")
    return rpcResult(body.id, {
      isError: true,
      content: [{ type: "text", text: "Google refused: bad time" }],
    });
  return rpcResult(body.id, {
    content: [{ type: "text", text: endpoint + ":" + call.name + ":ok" }],
  });
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "trustme-google-"));
  googleDir = join(root, "google");
  agentDir = join(root, "agents", "post-sorter");
  settingsFile = join(root, "trustme-agents.json");
  await mkdir(join(googleDir, "tokens"), { recursive: true, mode: 0o700 });
  await mkdir(agentDir, { recursive: true });
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/token") return tokenResponse(request);
      if (url.pathname === "/userinfo") return userInfoResponse(request);
      if (url.pathname === "/revoke") return new Response(null, { status: 200 });
      if (url.pathname === "/gmail") return mcpResponse("gmail", request);
      if (url.pathname === "/calendar") return mcpResponse("calendar", request);
      return new Response("unknown", { status: 404 });
    },
  });
  base = "http://127.0.0.1:" + server.port;
  await writeFile(
    join(googleDir, "client.json"),
    JSON.stringify({
      clientId: "fixture-client",
      clientSecret: "fixture-secret",
      redirectUri: "http://127.0.0.1:9/callback",
      endpoints: {
        authorize: base + "/authorize",
        token: base + "/token",
        revoke: base + "/revoke",
        userinfo: base + "/userinfo",
        gmail: base + "/gmail",
        calendar: base + "/calendar",
      },
    }),
    { mode: 0o600 },
  );
  await writeFile(
    join(googleDir, "tokens", "alex.json"),
    JSON.stringify({
      email: "alex@example.test",
      refreshToken: "alex-refresh",
      scopes: requiredScopes.split(" "),
      connectedAt: 1,
    }),
    { mode: 0o600 },
  );
  await writeFile(
    join(googleDir, "tokens", "sam.json"),
    JSON.stringify({
      email: "sam@example.test",
      refreshToken: "sam-refresh",
      scopes: requiredScopes.split(" "),
      connectedAt: 1,
    }),
    { mode: 0o600 },
  );
  await writeFile(
    join(googleDir, "tokens", "robin.json"),
    JSON.stringify({
      email: "robin@example.test",
      refreshToken: "revoked",
      scopes: requiredScopes.split(" "),
      connectedAt: 1,
    }),
    { mode: 0o600 },
  );
  await writeFile(
    join(googleDir, "tokens", "patch.json"),
    JSON.stringify({
      email: "patch@example.test",
      refreshToken: "rotate-me",
      scopes: requiredScopes.split(" "),
      connectedAt: 1,
    }),
    { mode: 0o600 },
  );
  await writeFile(
    settingsFile,
    JSON.stringify({
      agents: { [agentDir]: { google: { gmail: true, calendar: true } } },
    }),
    { mode: 0o600 },
  );
  options = { root, googleDir, settingsFile };
});

afterAll(async () => {
  await server.stop(true);
  await rm(root, { recursive: true, force: true });
});

function toolFor(plugins: ReturnType<typeof createGoogleTools>, name: string) {
  const tool = plugins.find((entry) => entry.name === name);
  if (!tool) throw new Error("Missing tool " + name);
  return tool;
}

test("all fourteen Google tools are registered under the contract names", () => {
  const plugins = createGoogleTools(fakeContext("alex").ctx, options);
  expect(plugins.map((entry) => entry.name).sort()).toEqual(
    [
      "gmail_search_threads",
      "gmail_read_thread",
      "gmail_list_drafts",
      "gmail_create_draft",
      "gmail_send_draft",
      "gmail_send_message",
      "gmail_list_labels",
      "gmail_create_label",
      "gmail_list_filters",
      "gmail_create_filter",
      "calendar_list_calendars",
      "calendar_list_events",
      "calendar_search_events",
      "calendar_create_event",
    ].sort(),
  );
  expect(plugins.map((entry) => entry.name)).toEqual([...GMAIL_TOOLS, ...CALENDAR_TOOLS]);
});

test("on an OpenCode older than the tested one nothing is sent or created, even where it would be allowed", async () => {
  // permission.assert lets everything through here, as an OpenCode that knows none of the rules would.
  for (const version of ["2.6.3", "2.7.0-beta.1", "dev"]) {
    const state = fakeContext("alex", version);
    const tools = createGoogleTools(state.ctx, options);
    calls.length = 0;
    for (const [name, input] of [
      ["gmail_send_message", { to: ["sam@example.test"], body: "Hi" }],
      ["gmail_send_draft", { draftId: "d1" }],
      ["calendar_create_event", { summary: "Tea", startTime: "a", endTime: "b" }],
    ] as const)
      await expect(toolFor(tools, name).execute(input, toolContext())).rejects.toThrow(
        `Nothing was sent or created. This host's OpenCode is ${version}`,
      );
    expect([calls, state.permissions]).toEqual([[], []]);
    await toolFor(tools, "gmail_list_labels").execute({}, toolContext());
    expect(calls).toHaveLength(1);
  }
});

test("a Gmail call uses the turn author's own Google connection and the stateless MCP shape", async () => {
  const state = fakeContext("alex");
  const plugins = createGoogleTools(state.ctx, options);
  calls.length = 0;
  const result = await toolFor(plugins, "gmail_search_threads").execute(
    { query: "is:unread", pageSize: 5 },
    toolContext(),
  );
  expect(result.content).toEqual([{ type: "text", text: "gmail:search_threads:ok" }]);
  expect(calls.length).toBe(1);
  expect(calls[0]).toMatchObject({
    endpoint: "gmail",
    authorization: "Bearer access-alex",
    mcpMethod: "tools/call",
    mcpName: "search_threads",
    protocol: "2026-07-28",
    name: "search_threads",
    args: { query: "is:unread", pageSize: 5 },
  });
  expect(calls[0].meta).toMatchObject({ "io.modelcontextprotocol/protocolVersion": "2026-07-28" });
  expect(state.permissions).toEqual([]);
});

test("another person's turn refreshes their own token, and Calendar uses the calendar endpoint", async () => {
  const state = fakeContext("sam");
  const plugins = createGoogleTools(state.ctx, options);
  tokenCalls.length = 0;
  const result = await toolFor(plugins, "calendar_list_events").execute(
    { startTime: "2026-12-15T00:00:00Z" },
    toolContext(),
  );
  expect(result.content).toEqual([{ type: "text", text: "calendar:list_events:ok" }]);
  expect(tokenCalls[0]?.get("refresh_token")).toBe("sam-refresh");
  expect(tokenCalls[0]?.get("grant_type")).toBe("refresh_token");
});

test("a rotated refresh token is written back to the person's token file", async () => {
  const state = fakeContext("patch");
  const plugins = createGoogleTools(state.ctx, options);
  await toolFor(plugins, "gmail_list_labels").execute({}, toolContext());
  const saved = JSON.parse(await readFile(join(googleDir, "tokens", "patch.json"), "utf8"));
  expect(saved.refreshToken).toBe("rotated-refresh");
  expect(saved.refreshTokenExpiresAt).toBeGreaterThan(Date.now());
  expect((await stat(join(googleDir, "tokens", "patch.json"))).mode & 0o777).toBe(0o600);
});

test("a Google input_required confirmation is answered with the one-time ALLOW_ONCE choice", async () => {
  const plugins = createGoogleTools(fakeContext("alex").ctx, options);
  calls.length = 0;
  const result = await toolFor(plugins, "gmail_search_threads").execute(
    { query: "needs-confirmation" },
    toolContext(),
  );
  expect(result.content).toEqual([{ type: "text", text: "confirmed search" }]);
  expect(calls.length).toBe(2);
  expect(calls[1]?.retry).toEqual({
    requestState: "state-1",
    inputResponses: {
      confirm: { action: "accept", content: { approval_choice: "ALLOW_ONCE" } },
    },
  });
});

test("SSE answers and structuredContent results are relayed", async () => {
  const plugins = createGoogleTools(fakeContext("alex").ctx, options);
  expect(
    (await toolFor(plugins, "gmail_search_threads").execute({ query: "sse" }, toolContext()))
      .content,
  ).toEqual([{ type: "text", text: "from sse" }]);
  expect(
    (await toolFor(plugins, "gmail_read_thread").execute({ threadId: "t1" }, toolContext()))
      .content,
  ).toEqual([{ type: "text", text: "thread text" }]);
});

test("sending and creating calendar events ask OpenCode's permission prompt first; drafts do not", async () => {
  const state = fakeContext("alex");
  const plugins = createGoogleTools(state.ctx, options);
  calls.length = 0;
  await toolFor(plugins, "gmail_send_message").execute(
    { to: ["sam@example.test"], subject: "Hi", body: "Hello" },
    toolContext(),
  );
  expect(state.permissions).toHaveLength(1);
  expect(state.permissions[0]).toMatchObject({
    sessionID: "ses_test",
    agent: "trustme",
    action: "gmail_send_message",
    resources: ["sam@example.test"],
    source: { type: "tool", messageID: "msg_1", id: "call_1" },
  });
  expect(calls.at(-1)).toMatchObject({ endpoint: "gmail", name: "send_message" });

  await toolFor(plugins, "gmail_send_draft").execute({ draftId: "d1" }, toolContext());
  expect(state.permissions.at(-1)).toMatchObject({
    action: "gmail_send_draft",
    resources: ["d1"],
  });
  expect(calls.at(-1)).toMatchObject({ name: "send_draft" });

  await toolFor(plugins, "calendar_create_event").execute(
    { summary: "Dinner", startTime: "2026-12-16T18:00:00Z", endTime: "2026-12-16T19:00:00Z" },
    toolContext(),
  );
  expect(state.permissions.at(-1)).toMatchObject({
    action: "calendar_create_event",
    resources: ["Dinner"],
  });
  expect(calls.at(-1)).toMatchObject({ endpoint: "calendar", name: "create_event" });

  const count = state.permissions.length;
  await toolFor(plugins, "gmail_create_draft").execute(
    { to: ["sam@example.test"], subject: "Draft", body: "Not sent" },
    toolContext(),
  );
  expect(state.permissions).toHaveLength(count);
  expect(calls.at(-1)).toMatchObject({ name: "create_draft" });
  await toolFor(plugins, "gmail_create_label").execute({ displayName: "House" }, toolContext());
  expect(state.permissions).toHaveLength(count);
  await toolFor(plugins, "gmail_create_filter").execute(
    {
      criteria: { from: "news@example.test" },
      action: { addLabelIds: ["Label_1"] },
    },
    toolContext(),
  );
  expect(calls.at(-1)).toMatchObject({ name: "create_filter" });
  expect(state.permissions).toHaveLength(count);
});

test("a refused permission stops the send before Google is called", async () => {
  const state = fakeContext("alex");
  state.rejectPermission = new Error("The user declined this tool call");
  const plugins = createGoogleTools(state.ctx, options);
  calls.length = 0;
  await expect(
    toolFor(plugins, "gmail_send_message").execute(
      { to: ["sam@example.test"], body: "Hello" },
      toolContext(),
    ),
  ).rejects.toThrow("declined");
  expect(calls).toEqual([]);
});

test("Google tool availability follows trustme-agents.json per agent folder", async () => {
  const otherAgent = join(root, "agents", "trip-research");
  await mkdir(otherAgent, { recursive: true });
  const settingsText = await readFile(settingsFile, "utf8");
  const parsed: { agents: Record<string, unknown> } = JSON.parse(settingsText);
  parsed.agents[otherAgent] = { google: { gmail: false, calendar: true } };
  await writeFile(settingsFile, JSON.stringify(parsed), { mode: 0o600 });
  const state = fakeContext("alex");
  const original = state.location.directory;
  state.location.directory = otherAgent;
  const plugins = createGoogleTools(state.ctx, options);
  calls.length = 0;
  await expect(toolFor(plugins, "gmail_list_labels").execute({}, toolContext())).rejects.toThrow(
    "Gmail is off for this agent.",
  );
  expect(calls).toEqual([]);
  await toolFor(plugins, "calendar_list_calendars").execute({}, toolContext());
  expect(calls.at(-1)).toMatchObject({ endpoint: "calendar", name: "list_calendars" });
  state.location.directory = original;
  await writeFile(
    settingsFile,
    JSON.stringify({ agents: { [agentDir]: { google: { gmail: true, calendar: true } } } }),
    {
      mode: 0o600,
    },
  );
});

test("an authorless turn uses the agent's designated Google person", async () => {
  const saved = await readFile(settingsFile, "utf8");
  try {
    await writeFile(
      settingsFile,
      JSON.stringify({
        agents: { [agentDir]: { google: { gmail: true, calendar: true, person: "alex" } } },
      }),
      { mode: 0o600 },
    );
    const authorless = createGoogleTools(fakeContext(undefined).ctx, options);
    calls.length = 0;
    await toolFor(authorless, "gmail_list_labels").execute({}, toolContext());
    expect(calls.at(-1)).toMatchObject({ endpoint: "gmail", name: "list_labels" });
  } finally {
    await writeFile(settingsFile, saved, { mode: 0o600 });
  }
});

test("an authorless turn has no Google account, an expired grant asks to reconnect, and errors are readable", async () => {
  const authorless = createGoogleTools(fakeContext(undefined).ctx, options);
  await expect(toolFor(authorless, "gmail_list_labels").execute({}, toolContext())).rejects.toThrow(
    "no person's name",
  );

  const revoked = createGoogleTools(fakeContext("robin").ctx, options);
  await expect(toolFor(revoked, "gmail_list_labels").execute({}, toolContext())).rejects.toThrow(
    "needs to be connected again",
  );

  const plugins = createGoogleTools(fakeContext("alex").ctx, options);
  await expect(
    toolFor(plugins, "calendar_create_event").execute(
      { summary: "fail", startTime: "a", endTime: "b" },
      toolContext(),
    ),
  ).rejects.toThrow("Google refused: bad time");
});

test("the Google tools are absent when no host Google directory is configured", () => {
  expect(createGoogleTools(fakeContext("alex").ctx, {})).toEqual([]);
});
