// HostStore's composer and Add project calls over a fixture host: slash commands and skills, @-file
// search, a command run, prompts with skills, queued-prompt delivery, permission rules, uploads
// and folder-file attachments, worktrees, and the Add project flow (folder search, New directory,
// open / restore a project).
import { readyFixtureCore, until } from "../fixtures/test-helpers";
import { describe, expect, test } from "nsh/test";
import { createFixtureCore, FakeCallError, fixtureIds, fixtureLink, fixtureTransport, FOLDERS, FIXTURE_CONTROL } from "../fixtures";
import { FIXTURE_HOME } from "../fixtures/data";
import { ApiError, UnsupportedPluginMethodError } from "../api";
import type { Core } from "../core";
import type { HostStore } from "./host-store";
import { buildProjectPickerOptions } from "../model/add-project";

const NOW = Date.now();

async function ready(options: Parameters<typeof createFixtureCore>[0] = {}): Promise<{ core: Core; host: HostStore }> {
  const { core, host } = await readyFixtureCore({ now: NOW, streamDelayMs: 1, offlineHost: false, ...options }, "the fixture host to sync");
  return { core, host };
}

describe("composer reads", () => {
  test("commands, skills and @-file search at a folder", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    expect((await host.listCommands(FOLDERS.harbor)).map((command) => command.name)).toEqual(["review", "init"]);
    expect((await host.listSkills(FOLDERS.harbor)).map((skill) => [skill.id, skill.description])).toEqual([
      ["frontend-design", "Visual design direction"],
    ]);
    const found = await host.findFiles(FOLDERS.harbor, "readme");
    expect(found[0]).toEqual({ path: "README.md", type: "file" });
    expect((await host.findFiles(FOLDERS.harbor, "fix", { type: "directory" })).map((entry) => entry.path)).toEqual(["test/fixtures"]);
    const call = fake.calls.findLast((entry) => entry.path === "/api/fs/find")!;
    expect(call.query).toMatchObject({ query: "fix", limit: "30", type: "directory", "location[directory]": FOLDERS.harbor });
    core.dispose();
  });
});

describe("composer actions", () => {
  test("a slash command runs in the session (unknown names are refused)", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => timeline.state() === "ready", "the timeline");
    await host.runCommand(fixtureIds.idle, { name: "review", text: "src/queue", skills: [{ id: "frontend-design" }] });
    expect(fake.commandRuns.at(-1)).toMatchObject({ sessionID: fixtureIds.idle, name: "review", text: "src/queue", skills: [{ id: "frontend-design" }] });
    await until(() => timeline.messages().some((message) => (message as { text?: string }).text === "/review src/queue"), "the command's prompt");
    const refused = await host.runCommand(fixtureIds.idle, { name: "nope", text: "" }).catch((error) => error);
    expect(refused instanceof ApiError && refused.status === 404).toBe(true);
    timeline.release();
    core.dispose();
  });

  test("a prompt carries its skill and agent mentions", async () => {
    const { core, host } = await ready({ autoReply: false });
    const fake = fixtureTransport(core);
    const mention = { start: 0, end: 16, text: "/frontend-design" };
    await host.sendPrompt(fixtureIds.idle, { text: "/frontend-design tidy the header", skills: [{ id: "frontend-design", mention }] });
    const body = fake.calls.findLast((call) => call.path === `/api/session/${fixtureIds.idle}/prompt`)!.body as Record<string, unknown>;
    expect(body.skills).toEqual([{ id: "frontend-design", mention }]);
    expect("agents" in body).toBe(false);
    core.dispose();
  });

  test("Send queued message now steers it into the running turn; a queued prompt can be dropped", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const timeline = host.openSession(fixtureIds.working);
    await until(() => timeline.inbox().length === 1, "the queued prompt");
    const queued = timeline.inbox()[0]!;
    expect(queued.delivery).toBe("queue");
    await host.sendQueuedNow(fixtureIds.working, queued.id);
    expect(fake.calls.findLast((call) => call.method === "PATCH")).toMatchObject({
      path: `/api/session/${fixtureIds.working}/inbox/${queued.id}`,
      body: { delivery: "steer" },
    });
    await until(() => timeline.inbox().length === 0, "the steer to deliver it");
    // Already delivered: the host says so.
    await expect(host.setInboxDelivery(fixtureIds.working, queued.id, "queue")).rejects.toThrow("already delivered");
    const item = await host.sendPrompt(fixtureIds.working, { text: "and then tidy up", delivery: "queue" });
    await until(() => timeline.inbox().some((entry) => entry.id === item.id), "the new queued prompt");
    // Queue first's replacements: resume and metadata go with the prompt.
    const replaced = await host.sendPrompt(fixtureIds.working, { text: "first", delivery: "queue", resume: false, metadata: { source: "queue-first" } });
    expect(fake.calls.findLast((call) => call.path.endsWith("/prompt"))?.body).toMatchObject({
      id: replaced.id,
      resume: false,
      metadata: { source: "queue-first" },
    });
    await host.cancelQueued(fixtureIds.working, replaced.id);
    await host.cancelQueued(fixtureIds.working, item.id);
    await until(() => !timeline.inbox().some((entry) => entry.id === item.id), "the cancel");
    timeline.release();
    core.dispose();
  });

  test("/btw asks session.generate and resolves its text, outside the session's history", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    expect(await host.generate(fixtureIds.idle, "Why is the sky blue?")).toBe("(fixture) An answer to: Why is the sky blue?");
    expect(fake.generations).toEqual([{ sessionID: fixtureIds.idle, prompt: "Why is the sky blue?" }]);
    expect(fake.calls.at(-1)).toMatchObject({ method: "POST", path: `/api/session/${fixtureIds.idle}/generate`, body: { prompt: "Why is the sky blue?" } });
    core.dispose();
  });

  test("permission rules apply at once and the host keeps them", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const rules = [{ action: "edit", resource: "*", effect: "ask" as const }];
    await host.setPermissions(fixtureIds.idle, rules);
    expect(host.session(fixtureIds.idle)?.permissions).toEqual(rules);
    expect(fake.calls.findLast((call) => call.method === "PATCH")?.body).toEqual({ permissions: rules });
    expect(fake.sessions.get(fixtureIds.idle)?.permissions).toEqual(rules);
    // The re-read (queueRefresh) keeps them.
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(host.session(fixtureIds.idle)?.permissions).toEqual(rules);
    core.dispose();
  });
});

describe("attachments", () => {
  test("small files inline, larger ones upload to the host and go as file: URIs", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const small = new TextEncoder().encode("hello");
    const large = new Uint8Array(300_000).fill(65);
    const [inline, uploaded] = await host.preparePromptFiles([
      { fileName: "notes.txt", mimeType: "text/plain", readBytes: async () => small },
      { fileName: "dump #1.log", mimeType: "text/plain", readBytes: async () => large },
    ]);
    expect(inline!.part).toEqual({ uri: "data:text/plain;base64,aGVsbG8=", name: "notes.txt" });
    expect(uploaded!.part.uri).toBe(`file://${FIXTURE_HOME}/.hoorse/uploads/upl_1/dump%20%231.log`);
    expect([inline!.hostId, uploaded!.hostId]).toEqual(["local", "local"]);
    expect(fake.uploads).toEqual([{ fileName: "dump #1.log", mimeType: "text/plain", size: 300_000, path: `${FIXTURE_HOME}/.hoorse/uploads/upl_1/dump #1.log` }]);
    expect(await host.uploadFile({ fileName: "a.bin", mimeType: "application/octet-stream", bytes: new Uint8Array(3) })).toEqual({
      path: `${FIXTURE_HOME}/.hoorse/uploads/upl_2/a.bin`,
      uri: `file://${FIXTURE_HOME}/.hoorse/uploads/upl_2/a.bin`,
    });
    fake.uploadError = "Upload folder is full";
    await expect(host.preparePromptFiles([{ fileName: "x.log", mimeType: "text/plain", readBytes: async () => large }])).rejects.toThrow(
      "Upload folder is full",
    );
    core.dispose();
  });

  test("an @-mentioned folder file, whole or a line range; an oversized one is refused", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const whole = await host.attachFolderFile(FOLDERS.harbor, "README.md");
    expect(whole).toMatchObject({ name: "README.md", subtitle: "README.md", mimeType: "application/octet-stream", hostId: "local" });
    expect(atob(whole.part.uri.split(",")[1]!)).toContain("# harbor-api");
    const range = await host.attachFolderFile(FOLDERS.harbor, "README.md", { kind: "line_range", startLine: 1, endLine: 1 });
    expect(range.part).toEqual({ uri: `data:application/octet-stream;base64,${btoa("# harbor-api")}`, name: "README.md · 1-1" });
    fake.touchFile(`${FOLDERS.harbor}/big.log`, new Uint8Array(4 * 1024 * 1024 + 10).fill(66));
    await expect(host.attachFolderFile(FOLDERS.harbor, "big.log")).rejects.toThrow("Attachments are limited to 4 MiB per prompt");
    const folder = host.attachDirectory(FOLDERS.harbor, "test/");
    expect(folder.part).toEqual({ uri: `file://${FOLDERS.harbor}/test/`, name: "test/" });
    core.dispose();
  });
});

describe("Add project", () => {
  test("hosts, folder search and the picker's rows", async () => {
    const core = createFixtureCore({ now: NOW, streamDelayMs: 1 });
    const host = core.host("local")!;
    await until(() => host.phase() === "ready" && core.host("buildbox")!.link.status() === "offline", "the hosts");
    const harb = await host.suggestDirectories("harb");
    expect(harb[0]).toBe(FOLDERS.harbor);
    expect(harb.every((path) => path.startsWith("/"))).toBe(true);
    // An absolute query searches its parent folder; the matches come back absolute.
    expect((await host.suggestDirectories(`${FIXTURE_HOME}/code/aur`))[0]).toBe(FOLDERS.aurora);
    const recommended = host.recommendedProjectPaths();
    expect(recommended).toContain(FOLDERS.aurora);
    expect(recommended).not.toContain(FIXTURE_CONTROL);
    const rows = buildProjectPickerOptions({ recommendedPaths: recommended, serverPaths: await host.suggestDirectories("aur"), query: "aur" });
    expect(rows[0]).toEqual({ kind: "suggestion", path: FOLDERS.aurora });
    core.dispose();
  });

  // The daemon lists a home folder's children only for an explicit `~` (a blank search lists
  // nothing, and a loaded host answers empty at its deadline), so a typed `~` path expands against
  // the host's home, found by that `~` search when a path needs it. When the search found nothing,
  // `location.get` takes the path as typed and the daemon expands it.
  describe("the host's home folder", () => {
    /** Wraps the host's directory search: `script` decides each call (a rejection, an empty answer, or the host's own). */
    async function counted(script: (call: number) => "fail" | "empty" | "answer") {
      const { core, host } = await ready();
      const fake = fixtureTransport(core);
      const asked: string[] = [];
      const search = fake.getDirectorySuggestions.bind(fake);
      fake.getDirectorySuggestions = async (input) => {
        const outcome = script(asked.length);
        asked.push(input.query);
        if (outcome === "fail") throw new Error("Transport not connected");
        if (outcome === "empty") return { directories: [], entries: [], error: null };
        return search(input);
      };
      return { core, host, asked };
    }

    test("is read off a ~ search when asked for, kept once found, and not asked for at connect", async () => {
      const { core, host, asked } = await counted(() => "answer");
      expect(asked).toEqual([]);
      expect(await host.homeDirectory()).toBe(FIXTURE_HOME);
      expect(await host.homeDirectory()).toBe(FIXTURE_HOME);
      expect(asked).toEqual(["~"]);
      core.dispose();
    });

    test("callers at the same moment share one search", async () => {
      const { core, host, asked } = await counted(() => "answer");
      expect(await Promise.all([host.homeDirectory(), host.homeDirectory()])).toEqual([FIXTURE_HOME, FIXTURE_HOME]);
      expect(asked).toEqual(["~"]);
      core.dispose();
    });

    test("a first lookup that failed, or found nothing, does not disable ~ for good", async () => {
      const { core, host, asked } = await counted((call) => (call === 0 ? "fail" : call === 1 ? "empty" : "answer"));
      expect(await host.homeDirectory()).toBeUndefined();
      expect(await host.homeDirectory()).toBeUndefined();
      expect(await host.homeDirectory()).toBe(FIXTURE_HOME);
      expect(asked).toEqual(["~", "~", "~"]);
      core.dispose();
    });

    test("opening a ~ path expands it; if the lookup finds nothing the host gets it as typed and expands it", async () => {
      const { core, host } = await counted((call) => (call === 0 ? "empty" : "answer"));
      const located = () => (fixtureTransport(core).calls.findLast((call) => call.path === "/api/location")?.query ?? {})["location[directory]"];
      expect(await host.openProject("~/code/harbor-api")).toEqual({ directory: FOLDERS.harbor, projectID: "prj_harbor" });
      expect(located()).toBe("~/code/harbor-api");
      expect(await host.openProject("~/code/harbor-api")).toEqual({ directory: FOLDERS.harbor, projectID: "prj_harbor" });
      expect(located()).toBe(FOLDERS.harbor);
      expect(await host.openProject("~/code/harbor-api/")).toEqual({ directory: FOLDERS.harbor, projectID: "prj_harbor" });
      await expect(host.openProject("~/code/nowhere")).rejects.toThrow("This folder no longer exists.");
      core.dispose();
    });

    test("a daemon that refuses a ~ path (one older than the expansion) gets a message that names the way out", async () => {
      const { core, host } = await counted(() => "empty");
      const fake = fixtureTransport(core);
      const call = fake.call.bind(fake);
      fake.call = async (input, options) => {
        if (input.path === "/api/location" && String(input.query?.["location[directory]"]).startsWith("~"))
          throw Object.assign(new Error("Folders must be absolute, normalized paths"), { code: "bad_request" });
        return call(input, options);
      };
      await expect(host.openProject("~/code/harbor-api")).rejects.toThrow("Could not read this host's home folder. Type the full path.");
      expect(await host.openProject(FOLDERS.harbor)).toEqual({ directory: FOLDERS.harbor, projectID: "prj_harbor" });
      core.dispose();
    });
  });

  test("New directory creates it on the host; bad names and missing parents are refused", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const parent = `${FIXTURE_HOME}/code`;
    expect(await host.createProjectDirectory(parent, " fresh-app ")).toBe(`${parent}/fresh-app`);
    // The daemon's createDirectory straight away, in the parent as typed.
    expect(fake.directoryCreates).toEqual([{ cwd: parent, parentPath: ".", name: "fresh-app" }]);
    expect((await host.files.list(parent, ".")).entries.some((entry) => entry.name === "fresh-app")).toBe(true);
    await expect(host.createProjectDirectory(parent, "a/b")).rejects.toThrow("Enter a directory name");
    await expect(host.createProjectDirectory(parent, "aurora")).rejects.toThrow('"aurora" already exists');
    await expect(host.createProjectDirectory(`${FIXTURE_HOME}/nope`, "x")).rejects.toThrow("This folder no longer exists.");
    // The new folder opens as a project folder (OpenCode makes the project on its first session).
    expect(await host.openProject(`${parent}/fresh-app`)).toEqual({ directory: `${parent}/fresh-app`, projectID: "global" });
    expect(fake.calls.filter((call) => call.path.endsWith("projects.hide")).length).toBe(0);
    core.dispose();
  });

  test("an older plugin's work.search refusal is typed and remembered until the host reconnects", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    let calls = 0;
    fake.addRpcHandler((method) => {
      if (method !== "work.search") return undefined;
      calls++;
      throw new FakeCallError(400, {
        _tag: "RpcError",
        type: "rpc.method_not_found",
        message: "Unknown RPC method: opencode-improved.work.search",
      });
    });
    const refused = await host.searchHash(fixtureIds.idle, "").catch((error) => error);
    expect(refused instanceof UnsupportedPluginMethodError).toBe(true);
    expect(calls).toBe(1);
    const remembered = await host.searchHash(fixtureIds.idle, "6").catch((error) => error);
    expect(remembered instanceof UnsupportedPluginMethodError).toBe(true);
    expect(calls).toBe(1);
    fixtureLink(core).setStatus("offline");
    fixtureLink(core).setStatus("online");
    const retried = await host.searchHash(fixtureIds.idle, "").catch((error) => error);
    expect(retried instanceof UnsupportedPluginMethodError).toBe(true);
    expect(calls).toBe(2);
    core.dispose();
  });

  test("an older plugin without hidden projects still lists projects and keeps no hidden ones", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    fake.addRpcHandler((method) => {
      if (method !== "projects.hidden.list") return undefined;
      throw new FakeCallError(400, {
        _tag: "RpcError",
        type: "rpc.method_not_found",
        message: "Unknown RPC method: opencode-improved.projects.hidden.list",
      });
    });
    await host.sync();
    expect(host.projectsError()).toBeNull();
    expect(host.hiddenProjectIDs()).toEqual([]);
    expect(host.projects().length).toBeGreaterThan(0);
    core.dispose();
  });

  test("opening a hidden project's folder restores it; a missing folder or an offline host is refused", async () => {
    const { core, host } = await ready();
    await host.hideProject("prj_harbor");
    expect(host.recommendedProjectPaths()).not.toContain(FOLDERS.harbor);
    expect(await host.openProject("~/code/harbor-api")).toEqual({ directory: FOLDERS.harbor, projectID: "prj_harbor" });
    expect(host.hiddenProjectIDs()).toEqual([]);
    expect(host.recommendedProjectPaths()).toContain(FOLDERS.harbor);
    await expect(host.openProject(`${FIXTURE_HOME}/missing`)).rejects.toThrow("This folder no longer exists.");
    fixtureLink(core).setStatus("offline");
    await expect(host.openProject(FOLDERS.aurora)).rejects.toThrow("Host is disconnected.");
    core.dispose();
  });
});