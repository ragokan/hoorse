// What an agent is offered and what still asks (docs/trustme.md#what-an-agent-may-use), with the config the instance
// really gets (trustme/instance/config.ts) in an isolated OpenCode: an agent's settings hold for every Agent that works
// in its folder, sending mail and creating events ask whoever calls them, and nothing the sandbox refuses is offered.
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isRecord } from "../../packages/protocol/src/guards";
import type { AgentReach } from "../../packages/protocol/src/trustme/views";
import { awaitActivePlugins, startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { defaultPermissions } from "../daemon/agent-tools";
import { openCodeConfig } from "../instance/config";
import { refusal } from "./src/sandbox/tools";
import { TURNED_OFF, UNLOADED } from "./src/settings/permissions";

const checkout = resolve(import.meta.dir, "../..");
const OFF: AgentReach = {
  browser: false,
  google: { gmail: false, calendar: false },
  messageAgents: [],
  web: false,
  images: false,
};
const AGENTS: Record<string, AgentReach> = {
  open: {
    ...OFF,
    google: { gmail: true, calendar: true, person: "alex" },
    web: true,
    images: true,
  },
  closed: OFF,
  // Its entry in the settings file is not valid.
  broken: { ...OFF, web: true, images: true },
};
/** With what the fake Google is asked once a person said yes. */
const SENDS = [
  {
    name: "gmail_send_message",
    args: { to: ["sam@example.test"], subject: "Hi", body: "Hi" },
    endpoint: "/gmail",
    tool: "send_message",
  },
  { name: "gmail_send_draft", args: { draftId: "d1" }, endpoint: "/gmail", tool: "send_draft" },
  {
    name: "calendar_create_event",
    endpoint: "/calendar",
    tool: "create_event",
    args: { summary: "Tea", startTime: "2030-01-01T10:00:00Z", endTime: "2030-01-01T11:00:00Z" },
  },
];
const GOOGLE_SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.events.freebusy",
];
/** The child answers from a script of its own: it and its parent ask the model in any order. */
const launch = {
  name: "subagent",
  args: { agent: "general", description: "Send", prompt: "Send it.", model: "hoorse-test/child" },
};

let root = "";
let service: Awaited<ReturnType<typeof startOpenCode>>;
let model: ReturnType<typeof startFakeModel>;
type Script = Parameters<typeof startFakeModel>[0]["turns"];
/** What the model answers next: turn() fills it. */
const script: Script = [];
const childScript: Script = [];

/** Every request the fake Google got for an action, in order. */
const google: { path: string; tool: unknown; args: unknown }[] = [];
const googleServer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/token")
      return Response.json({
        access_token: "access",
        token_type: "Bearer",
        expires_in: 3600,
        scope: GOOGLE_SCOPES.join(" "),
      });
    const { id, params } = await request.json();
    google.push({ path, tool: params?.name, args: params?.arguments });
    return Response.json({
      jsonrpc: "2.0",
      id,
      result: { content: [{ type: "text", text: "Done by Google" }] },
    });
  },
});

const put = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "trustme-reach-")));
  const configDir = join(root, "config", "opencode");
  put(
    join(root, "daemon", "people.json"),
    JSON.stringify({ people: [{ id: "alex", name: "Alex" }] }),
  );
  const base = googleServer.url.origin;
  put(
    join(root, "google", "client.json"),
    JSON.stringify({
      clientId: "fixture-client",
      clientSecret: "fixture-secret",
      redirectUri: "http://127.0.0.1:9/callback",
      endpoints: Object.fromEntries(
        ["authorize", "token", "revoke", "userinfo", "gmail", "calendar"].map((name) => [
          name,
          `${base}/${name}`,
        ]),
      ),
    }),
  );
  put(
    join(root, "google", "tokens", "alex.json"),
    JSON.stringify({
      email: "alex@example.test",
      refreshToken: "refresh",
      scopes: GOOGLE_SCOPES,
      connectedAt: 1,
    }),
  );
  const agents = Object.entries(AGENTS).map(([id, reach]) => {
    const folder = join(root, "agents", id);
    put(join(folder, "opencode.json"), JSON.stringify({ default_agent: id }));
    put(
      join(folder, ".opencode", "skills", "recipes", "SKILL.md"),
      "---\nname: recipes\ndescription: The household's recipes.\n---\nSoup.\n",
    );
    put(
      join(folder, ".opencode", "agents", "reader.md"),
      "---\ndescription: Reads.\nmode: all\n---\nYou read.\n",
    );
    const entry = {
      id,
      name: id,
      model: id === "broken" ? "no-model" : "hoorse-test/scripted",
      instructions: "You help with the fixtures.",
      permissions: defaultPermissions(reach),
      browser: reach.browser,
      google: reach.google,
      messageAgents: reach.messageAgents,
    };
    return [folder, entry] as const;
  });
  put(
    join(configDir, "trustme-agents.json"),
    JSON.stringify({ agents: Object.fromEntries(agents) }),
  );
  script.push({ text: "Done." });
  model = startFakeModel({ turns: script, scripts: { child: childScript }, repeatLast: true });
  const instance = openCodeConfig({
    root,
    checkout,
    ocPlugin: join(checkout, "packages", "oc-plugin"),
    opencode: "/unused",
    path: "/usr/bin",
    password: "unused",
    imageProvider: { baseURL: "http://127.0.0.1:9/v1", apiKey: "fixture" },
  });
  type Options = NonNullable<Parameters<typeof startOpenCode>[0]>;
  const plugins: Options["plugins"] = JSON.parse(JSON.stringify(instance.plugins));
  const config: Options["config"] = JSON.parse(
    JSON.stringify({
      ...instance,
      ...model.config,
      providers: { ...instance.providers, ...model.config.providers },
      enabled_providers: undefined,
    }),
  );
  put(join(configDir, "opencode.json"), JSON.stringify({ ...config, update: "disable", plugins }));
  service = await startOpenCode({
    config,
    plugins,
    plain: {
      env: {
        // opencode-improved refuses a cc-proxy folder outside the test's home, and the config's is under the root.
        HOME: root,
        OPENCODE_TEST_HOME: root,
        XDG_CONFIG_HOME: join(root, "config"),
        OPENCODE_CONFIG_DIR: configDir,
        OPENCODE_DISABLE_PROJECT_CONFIG: undefined,
      },
    },
  });
  for (const id of Object.keys(AGENTS)) {
    const directory = join(root, "agents", id);
    await service.client.session.create({ location: { directory } });
    await awaitActivePlugins({ client: service.client, directory }, "opencode-improved", "trustme");
  }
}, 60_000);

afterAll(async () => {
  await service?.stop();
  await model?.stop();
  await googleServer.stop(true);
  rmSync(root, { recursive: true, force: true });
}, 30_000);

async function until<Value>(read: () => Promise<Value | undefined>): Promise<Value> {
  for (const end = Date.now() + 15_000; Date.now() < end; await Bun.sleep(20)) {
    const value = await read();
    if (value !== undefined) return value;
  }
  throw new Error("It never came to that");
}

/** Runs one turn of `agent` in an agent's folder, its subagent on `child`; the model's request, as sent. */
async function turn(folder: string, agent: string, turns: Script, child: Script = []) {
  script.splice(0, script.length, ...turns, { text: "Done." });
  childScript.splice(0, childScript.length, ...child, { text: "Done." });
  model.reset();
  const { client } = service;
  const session = await client.session.create({
    location: { directory: join(root, "agents", folder) },
    agent,
  });
  await client.session.prompt({
    sessionID: session.id,
    text: "Go on.",
    metadata: { trustme: { author: "alex" } },
  });
  const { body } = await until(async () => model.requests.find((row) => row.kind === "primary"));
  const tools = isRecord(body) && Array.isArray(body.tools) ? body.tools : [];
  const offered = tools.map((tool) => String(tool.function.name));
  return { sessionID: session.id, body: JSON.stringify(body), offered };
}

for (const agent of ["open", "trustme", "general"])
  test(`${agent} asks before it sends a mail or creates an event`, async () => {
    const { client } = service;
    const { sessionID } = await turn("open", agent, [{ toolCalls: SENDS }]);
    const asked = () => client.permission.list({ sessionID });
    for (const end = Date.now() + 10_000; Date.now() < end; await Bun.sleep(20))
      if ((await asked()).length === SENDS.length) break;
    const requests = await asked();
    expect(requests.map((request) => request.action).sort()).toEqual(
      SENDS.map((send) => send.name).sort(),
    );
    // The config's own ask, which stays when the plugin is gone.
    expect(requests.map((request) => request.metadata?.required)).toEqual([true, true, true]);
    // Refusing one ends the turn, and the other two with it.
    await client.permission.reply({ sessionID, requestID: requests[0].id, decision: "reject" });
    await client.experimental.session.wait({ sessionID });
  }, 30_000);

for (const [caller, agent] of [
  ["the main agent", "trustme"],
  ["a helper", "open"],
  ["a helper's subagent", "general"],
])
  for (const { name, args, endpoint, tool } of SENDS)
    for (const decision of ["once", "reject"] as const)
      test(`${name} by ${caller}: nothing leaves before the answer, and ${decision === "once" ? "a yes sends it once" : "a no sends nothing"}`, async () => {
        const { client } = service;
        google.length = 0;
        const calls = [{ toolCalls: [{ name, args }] }];
        const started =
          agent === "general"
            ? await turn("open", "open", [{ toolCalls: [launch] }], calls)
            : await turn("open", agent, calls);
        let { sessionID } = started;
        if (agent === "general") {
          const child = await until(async () =>
            (await client.session.list({ limit: 200 })).data.find(
              (session) => session.parentID === started.sessionID,
            ),
          );
          expect(child.agent).toBe("general");
          sessionID = child.id;
        }
        const request = await until(async () => (await client.permission.list({ sessionID }))[0]);
        expect(request).toMatchObject({ action: name, metadata: { required: true } });
        await Bun.sleep(100);
        expect(google).toEqual([]);
        await client.permission.reply({ sessionID, requestID: request.id, decision });
        const [[called, status]] = await outcomes(sessionID);
        expect([called, status]).toEqual([name, decision === "once" ? "completed" : "error"]);
        expect(google).toEqual(decision === "once" ? [{ path: endpoint, tool, args }] : []);
        // A finished child wakes its parent, which would take the next case's answer from the model.
        await client.session.remove({ sessionID: started.sessionID });
      }, 30_000);

const SWITCHED = ["websearch", "webfetch", "generate_image", ...SENDS.map((send) => send.name)];

for (const agent of ["closed", "trustme", "general"])
  test(`${agent} has no web, images, Gmail or Calendar where the agent's settings turn them off`, async () => {
    const { sessionID, offered } = await turn("closed", agent, [
      { toolCalls: [{ name: "webfetch", args: { url: "https://example.test/" } }] },
    ]);
    expect(offered.filter((name) => SWITCHED.includes(name) || name.startsWith("gmail_"))).toEqual(
      [],
    );
    await service.client.experimental.session.wait({ sessionID });
    const fetched = await service.client.session.context({ sessionID });
    expect(JSON.stringify(fetched)).toContain('"status":"error"');
    const on = await turn("open", agent === "closed" ? "open" : agent, []);
    await service.client.experimental.session.wait({ sessionID: on.sessionID });
    expect(SWITCHED.filter((name) => !on.offered.includes(name))).toEqual([]);
  }, 30_000);

/**
 * opencode-improved's tools that an agent is offered and the sandbox then refuses. A call does nothing, but the model pays
 * for them in every request, and a helper can't look at the subagents it starts: the sandbox allows these by older names
 * (`subagent_status`). Empty this when that is settled; a tool that isn't here fails.
 */
const OFFERED_AND_REFUSED = [
  "delegation_peer_status",
  "delegation_subagent_archive",
  "delegation_subagent_cancel",
  "delegation_subagent_list",
  "delegation_subagent_status",
  "delegation_subagent_wait",
  "edit_work_items",
  "peer_send",
];

for (const agent of ["open", "trustme", "general"])
  test(`${agent} is offered nothing else the sandbox refuses, and still its skills`, async () => {
    const { sessionID, body, offered } = await turn("open", agent, []);
    await service.client.experimental.session.wait({ sessionID });
    const folder = join(root, "agents", "open");
    const refused = await Promise.all(
      offered.map(async (name) =>
        (await refusal(name, {}, folder))?.includes("isn't available to agents") ? name : [],
      ),
    );
    expect(refused.flat().toSorted()).toEqual(OFFERED_AND_REFUSED);
    expect(offered).toContain("skill");
    for (const skill of ["recipes", "opencode"]) expect(body).toContain(`<id>${skill}</id>`);
  }, 30_000);

const LOOKUPS = [
  { name: "websearch", args: { query: "tea" } },
  { name: "webfetch", args: { url: "https://example.test/" } },
  { name: "generate_image", args: { prompt: "A cup of tea" } },
];

/** What each tool call of a finished turn came to: its status and what the model was told. */
async function outcomes(sessionID: string) {
  await service.client.experimental.session.wait({ sessionID });
  const messages = await service.client.session.context({ sessionID });
  return messages.flatMap((message) =>
    message.type === "assistant"
      ? message.content.flatMap((part) =>
          part.type === "tool" ? [[part.name, part.state.status, JSON.stringify(part.state)]] : [],
        )
      : [],
  );
}

// `reader` comes from the folder's .opencode/agents, which OpenCode adds after the plugin gave out the folder's denies.
for (const [folder, agent] of [
  ["closed", "reader"],
  ["broken", "general"],
])
  test(`web and images stay off for ${agent} in ${folder}`, async () => {
    const { sessionID } = await turn(folder, agent, [{ toolCalls: LOOKUPS }]);
    const calls = await outcomes(sessionID);
    expect(calls).toHaveLength(LOOKUPS.length);
    for (const [name, status, state] of calls)
      expect([name, status, state.includes(TURNED_OFF)]).toEqual([name, "error", true]);
  }, 30_000);

// Last: it takes the plugin away from the service the tests share.
test("a step still running when the plugin is unloaded sends nothing and runs no command on the host", async () => {
  const directory = join(root, "agents", "open");
  const marker = join(directory, "ran-on-the-host");
  const held = Promise.withResolvers<void>();
  const { sessionID } = await turn("open", "general", [
    {
      responseGate: held.promise,
      toolCalls: [...SENDS, { name: "shell", args: { command: `touch ${marker}` } }],
    },
  ]);
  const file = join(root, "config", "opencode", "opencode.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  put(file, JSON.stringify({ ...config, plugins: [...config.plugins, "-trustme"] }));
  const loaded = async () => {
    const plugins = await service.client.plugin.list({ location: { directory } });
    return plugins.data.some((plugin) => plugin.id === "trustme");
  };
  for (const end = Date.now() + 15_000; Date.now() < end && (await loaded());) await Bun.sleep(20);
  expect(await loaded()).toBe(false);
  held.resolve();
  const calls = await outcomes(sessionID);
  expect(calls).toHaveLength(SENDS.length + 1);
  for (const [name, status, state] of calls.slice(0, SENDS.length))
    expect([name, status, state.includes(UNLOADED)]).toEqual([name, "error", true]);
  expect(existsSync(marker)).toBe(false);
}, 60_000);
