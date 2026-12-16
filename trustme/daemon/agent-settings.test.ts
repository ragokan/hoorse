import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectBackend, ProjectIcon } from "./agent-project";
import { instanceProjects } from "./agent-project";
import { AgentSettings } from "./agent-settings";
import type { DaemonExtensionContext } from "../../packages/server/src/server/extension";
import { AgentError } from "./agents";
import { createTrustmeExtension } from "./extension";
import { People } from "./people";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

async function household() {
  const root = await mkdtemp(join(tmpdir(), "trustme-settings-"));
  roots.push(root);
  await mkdir(join(root, "daemon"), { recursive: true });
  await writeFile(
    join(root, "daemon", "people.json"),
    JSON.stringify({
      access: { team: "household.cloudflareaccess.com", aud: ["aud"] },
      local: "alex",
      people: [
        { id: "alex", name: "Alex" },
        { id: "sam", name: "Sam" },
        { id: "robin", name: "Robin" },
      ],
    }),
  );
  const people = new People(join(root, "daemon", "people.json"));
  const projects: Array<{ directory: string; name: string; icon?: ProjectIcon }> = [];
  let changes = 0;
  const backend: ProjectBackend = {
    async register(directory, project) {
      projects.push({ directory, ...project });
    },
  };
  const settings = new AgentSettings({
    root,
    people,
    projects: backend,
    changed: () => changes++,
    renderIcon: () => PNG,
  });
  const who = (id: string) => people.byId(id)!;
  return { root, settings, who, projects, changes: () => changes, people };
}

const mode = async (path: string) => (await stat(path)).mode & 0o777;
const refusal = async (action: () => unknown) => {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AgentError);
    return (error as Error).message;
  }
  throw new Error("expected a refusal");
};

test("create makes an agent the caller owns: folder, opencode.json, AGENTS.md, entry, rule and project", async () => {
  const { root, settings, who, projects, changes } = await household();
  const { agent } = await settings.create(who("sam"), {
    name: "Garden Helper",
    icon: "bot",
    color: "#336699",
    model: "claude-agent/claude-opus-5-5#high",
    instructions: "Help with the garden.",
  });
  const directory = join(root, "agents", "garden-helper");
  expect(agent).toMatchObject({ directory, name: "Garden Helper", owner: "sam", sharedWith: [] });
  expect(agent.icon?.override.startsWith("data:image/png;base64,")).toBe(true);
  expect(JSON.parse(await readFile(join(directory, "opencode.json"), "utf8"))).toEqual({
    default_agent: "garden-helper",
  });
  expect(await readFile(join(directory, "AGENTS.md"), "utf8")).toBe("Help with the garden.");
  const entries = JSON.parse(
    await readFile(join(root, "opencode", "config", "opencode", "trustme-agents.json"), "utf8"),
  );
  expect(entries.agents[directory]).toMatchObject({
    id: "garden-helper",
    name: "Garden Helper",
    model: "claude-agent/claude-opus-5-5#high",
    browser: false,
    messageAgents: [],
  });
  const rules = JSON.parse(await readFile(join(root, "daemon", "agents.json"), "utf8"));
  expect(rules.agents[directory]).toEqual({ owner: "sam", sharedWith: [] });
  expect(projects).toEqual([
    {
      directory,
      name: "Garden Helper",
      icon: { override: agent.icon!.override, color: "#336699" },
    },
  ]);
  expect(changes()).toBe(1);
  for (const file of [
    join(directory, "opencode.json"),
    join(directory, "AGENTS.md"),
    join(root, "daemon", "agents.json"),
    join(root, "opencode", "config", "opencode", "trustme-agents.json"),
  ])
    expect(await mode(file)).toBe(0o600);
  expect(await mode(directory)).toBe(0o700);
});

test("slugs stay unique, names are checked and a model must be provider/model", async () => {
  const { root, settings, who } = await household();
  const first = await settings.create(who("alex"), { name: "Helper" });
  const second = await settings.create(who("sam"), { name: "Helper" });
  const accented = await settings.create(who("alex"), { name: "Çay Ağacı!" });
  expect(first.agent.directory).toBe(join(root, "agents", "helper"));
  expect(second.agent.directory).toBe(join(root, "agents", "helper-2"));
  expect(accented.agent.directory).toBe(join(root, "agents", "cay-agaci"));
  expect(await refusal(() => settings.create(who("alex"), { name: "  " }))).toContain("name");
  expect(await refusal(() => settings.create(who("alex"), { name: "x".repeat(61) }))).toContain(
    "name",
  );
  expect(await refusal(() => settings.create(who("alex"), { name: "A", model: "nope" }))).toContain(
    "model",
  );
  expect(
    await refusal(() =>
      settings.create(who("alex"), { name: "A", icon: "no-such", color: "#112233" }),
    ),
  ).toBe("Unknown icon");
  expect(
    await refusal(() => settings.create(who("alex"), { name: "A", icon: "bot", color: "red" })),
  ).toContain("colour");
  expect(
    await refusal(() =>
      settings.create(who("alex"), { name: "A", icon: "bot", color: "#112233", image: "x" }),
    ),
  ).toContain("not both");
});

test("two creations at once get two folders", async () => {
  const { settings, who } = await household();
  const [a, b] = await Promise.all([
    settings.create(who("alex"), { name: "Same" }),
    settings.create(who("sam"), { name: "Same" }),
  ]);
  expect(a.agent.directory).not.toBe(b.agent.directory);
});

test("pictures: a raster by its signature or the picker's square wrapper; anything else is refused", async () => {
  const { settings, who, projects } = await household();
  const raster = "data:image/png;base64," + PNG.toString("base64");
  const wrapper =
    "data:image/svg+xml," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128"><image x="0" y="0" width="128" height="128" preserveAspectRatio="xMidYMid slice" href="${raster}"/></svg>`,
    );
  await settings.create(who("alex"), { name: "Raster", image: raster });
  await settings.create(who("alex"), { name: "Wrapped", image: wrapper });
  expect(projects.map((project) => project.icon?.override)).toEqual([raster, wrapper]);
  const bad = [
    "data:image/png;base64,AAAA",
    "data:image/svg+xml,%3Csvg%20onload%3Dx%3E",
    "https://example.test/a.png",
    "data:image/png;base64," + "A".repeat(200_000),
  ];
  for (const image of bad)
    await refusal(() => settings.create(who("alex"), { name: "Bad", image }));
});

test("a failed project registration leaves the agent made", async () => {
  const { root, people, who } = await household();
  const logs: string[] = [];
  const settings = new AgentSettings({
    root,
    people,
    changed: () => undefined,
    renderIcon: () => PNG,
    log: (line) => logs.push(line),
    projects: {
      async register() {
        throw new Error("OpenCode is down");
      },
    },
  });
  const { agent } = await settings.create(who("alex"), { name: "Offline" });
  expect(settings.settings(who("alex"), { directory: agent.directory }).settings.name).toBe(
    "Offline",
  );
  expect(logs.some((line) => line.includes("OpenCode is down"))).toBe(true);
});
async function ownedBy(owner: string, sharedWith: string[] = []) {
  const home = await household();
  const { agent } = await home.settings.create(home.who(owner), { name: "Shared Fixture" });
  const rules = join(home.root, "daemon", "agents.json");
  const doc = JSON.parse(await readFile(rules, "utf8"));
  doc.agents[agent.directory].sharedWith = sharedWith;
  await writeFile(rules, JSON.stringify(doc));
  return { ...home, directory: agent.directory };
}

test("a person it isn't shared with cannot see, edit or archive it; a shared person can read but not edit or archive", async () => {
  const { settings, who, directory } = await ownedBy("alex", ["sam"]);
  expect(settings.settings(who("alex"), { directory }).settings).toMatchObject({
    owner: "alex",
    sharedWith: ["sam"],
    canShare: true,
    canArchive: true,
  });
  expect(settings.settings(who("sam"), { directory }).settings).toMatchObject({
    canShare: false,
    canArchive: false,
  });
  const hidden = "No such agent";
  expect(await refusal(() => settings.settings(who("robin"), { directory }))).toBe(hidden);
  expect(await refusal(() => settings.update(who("robin"), { directory, name: "Mine now" }))).toBe(
    hidden,
  );
  expect(await refusal(() => settings.archive(who("robin"), { directory, archived: true }))).toBe(
    hidden,
  );
  expect(await refusal(() => settings.update(who("sam"), { directory, name: "Mine now" }))).toBe(
    "Only the owner can change this agent",
  );
  expect(settings.settings(who("alex"), { directory }).settings.name).toBe("Shared Fixture");
  expect(await refusal(() => settings.archive(who("sam"), { directory, archived: true }))).toBe(
    "Only the owner can archive this agent",
  );
  expect(settings.archived(who("robin")).agents).toEqual([]);
  expect(await refusal(() => settings.settings(who("alex"), { directory: "/not/an/agent" }))).toBe(
    hidden,
  );
  expect(await refusal(() => settings.settings(who("alex"), {}))).toContain("directory");
});

test("an unshared agent disappears for the person it lost; sharing again brings it back", async () => {
  const { settings, who, directory, root } = await ownedBy("alex", ["sam"]);
  const rules = join(root, "daemon", "agents.json");
  const set = async (sharedWith: string[]) => {
    const doc = JSON.parse(await readFile(rules, "utf8"));
    doc.agents[directory].sharedWith = sharedWith;
    await writeFile(rules, JSON.stringify(doc));
  };
  await set([]);
  expect(await refusal(() => settings.settings(who("sam"), { directory }))).toBe("No such agent");
  await set(["sam"]);
  expect(settings.settings(who("sam"), { directory }).settings.name).toBe("Shared Fixture");
});

test("the owner edits name, model, instructions and reach; the entry's rules follow", async () => {
  const { settings, who, directory, root, projects, changes } = await ownedBy("alex", ["sam"]);
  const other = await settings.create(who("alex"), { name: "Other" });
  const shared = JSON.parse(await readFile(join(root, "daemon", "agents.json"), "utf8"));
  shared.agents[other.agent.directory].sharedWith = ["sam"];
  await writeFile(join(root, "daemon", "agents.json"), JSON.stringify(shared));
  const { settings: after } = await settings.update(who("alex"), {
    directory,
    name: "Renamed",
    model: "google/gemini-4-neon",
    instructions: "New rules.",
    browser: true,
    google: { gmail: true, person: "alex" },
    messageAgents: [other.agent.directory],
  });
  expect(after).toMatchObject({
    name: "Renamed",
    model: "google/gemini-4-neon",
    instructions: "New rules.",
    instructionsSource: "file",
    browser: true,
    google: { gmail: true, calendar: false, person: "alex" },
    messageAgents: [other.agent.directory],
  });
  expect(await readFile(join(directory, "AGENTS.md"), "utf8")).toBe("New rules.");
  const entry = JSON.parse(
    await readFile(join(root, "opencode", "config", "opencode", "trustme-agents.json"), "utf8"),
  ).agents[directory];
  const effect = (action: string) =>
    entry.permissions.findLast((rule: { action: string }) => rule.action === action).effect;
  expect(effect("browser_act")).toBe("allow");
  expect(effect("gmail_search_threads")).toBe("allow");
  expect(effect("gmail_send_message")).toBe("ask");
  expect(effect("calendar_list_events")).toBe("deny");
  expect(effect("message_agent")).toBe("allow");
  expect(effect("edit")).toBe("deny");
  expect(projects.at(-1)).toMatchObject({ directory, name: "Renamed" });
  expect(changes()).toBeGreaterThanOrEqual(3);
  const turnedOff = await settings.update(who("alex"), {
    directory,
    browser: false,
    messageAgents: [],
  });
  expect(turnedOff.settings).toMatchObject({
    browser: false,
    messageAgents: [],
    google: { gmail: true },
  });
  expect(await mode(join(root, "opencode", "config", "opencode", "trustme-agents.json"))).toBe(
    0o600,
  );
});

test("instructions kept in the entry (migrated agents) are edited there", async () => {
  const { settings, who, directory, root } = await ownedBy("alex");
  const file = join(root, "opencode", "config", "opencode", "trustme-agents.json");
  const doc = JSON.parse(await readFile(file, "utf8"));
  doc.agents[directory].instructions = "From the migration.";
  await writeFile(file, JSON.stringify(doc));
  expect(settings.settings(who("alex"), { directory }).settings).toMatchObject({
    instructions: "From the migration.",
    instructionsSource: "entry",
  });
  await settings.update(who("alex"), { directory, instructions: "Edited." });
  expect(JSON.parse(await readFile(file, "utf8")).agents[directory].instructions).toBe("Edited.");
});

test("updates refuse unknown people, agents you can't reach, bad models and oversized instructions", async () => {
  const { settings, who, directory } = await ownedBy("alex", ["sam"]);
  const hidden = await settings.create(who("robin"), { name: "Robins Own" });
  expect(
    await refusal(() => settings.update(who("alex"), { directory, google: { person: "ghost" } })),
  ).toContain("google.person");
  expect(
    await refusal(() =>
      settings.update(who("alex"), { directory, messageAgents: [hidden.agent.directory] }),
    ),
  ).toContain("messageAgents");
  expect(
    await refusal(() => settings.update(who("alex"), { directory, messageAgents: [directory] })),
  ).toContain("messageAgents");
  expect(
    await refusal(() => settings.update(who("alex"), { directory, model: "claude-agent/#x" })),
  ).toContain("model");
  expect(
    await refusal(() =>
      settings.update(who("alex"), { directory, instructions: "x".repeat(70_000) }),
    ),
  ).toContain("64 KB");
  expect(
    await refusal(() => settings.update(who("alex"), { directory, browser: "yes" })),
  ).toContain("browser");
  expect(await refusal(() => settings.update(who("alex"), { directory, name: "" }))).toContain(
    "name",
  );
  expect(settings.settings(who("alex"), { directory }).settings.name).toBe("Shared Fixture");
});

test("only the owner archives; archived agents are hidden from everyone else and restore with their files", async () => {
  const { settings, who, directory, changes } = await ownedBy("alex", ["sam"]);
  const before = changes();
  expect(settings.archive(who("alex"), { directory, archived: true })).toEqual({ archived: true });
  expect(changes()).toBe(before + 1);
  expect(await refusal(() => settings.settings(who("sam"), { directory }))).toBe("No such agent");
  expect(settings.archived(who("alex")).agents.map((agent) => agent.directory)).toEqual([
    directory,
  ]);
  expect(settings.archived(who("sam")).agents).toEqual([]);
  expect(await readFile(join(directory, "opencode.json"), "utf8")).toContain("default_agent");
  expect(settings.archive(who("alex"), { directory, archived: false })).toEqual({
    archived: false,
  });
  expect(settings.settings(who("sam"), { directory }).settings.archived).toBe(false);
  expect(
    await refusal(() => settings.archive(who("alex"), { directory, archived: "yes" })),
  ).toContain("archived");
});

test("the instance project backend finds the folder's project and sets its name and picture", async () => {
  const { root } = await household();
  await mkdir(join(root, "opencode", "config", "opencode"), { recursive: true });
  await writeFile(
    join(root, "opencode", "config", "opencode", "service.json"),
    JSON.stringify({ port: 4999, password: "fixture-password" }),
  );
  const calls: Array<{ url: string; method: string; directory: string; body?: unknown }> = [];
  const fake = (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe(
      `Basic ${Buffer.from("opencode:fixture-password").toString("base64")}`,
    );
    calls.push({
      url,
      method: init.method!,
      directory: decodeURIComponent(headers["x-opencode-directory"]!),
      ...(init.body ? { body: JSON.parse(init.body as string) } : {}),
    });
    return new Response(
      JSON.stringify(
        url.endsWith("/api/location") ? { data: { project: { id: "prj_1" } } } : { output: null },
      ),
    );
  }) as unknown as typeof fetch;
  const backend = instanceProjects(root, { fetch: fake, controlDir: join(root, "control") });
  await backend.register("/srv/agents/fixture", {
    name: "Fixture",
    icon: { override: "data:image/png;base64,AA", color: "#112233" },
  });
  expect(calls.map((call) => [call.method, call.url, call.directory])).toEqual([
    ["GET", "http://127.0.0.1:4999/api/location", "/srv/agents/fixture"],
    [
      "POST",
      "http://127.0.0.1:4999/api/rpc/opencode-improved/projects.update",
      join(root, "control"),
    ],
  ]);
  expect(calls[1]!.body).toEqual({
    input: {
      projectID: "prj_1",
      name: "Fixture",
      icon: { override: "data:image/png;base64,AA", color: "#112233" },
    },
  });
});
test("the extension answers the settings RPCs as the connection's person", async () => {
  const { root } = await household();
  const published: unknown[] = [];
  const extension = createTrustmeExtension({ root });
  const bridge = {
    async forward() {
      return {
        payload: {
          requestId: "",
          status: 404,
          headers: {},
          body: { encoding: "empty" },
          error: null,
        },
      };
    },
    publish: (event: unknown) => published.push(event),
    observeEvents: () => () => undefined,
  };
  await extension.start!({
    hoorseHome: join(root, "daemon"),
    serverId: "srv",
    daemonVersion: "0.0.0",
    e2eePublicKey: null,
    bridge: bridge as unknown as DaemonExtensionContext["bridge"],
    logger: { warn() {}, info() {} } as unknown as DaemonExtensionContext["logger"],
    disconnect() {},
  });
  const sam = extension.openCodeScope!("sam")!;
  const robin = extension.openCodeScope!("robin")!;
  const rpc = (scope: typeof sam, method: string, input: unknown = {}) =>
    scope.answer!({
      type: "opencode.call.request",
      requestId: "r",
      method: "POST",
      path: `/api/rpc/opencode-improved/${method}`,
      body: { input },
    });
  const created = (await rpc(sam, "trustme.agent.create", { name: "Fixture Agent" })) as {
    status: number;
    body: { output: { agent: { directory: string; owner: string } } };
  };
  expect(created.status).toBe(200);
  expect(created.body.output.agent.owner).toBe("sam");
  const directory = created.body.output.agent.directory;
  expect(published).toContainEqual({ type: "trustme.agents.changed", data: {} });
  const mine = (await rpc(sam, "trustme.agent.settings", { directory })) as {
    body: { output: { settings: { name: string } } };
  };
  expect(mine.body.output.settings.name).toBe("Fixture Agent");
  for (const method of ["trustme.agent.settings", "trustme.agent.update", "trustme.agent.archive"])
    expect(await rpc(robin, method, { directory, archived: true, name: "Mine" })).toEqual({
      status: 400,
      body: { error: "No such agent" },
    });
  expect(await rpc(robin, "trustme.agents.archived")).toEqual({
    status: 200,
    body: { output: { agents: [] } },
  });
  expect((await rpc(sam, "trustme.agent.archive", { directory, archived: true }))?.status).toBe(
    200,
  );
  expect(
    ((await rpc(sam, "trustme.agents.archived")) as { body: { output: { agents: unknown[] } } })
      .body.output.agents,
  ).toHaveLength(1);
});
