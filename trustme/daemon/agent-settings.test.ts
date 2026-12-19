import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectBackend, ProjectIcon } from "./agent-project";
import { instanceProjects } from "./agent-project";
import { AgentSettings } from "./agent-settings";
import type { AgentTrashBackend } from "./agent-trash";
import type { DaemonExtensionContext } from "../../packages/server/src/server/extension";
import { createLogger } from "../../packages/server/src/server/logger";
import { AgentError } from "./agents";
import { createTrustmeExtension } from "./extension";
import { People } from "./people";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

async function household(trash?: AgentTrashBackend) {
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
    ...(trash ? { trash } : {}),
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
    if (error instanceof AgentError) return error.message;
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
async function ownedBy(owner: string, sharedWith: string[] = [], trash?: AgentTrashBackend) {
  const home = await household(trash);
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

test("web search and image generation read from the entry's rules and write back to them", async () => {
  const { settings, who, directory, root } = await ownedBy("alex");
  const file = join(root, "opencode", "config", "opencode", "trustme-agents.json");
  const effects = async () => {
    const rules = JSON.parse(await readFile(file, "utf8")).agents[directory].permissions;
    const effect = (action: string) =>
      rules.findLast((rule: { action: string }) => rule.action === action).effect;
    return [effect("websearch"), effect("webfetch"), effect("generate_image")];
  };
  // A new agent starts with both on.
  expect(settings.settings(who("alex"), { directory }).settings).toMatchObject({
    web: true,
    images: true,
  });
  expect(await effects()).toEqual(["allow", "allow", "allow"]);
  const off = await settings.update(who("alex"), { directory, web: false, images: false });
  expect(off.settings).toMatchObject({ web: false, images: false });
  expect(await effects()).toEqual(["deny", "deny", "deny"]);
  // One switch at a time; the other stays as it was.
  expect((await settings.update(who("alex"), { directory, web: true })).settings).toMatchObject({
    web: true,
    images: false,
  });
  expect(await effects()).toEqual(["allow", "allow", "deny"]);
  // A migrated agent's rules say what it was: web on, images off.
  const doc = JSON.parse(await readFile(file, "utf8"));
  doc.agents[directory].permissions = [
    { action: "*", resource: "*", effect: "allow" },
    { action: "websearch", resource: "*", effect: "deny" },
    { action: "webfetch", resource: "*", effect: "deny" },
    { action: "generate_image", resource: "*", effect: "allow" },
  ];
  await writeFile(file, JSON.stringify(doc));
  expect(settings.settings(who("alex"), { directory }).settings).toMatchObject({
    web: false,
    images: true,
  });
  expect(await refusal(() => settings.update(who("alex"), { directory, images: "yes" }))).toContain(
    "images",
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

/** An instance holding the "Shared Fixture" agent's chats and schedules; it records what deleting does to them. */
function instance(failExport?: string) {
  const owns = (folder: string) => folder.endsWith("/agents/shared-fixture");
  const chats = new Map<string, { parentID?: string; archived?: boolean }>([
    ["ses_main", {}],
    ["ses_child", { parentID: "ses_main" }],
    ["ses_old", { archived: true }],
  ]);
  const schedules = new Map([
    ["aut_daily", { id: "aut_daily", name: "Daily", status: "active" }],
    ["aut_once", { id: "aut_once", name: "Once", status: "paused" }],
  ]);
  const log: string[] = [];
  const exported = (id: string) => ({ info: { id, title: id }, messages: [{ id: `msg_${id}` }] });
  const backend: AgentTrashBackend = {
    async sessions(folder) {
      return owns(folder) ? [...chats.keys()] : [];
    },
    async running() {
      return new Set(["ses_main", "ses_elsewhere"]);
    },
    async interrupt(id) {
      log.push(`interrupt ${id}`);
    },
    async exportSession(id) {
      if (id === failExport) throw new Error("OpenCode is down");
      return exported(id);
    },
    async removeSession(id) {
      log.push(`remove ${id}`);
      chats.delete(id);
    },
    async automations(folder) {
      return owns(folder)
        ? [...schedules.values()].map((item) => Object.assign({ directory: folder }, item))
        : [];
    },
    async pauseAutomation(id) {
      log.push(`pause ${id}`);
    },
    async resumeAutomation(id) {
      log.push(`resume ${id}`);
    },
    async removeAutomation(id) {
      log.push(`remove ${id}`);
      schedules.delete(id);
    },
  };
  return { backend, log, chats, schedules, exported };
}

test("the owner deletes an agent for everyone: chats stop, then chats, schedules and folder go to the trash; people's memories stay", async () => {
  const fake = instance();
  const { root, settings, who, directory, changes } = await ownedBy("alex", ["sam"], fake.backend);
  const messenger = (await settings.create(who("alex"), { name: "Messenger" })).agent.directory;
  // Its own switches: images off, web on; dropping the deleted agent from its list keeps them.
  await settings.update(who("alex"), {
    directory: messenger,
    messageAgents: [directory],
    images: false,
  });
  await mkdir(join(directory, "memory"), { recursive: true });
  await writeFile(
    join(directory, "memory", "MEMORY.md"),
    "- 2026-12-01 · manual: the boat is blue\n",
  );
  await mkdir(join(root, "memory", "people"), { recursive: true });
  await writeFile(
    join(root, "memory", "people", "sam.md"),
    "- 2026-12-01 · manual: Sam likes tea\n",
  );
  expect(settings.settings(who("alex"), { directory }).settings.canDelete).toBe(true);
  expect(settings.settings(who("sam"), { directory }).settings.canDelete).toBe(false);
  const before = changes();

  expect(await settings.delete(who("alex"), { directory })).toEqual({ deleted: true });

  // Running chats stop first; schedules pause before anything is saved and leave the instance after.
  expect(fake.log).toEqual([
    "interrupt ses_main",
    "pause aut_daily",
    "remove aut_daily",
    "remove aut_once",
    "remove ses_old",
    "remove ses_child",
    "remove ses_main",
  ]);
  expect(fake.chats.size).toBe(0);
  expect(fake.schedules.size).toBe(0);
  const trashed = await readdir(join(root, "trash"));
  expect(trashed).toHaveLength(1);
  expect(trashed[0]).toMatch(/^\d{8}-\d{6}-shared-fixture$/);
  const trash = join(root, "trash", trashed[0]);
  expect(existsSync(directory)).toBe(false);
  expect(await readFile(join(trash, "agent", "memory", "MEMORY.md"), "utf8")).toContain(
    "the boat is blue",
  );
  expect(await readFile(join(trash, "agent", "opencode.json"), "utf8")).toContain("default_agent");
  for (const id of ["ses_main", "ses_child", "ses_old"])
    expect(JSON.parse(await readFile(join(trash, "chats", `${id}.json`), "utf8"))).toEqual(
      fake.exported(id),
    );
  const manifest = JSON.parse(await readFile(join(trash, "deleted.json"), "utf8"));
  expect(manifest).toMatchObject({
    directory,
    name: "Shared Fixture",
    deletedBy: "alex",
    row: { owner: "alex", sharedWith: ["sam"] },
    entry: { id: "shared-fixture", name: "Shared Fixture" },
    messagedBy: [messenger],
    sessions: ["ses_main", "ses_child", "ses_old"],
    automations: [
      { id: "aut_daily", status: "active" },
      { id: "aut_once", status: "paused" },
    ],
  });
  expect(manifest.notRemoved).toBeUndefined();
  expect(await mode(trash)).toBe(0o700);
  expect(await mode(join(trash, "chats", "ses_main.json"))).toBe(0o600);
  expect(await mode(join(trash, "deleted.json"))).toBe(0o600);

  // Gone from both files and from the agents that could message it, for everyone.
  const rules = JSON.parse(await readFile(join(root, "daemon", "agents.json"), "utf8"));
  expect(rules.agents[directory]).toBeUndefined();
  const entries = JSON.parse(
    await readFile(join(root, "opencode", "config", "opencode", "trustme-agents.json"), "utf8"),
  );
  expect(entries.agents[directory]).toBeUndefined();
  expect(entries.agents[messenger].messageAgents).toEqual([]);
  expect(settings.settings(who("alex"), { directory: messenger }).settings).toMatchObject({
    messageAgents: [],
    web: true,
    images: false,
  });
  for (const person of ["alex", "sam"])
    expect(await refusal(() => settings.settings(who(person), { directory }))).toBe(
      "No such agent",
    );
  expect(settings.archived(who("alex")).agents).toEqual([]);
  expect(await readFile(join(root, "memory", "people", "sam.md"), "utf8")).toContain(
    "Sam likes tea",
  );
  expect(changes()).toBeGreaterThan(before);
});

test("only the owner deletes: a shared person is refused at the server, a stranger hears no such agent, a folder outside the agents can't go", async () => {
  const fake = instance();
  const { root, settings, who, directory } = await ownedBy("alex", ["sam"], fake.backend);
  expect(await refusal(() => settings.delete(who("sam"), { directory }))).toBe(
    "Only the owner can delete this agent",
  );
  expect(await refusal(() => settings.delete(who("robin"), { directory }))).toBe("No such agent");
  expect(await refusal(() => settings.delete(who("alex"), {}))).toContain("directory");
  // A household folder that is no agent's own folder in <root>/agents (the instance's home, say) is never deleted.
  const outside = join(root, "home");
  await mkdir(outside, { recursive: true });
  const rules = join(root, "daemon", "agents.json");
  const doc = JSON.parse(await readFile(rules, "utf8"));
  doc.agents[outside] = { owner: "alex", sharedWith: [] };
  await writeFile(rules, JSON.stringify(doc));
  expect(settings.settings(who("alex"), { directory: outside }).settings.canDelete).toBe(false);
  expect(await refusal(() => settings.delete(who("alex"), { directory: outside }))).toBe(
    "This agent can't be deleted",
  );
  expect(fake.log).toEqual([]);
  expect(existsSync(directory)).toBe(true);
  expect(existsSync(outside)).toBe(true);
  expect(existsSync(join(root, "trash"))).toBe(false);
  expect(settings.settings(who("sam"), { directory }).settings.name).toBe("Shared Fixture");
});

test("a delete that can't save every chat leaves the agent as it was and resumes the schedules it paused", async () => {
  const fake = instance("ses_child");
  const { root, settings, who, directory } = await ownedBy("alex", ["sam"], fake.backend);
  await expect(settings.delete(who("alex"), { directory })).rejects.toThrow("OpenCode is down");
  expect(fake.log).toEqual(["interrupt ses_main", "pause aut_daily", "resume aut_daily"]);
  expect(fake.chats.size).toBe(3);
  expect(existsSync(join(directory, "opencode.json"))).toBe(true);
  expect(await readdir(join(root, "trash"))).toEqual([]);
  expect(settings.settings(who("sam"), { directory }).settings.archived).toBe(false);
  expect(settings.archived(who("alex")).agents).toEqual([]);
});
test("the instance project backend finds the folder's project and sets its name and picture", async () => {
  const { root } = await household();
  await mkdir(join(root, "opencode", "config", "opencode"), { recursive: true });
  await writeFile(
    join(root, "opencode", "config", "opencode", "service.json"),
    JSON.stringify({ port: 4999, password: "fixture-password" }),
  );
  const calls: Array<{ url: string; method: string; directory: string; body?: unknown }> = [];
  const fake = Object.assign(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = (input instanceof Request ? input.url : input).toString();
      const headers = Object.fromEntries(new Headers(init.headers));
      expect(headers.authorization).toBe(
        `Basic ${Buffer.from("opencode:fixture-password").toString("base64")}`,
      );
      calls.push({
        url,
        method: init.method ?? "GET",
        directory: decodeURIComponent(headers["x-opencode-directory"]),
        ...(typeof init.body === "string" && init.body ? { body: JSON.parse(init.body) } : {}),
      });
      return new Response(
        JSON.stringify(
          url.endsWith("/api/location") ? { data: { project: { id: "prj_1" } } } : { output: null },
        ),
      );
    },
    { preconnect: () => {} },
  );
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
  expect(calls[1].body).toEqual({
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
  const bridge: DaemonExtensionContext["bridge"] = {
    async forward() {
      return {
        type: "opencode.call.response" as const,
        payload: {
          requestId: "",
          status: 404,
          headers: {},
          body: { encoding: "empty" as const },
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
    bridge,
    logger: createLogger({ level: "silent" }),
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
  const created: {
    status: number;
    body: { output: { agent: { directory: string; owner: string } } };
  } = JSON.parse(JSON.stringify(await rpc(sam, "trustme.agent.create", { name: "Fixture Agent" })));
  expect(created.status).toBe(200);
  expect(created.body.output.agent.owner).toBe("sam");
  const directory = created.body.output.agent.directory;
  expect(published).toContainEqual({ type: "trustme.agents.changed", data: {} });
  expect(await rpc(sam, "trustme.agent.settings", { directory })).toMatchObject({
    body: { output: { settings: { name: "Fixture Agent" } } },
  });
  for (const method of [
    "trustme.agent.settings",
    "trustme.agent.update",
    "trustme.agent.archive",
    "trustme.agent.delete",
  ])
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
  const archived: { body: { output: { agents: unknown[] } } } = JSON.parse(
    JSON.stringify(await rpc(sam, "trustme.agents.archived")),
  );
  expect(archived.body.output.agents).toHaveLength(1);
});
