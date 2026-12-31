import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DaemonExtensionContext } from "../../packages/server/src/server/extension";
import { createLogger } from "../../packages/server/src/server/logger";
import { Agents, AgentError, canSee, type AgentsBackend } from "./agents";
import { createTrustmeExtension } from "./extension";
import { People } from "./people";

async function household() {
  const root = await mkdtemp(join(tmpdir(), "trustme-agents-"));
  const agent = (slug: string) => join(root, "agents", slug);
  for (const slug of ["health-sam", "notes", "jobs-alex", "garden"])
    await mkdir(agent(slug), { recursive: true });
  await mkdir(join(root, "daemon"), { recursive: true });
  await writeFile(
    join(root, "daemon", "people.json"),
    JSON.stringify({
      access: { team: "household.cloudflareaccess.com", aud: ["aud"] },
      local: "alex",
      people: [
        // A field from before owners: nothing reads it now.
        { id: "alex", name: "Alex", seesAll: true },
        { id: "sam", name: "Sam" },
        { id: "robin", name: "Robin" },
      ],
    }),
  );
  await writeFile(
    join(root, "daemon", "agents.json"),
    JSON.stringify({
      agents: {
        [agent("health-sam")]: { owner: "sam", sharedWith: ["alex", "sam"] },
        [agent("jobs-alex")]: { owner: "alex", sharedWith: [] },
        // A row from before owners is the local person's, shared as it lists.
        [agent("garden")]: { private: false, sharedWith: ["robin"] },
      },
    }),
  );
  const created: string[] = [];
  let changes = 0;
  const sessions = new Map<string, string>();
  const backend: AgentsBackend = {
    async projects() {
      return [
        {
          worktree: agent("health-sam"),
          name: "Health - Sam",
          icon: { override: "data:image/png;base64,AA", color: "#9575db" },
        },
      ];
    },
    async sessionFolder(id) {
      return sessions.get(id) ?? null;
    },
    async createSession(directory) {
      await Bun.sleep(5);
      const id = `ses_new${created.length}`;
      created.push(directory);
      sessions.set(id, directory);
      return id;
    },
    changed() {
      changes++;
    },
  };
  const people = new People(join(root, "daemon", "people.json"));
  return {
    root,
    agent,
    people,
    agents: new Agents(root, people, backend),
    created,
    changes: () => changes,
    backend,
    sessions,
  };
}

test("visibility: an agent is its owner's and the people it is shared with; nobody sees them all", async () => {
  const h = await household();
  try {
    const [alex, sam, robin] = ["alex", "sam", "robin"].map((id) => h.people.byId(id)!);
    expect(canSee(robin, { owner: "sam", sharedWith: [] })).toBe(false);
    expect(canSee(robin, { owner: "sam", sharedWith: ["robin"] })).toBe(true);
    expect((await h.agents.list(sam)).map((agent) => agent.name)).toEqual(["Health - Sam"]);
    expect((await h.agents.list(robin)).map((agent) => agent.name)).toEqual(["garden"]);
    // The local person owns the folders agents.json doesn't place, and sees what is shared with them; no more.
    expect((await h.agents.list(alex)).map((agent) => agent.name)).toEqual([
      "garden",
      "Health - Sam",
      "jobs-alex",
      "notes",
    ]);
    expect([...h.agents.hiddenFor(robin)].sort()).toEqual([
      h.agent("health-sam"),
      h.agent("jobs-alex"),
      h.agent("notes"),
    ]);
    expect([...h.agents.visibleFor(robin)]).toEqual([h.agent("garden")]);
    expect([...h.agents.visibleFor(sam)]).toEqual([h.agent("health-sam")]);
    expect(h.agents.hiddenFor(alex).size).toBe(0);
    // Someone the household no longer lists sees no agent at all.
    expect(h.agents.hiddenFor(undefined).size).toBe(4);
    expect(h.agents.visibleFor(undefined).size).toBe(0);
    const [health] = await h.agents.list(sam);
    expect(health).toEqual({
      directory: h.agent("health-sam"),
      name: "Health - Sam",
      icon: { override: "data:image/png;base64,AA", color: "#9575db" },
      owner: "sam",
      sharedWith: ["alex"],
      activity: { running: false, needsYou: 0, unread: 0 },
      private: true,
    });
    expect(h.agents.personView(alex)).toEqual({ id: "alex", name: "Alex", seesAll: false });
  } finally {
    await rm(h.root, { recursive: true, force: true });
  }
});

test("the agents list leaves out the pictures an app says it has, and only for an app that asks", async () => {
  const h = await household();
  try {
    const sam = h.people.byId("sam")!;
    const full = await h.agents.list(sam);
    const picture = { override: "data:image/png;base64,AA", color: "#9575db" };
    expect(full[0].icon).toEqual(picture);
    // 0.1.10 and older send no `pictures`: they get no new field either.
    for (const input of [undefined, null, {}, { pictures: "all" }])
      expect(await h.agents.list(sam, input)).toEqual(full);

    const first = await h.agents.list(sam, { pictures: [] });
    const known = first[0].icon?.picture;
    expect(known).toBeString();
    expect(first[0].icon).toEqual({ ...picture, picture: known! });
    const second = await h.agents.list(sam, { pictures: ["another", 7, known] });
    expect(second[0].icon).toEqual({ color: "#9575db", picture: known! });
    expect(full[0]).toEqual({ ...second[0], icon: picture });

    // A changed picture comes in full, under another name.
    const worktree = h.agent("health-sam");
    h.backend.projects = async () => [{ worktree, icon: { override: "data:image/png;base64,BB" } }];
    const changed = (await h.agents.list(sam, { pictures: [known] }))[0].icon;
    expect(changed?.override).toBe("data:image/png;base64,BB");
    expect(changed?.picture).not.toBe(known);
    // An agent with only a colour has no picture to name.
    h.backend.projects = async () => [{ worktree, icon: { color: "#4caf50" } }];
    expect((await h.agents.list(sam, { pictures: [known] }))[0].icon).toEqual({ color: "#4caf50" });
  } finally {
    await rm(h.root, { recursive: true, force: true });
  }
});

test("an archived agent is seen by nobody, its owner included, and its folder is out of every connection's reach", async () => {
  const h = await household();
  try {
    const [alex, sam] = ["alex", "sam"].map((id) => h.people.byId(id)!);
    const file = join(h.root, "daemon", "agents.json");
    const saved = JSON.parse(await readFile(file, "utf8"));
    saved.agents[h.agent("health-sam")].archived = true;
    await writeFile(file, JSON.stringify(saved));
    expect(await h.agents.list(sam)).toEqual([]);
    expect((await h.agents.list(alex)).map((agent) => agent.name)).toEqual([
      "garden",
      "jobs-alex",
      "notes",
    ]);
    expect(h.agents.hiddenFor(sam).has(h.agent("health-sam"))).toBe(true);
    expect(h.agents.visibleFor(sam).size).toBe(0);
    expect(h.agents.audience(h.agent("health-sam"), "sam").size).toBe(0);
    expect(() => h.agents.read(sam, { directory: h.agent("health-sam") })).toThrow(/No such agent/);
    await expect(h.agents.main(sam, { directory: h.agent("health-sam") })).rejects.toThrow(
      /No such agent/,
    );
  } finally {
    await rm(h.root, { recursive: true, force: true });
  }
});

test("only the owner shares an agent; the list is checked, saved privately and announced", async () => {
  const h = await household();
  try {
    const alex = h.people.byId("alex")!;
    const sam = h.people.byId("sam")!;
    const robin = h.people.byId("robin")!;
    const directory = h.agent("health-sam");
    await expect(h.agents.share(robin, { directory, sharedWith: ["robin"] })).rejects.toThrow(
      /No such agent/,
    );
    // Alex sees Sam's agent, but it is Sam's to share.
    await expect(h.agents.share(alex, { directory, sharedWith: ["robin"] })).rejects.toThrow(
      /Only the owner/,
    );
    await expect(h.agents.share(sam, { directory, sharedWith: ["nobody"] })).rejects.toThrow(
      /household/,
    );
    await expect(h.agents.share(sam, { directory, sharedWith: "robin" })).rejects.toThrow(
      AgentError,
    );
    const view = await h.agents.share(sam, {
      directory,
      // An app from before owners still sends this; it changes nothing.
      private: false,
      sharedWith: ["sam", "robin", "robin", "alex"],
    });
    expect(view.sharedWith).toEqual(["robin", "alex"]);
    expect(h.changes()).toBe(1);
    expect((await h.agents.list(robin)).map((agent) => agent.name)).toContain("Health - Sam");
    const file = join(h.root, "daemon", "agents.json");
    expect(JSON.parse(await readFile(file, "utf8")).agents[directory]).toEqual({
      owner: "sam",
      sharedWith: ["robin", "alex"],
    });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    // Unsharing hides the agent again; its folder and sessions stay as they are.
    await h.agents.share(sam, { directory, sharedWith: [] });
    expect((await h.agents.list(robin)).map((agent) => agent.name)).toEqual(["garden"]);
    expect((await h.agents.list(alex)).map((agent) => agent.name)).not.toContain("Health - Sam");
    // Saving a row from before owners writes its owner and drops the old flag.
    await h.agents.share(alex, { directory: h.agent("garden"), sharedWith: ["robin", "sam"] });
    expect(JSON.parse(await readFile(file, "utf8")).agents[h.agent("garden")]).toEqual({
      owner: "alex",
      sharedWith: ["robin", "sam"],
    });
  } finally {
    await rm(h.root, { recursive: true, force: true });
  }
});

test("an agent's main conversation is created once, even when two people open it together", async () => {
  const h = await household();
  try {
    const sam = h.people.byId("sam")!;
    const alex = h.people.byId("alex")!;
    const directory = h.agent("health-sam");
    const [a, b] = await Promise.all([
      h.agents.main(sam, { directory }),
      h.agents.main(alex, { directory }),
    ]);
    expect(a).toBe(b);
    expect(h.created).toEqual([directory]);
    expect(await h.agents.main(sam, { directory })).toBe(a);
    expect(h.created).toHaveLength(1);
    expect((await h.agents.list(sam))[0].mainSessionId).toBe(a);
    // A main session OpenCode no longer has is replaced.
    h.sessions.clear();
    expect(await h.agents.main(sam, { directory })).not.toBe(a);
    await expect(h.agents.main(h.people.byId("robin")!, { directory })).rejects.toThrow(
      /No such agent/,
    );
  } finally {
    await rm(h.root, { recursive: true, force: true });
  }
});

test("the extension answers the agents RPCs as the connection's person and stamps their prompts", async () => {
  const h = await household();
  try {
    const published: unknown[] = [];
    const folders = new Map<string, string>();
    const running: Record<string, { type: "running" }> = {};
    let mainMessages: unknown[] = [];
    let listener: Parameters<DaemonExtensionContext["bridge"]["observeEvents"]>[0] | undefined;
    const extension = createTrustmeExtension({ root: h.root });
    const bridge: DaemonExtensionContext["bridge"] = {
      async forward(_permissions, input) {
        const ok = (data: unknown) => ({
          type: "opencode.call.response" as const,
          payload: {
            requestId: "",
            status: 200,
            headers: {},
            body: { encoding: "json" as const, data },
            error: null,
          },
        });
        if (input.path.endsWith("/projects.list"))
          return ok({
            output: [
              {
                id: "prj_garden",
                canonical: h.agent("garden"),
                name: "Garden",
                icon: { override: "data:image/png;base64,AA", color: "#4caf50" },
                sandboxes: [],
              },
            ],
          });
        if (input.method === "POST" && input.path === "/api/session")
          return ok({ data: { id: "ses_main1" } });
        if (input.path === "/api/session/active") return ok({ data: running });
        if (input.path === "/api/session/ses_main1/message") return ok({ data: mainMessages });
        const sessionID = /^\/api\/session\/(ses_[A-Za-z0-9]+)$/.exec(input.path)?.[1];
        if (sessionID && folders.has(sessionID))
          return ok({ data: { id: sessionID, location: { directory: folders.get(sessionID) } } });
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
      publish(event: unknown) {
        published.push(event);
      },
      observeEvents(observe) {
        listener = observe;
        return () => {
          listener = undefined;
        };
      },
    };
    await extension.start!({
      hoorseHome: join(h.root, "daemon"),
      serverId: "srv",
      daemonVersion: "0.0.0",
      e2eePublicKey: null,
      bridge,
      logger: createLogger({ level: "silent" }),
      disconnect() {},
    });
    const robin = extension.openCodeScope!("robin")!;
    const owner = extension.openCodeScope!("owner")!;
    const rpc = (scope: typeof robin, method: string, input: unknown = {}) =>
      scope.answer!({
        type: "opencode.call.request",
        requestId: "r",
        method: "POST",
        path: `/api/rpc/opencode-improved/${method}`,
        body: { input },
      });
    expect(await rpc(robin, "trustme.agents.list")).toEqual({
      status: 200,
      body: {
        output: {
          agents: [
            {
              directory: h.agent("garden"),
              // The project's name and picture, from opencode-improved's list.
              name: "Garden",
              icon: { override: "data:image/png;base64,AA", color: "#4caf50" },
              owner: "alex",
              sharedWith: ["robin"],
              activity: { running: false, needsYou: 0, unread: 0 },
              private: true,
            },
          ],
        },
      },
    });
    expect(
      await rpc(robin, "trustme.agent.share", { directory: h.agent("garden"), sharedWith: [] }),
    ).toEqual({ status: 400, body: { error: "Only the owner can share this agent" } });
    expect(await rpc(owner, "trustme.people.list")).toMatchObject({
      body: { output: { me: "alex" } },
    });
    expect(await rpc(robin, "trustme.agent.main", { directory: h.agent("garden") })).toEqual({
      status: 200,
      body: { output: { sessionId: "ses_main1" } },
    });
    expect(published).toEqual([{ type: "trustme.agents.changed", data: {} }]);
    // The main conversation's activity, as Robin sees it, follows OpenCode's events.
    const garden = async () => {
      const listed: { body: { output: { agents: { activity: unknown }[] } } } = JSON.parse(
        JSON.stringify(await rpc(robin, "trustme.agents.list")),
      );
      return listed.body.output.agents[0].activity;
    };
    folders.set("ses_main1", h.agent("garden"));
    running.ses_main1 = { type: "running" };
    mainMessages = [
      {
        id: "msg_1",
        type: "user",
        time: { created: 10 },
        text: "Water the beds",
        metadata: { trustme: { author: "robin" } },
      },
    ];
    listener!({ type: "session.execution.started", data: { sessionID: "ses_main1" } });
    expect(await garden()).toEqual({
      lastMessage: { text: "Water the beds", time: 10, role: "user", author: "robin" },
      running: true,
      needsYou: 0,
      unread: 0,
    });
    delete running.ses_main1;
    mainMessages = [
      {
        id: "msg_2",
        type: "assistant",
        time: { created: 20, completed: 25 },
        content: [{ type: "text", text: "Done" }],
      },
      ...mainMessages,
    ];
    listener!({ type: "session.execution.succeeded", data: { sessionID: "ses_main1" } });
    expect(await garden()).toEqual({
      lastMessage: { text: "Done", time: 20, role: "assistant" },
      running: false,
      needsYou: 0,
      unread: 1,
    });
    expect(await rpc(robin, "trustme.agent.read", { directory: h.agent("garden") })).toEqual({
      status: 200,
      body: { output: { ok: true } },
    });
    expect(await garden()).toMatchObject({ unread: 0 });
    expect(
      (await rpc(robin, "trustme.agent.read", { directory: h.agent("health-sam") }))?.status,
    ).toBe(400);
    expect(
      (await rpc(robin, "trustme.agent.main", { directory: h.agent("health-sam") }))?.status,
    ).toBe(400);
    expect((await rpc(robin, "trustme.unknown"))?.body).toEqual({
      error: "method not found: trustme.unknown",
    });
    expect(
      await robin.answer!({
        type: "opencode.call.request",
        requestId: "x",
        method: "GET",
        path: "/api/session",
      }),
    ).toBeUndefined();
    expect([...robin.hiddenFolders()].sort()).toEqual([
      h.agent("health-sam"),
      h.agent("jobs-alex"),
      h.agent("notes"),
    ]);
    expect([...robin.visibleFolders!()]).toEqual([h.agent("garden")]);
    expect(owner.hiddenFolders().size).toBe(0);
    expect(owner.visibleFolders!().size).toBe(4);
    expect(
      robin.prompt!({ id: "m", metadata: { trustme: { author: "alex" }, other: 1 } }, "ses_1"),
    ).toEqual({
      id: "m",
      metadata: { trustme: { author: "robin" }, other: 1 },
    });
    // Robin's turn in the garden notifies Robin's devices only; "owner" (the password) is Alex.
    folders.set("ses_1", h.agent("garden"));
    const hears = await extension.pushAudience!("ses_1");
    expect(["robin", "sam", "owner"].map(hears)).toEqual([true, false, false]);
    folders.set("ses_2", h.agent("jobs-alex"));
    expect(["robin", "owner"].map(await extension.pushAudience!("ses_2"))).toEqual([false, true]);
    // A session in no agent's folder notifies nobody.
    folders.set("ses_3", join(h.root, "home"));
    expect(["robin", "sam", "owner"].map(await extension.pushAudience!("ses_3"))).toEqual([
      false,
      false,
      false,
    ]);
    await extension.stop!();
  } finally {
    await rm(h.root, { recursive: true, force: true });
  }
});

test("a session's notifications go to its author, else everyone who sees the agent; no agent's folder, nobody", async () => {
  const h = await household();
  try {
    const health = h.agent("health-sam");
    expect([...h.agents.audience(health, "sam")]).toEqual(["sam"]);
    expect([...h.agents.audience(health, "alex")]).toEqual(["alex"]);
    // An author who can't see the agent hears nothing; its owner and the people it is shared with do.
    expect([...h.agents.audience(health, "robin")].sort()).toEqual(["alex", "sam"]);
    expect([...h.agents.audience(health, undefined)].sort()).toEqual(["alex", "sam"]);
    expect([...h.agents.audience(h.agent("jobs-alex"), undefined)]).toEqual(["alex"]);
    expect([...h.agents.audience(join(health, "worktree"), undefined)].sort()).toEqual([
      "alex",
      "sam",
    ]);
    expect([...h.agents.audience(join(h.root, "home"), undefined)]).toEqual([]);
    expect([...h.agents.audience(null, undefined)]).toEqual([]);
  } finally {
    await rm(h.root, { recursive: true, force: true });
  }
});
