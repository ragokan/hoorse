import { readyFixtureCore, until, until as waitForCondition } from "../fixtures/test-helpers";
import { describe, expect, test } from "nsh/test";
import { fixtureIds, fixtureTransport, FOLDERS, createFixtureCore, FakeCallError, fixtureLink } from "../fixtures";
import { FakeTransport } from "../fixtures/fake-transport";
import { buildFixture } from "../fixtures/data";
import { createFilesApi, parentExplorerPath, type FileTreeChange } from "./services";
import type { FileVersion, ConnectedClientsState, HostTransport } from "../transport";
import { signal } from "nsh";
import type { ConnectedClient } from "@hoorse/protocol/connected-clients";
import type { ConnectionStatus } from "../hosts/connection";
import type { ServerInfo } from "../types";
import { createDevicesApi, devicesListable } from "./devices";
import { sessionTree } from "./sidebar";
import type { SessionNode } from "../model/tree";

const treeIds = (nodes: readonly SessionNode[]): string[] =>
  nodes.flatMap((node) => [node.session.id, ...treeIds(node.children)]);

describe("archive", () => {
  async function ready() {
    const { core, host } = await readyFixtureCore({ streamDelayMs: 1, offlineHost: false });
    const fake = fixtureTransport(core);
    const archiveReads = () =>
      fake.calls.filter((call) => call.path === "/api/session" && (call.query as Record<string, unknown> | undefined)?.archived === "true").length;
    const archiveCalls = () =>
      fake.calls
        .filter((call) => /\/sessions\.(inspect_archive|archive|unarchive)$/.test(call.path))
        .map((call) => [call.path.split("/").pop()!, (call.body as { input?: Record<string, unknown> }).input] as const);
    return { core, host, fake, archiveReads, archiveCalls };
  }

  const FIXTURE_ARCHIVED = [fixtureIds.archived, fixtureIds.archivedDone, fixtureIds.archivedFailed, fixtureIds.archivedChild];
  const archivedIds = (host: { archivedSessions(): readonly { id: string }[] | undefined }) =>
    (host.archivedSessions() ?? []).map((session) => session.id).sort();

  describe("a loaded archive stays current", () => {
    test("sync reads it with the catalog, so a session archived elsewhere moves over", async () => {
      const { core, host, archiveReads } = await ready();
      await host.sync();
      expect(archiveReads()).toBe(0);
      await host.loadArchived();
      expect(archivedIds(host)).toEqual([...FIXTURE_ARCHIVED].sort());
      // Another client archives the idle session; this host missed the event.
      const check = await host.api.inspectArchive(fixtureIds.idle);
      await host.api.archive(fixtureIds.idle, check.expectedTreeRevision);
      await host.sync();
      expect(host.session(fixtureIds.idle)).toBe(undefined);
      expect(archivedIds(host)).toEqual([...FIXTURE_ARCHIVED, fixtureIds.idle].sort());
      core.dispose();
    });

    test("archive and unarchive read it again; without a loaded archive nothing extra is read", async () => {
      const { core, host, archiveReads } = await ready();
      await host.archive(fixtureIds.idle, await host.inspectArchive(fixtureIds.idle));
      expect(archiveReads()).toBe(0);
      await host.loadArchived();
      await host.archive(fixtureIds.done, await host.inspectArchive(fixtureIds.done));
      expect(archivedIds(host)).toEqual([...FIXTURE_ARCHIVED, fixtureIds.done, fixtureIds.idle].sort());
      await host.unarchive(fixtureIds.idle);
      expect(archivedIds(host)).toEqual([...FIXTURE_ARCHIVED, fixtureIds.done].sort());
      core.dispose();
    });
  });

  describe("archiveBranch", () => {
    test("inspects, asks with the inspection, archives the revision confirmed", async () => {
      const { core, host, archiveCalls } = await ready();
      const asked: unknown[] = [];
      expect(await host.archiveBranch(fixtureIds.idle, () => false)).toBe(false);
      expect(await host.archiveBranch(fixtureIds.idle, (inspection) => (asked.push(inspection.removedSessionIDs), true))).toBe(true);
      expect(asked).toEqual([[fixtureIds.idle]]);
      expect(archiveCalls().map(([method, input]) => [method, input?.scope ?? null])).toEqual([
        ["sessions.inspect_archive", null],
        ["sessions.inspect_archive", null],
        ["sessions.archive", null],
      ]);
      expect(host.session(fixtureIds.idle)?.time.archived).toBeGreaterThan(0);
      core.dispose();
    });

    test("a folder that cannot be inspected previews and archives locally", async () => {
      const { core, host, fake, archiveCalls } = await ready();
      fake.archiveRecovery.add(fixtureIds.idle);
      const seen: unknown[] = [];
      expect(await host.archiveBranch(fixtureIds.idle, (inspection) => (seen.push(inspection.scope), true))).toBe(true);
      expect(seen).toEqual(["local"]);
      const calls = archiveCalls();
      expect(calls.map(([method, input]) => [method, input?.scope ?? null])).toEqual([
        ["sessions.inspect_archive", null],
        ["sessions.inspect_archive", "local"],
        ["sessions.archive", "local"],
      ]);
      expect(String(calls[2]![1]!.expectedTreeRevision).startsWith("rev_local_")).toBe(true);
      // Recovery offered, but the host does not answer locally.
      fake.archiveInspectionExtra[fixtureIds.done] = { recovery: { available: true, pendingInputUnknownSessionIDs: [] } };
      await expect(host.archiveBranch(fixtureIds.done, () => true)).rejects.toThrow("Local archive recovery is unavailable.");
      core.dispose();
    });

    test("an inspection with legacy worktree/remote lists archives what used to be refused", async () => {
      const { core, host, fake } = await ready();
      for (const [id, extra] of [
        [fixtureIds.idle, { worktrees: [{ directory: "/w" }], unverifiedRemoteRoots: ["/r"] }],
        [fixtureIds.done, { remote: [{ serverId: "srv_x" }] }],
        [fixtureIds.readyToReview, { recovery: { available: false, pendingInputUnknownSessionIDs: [], unverifiedRemoteRoots: ["/r"] } }],
      ] as const) {
        fake.archiveInspectionExtra[id] = extra;
        let asked = false;
        expect(await host.archiveBranch(id, () => (asked = true))).toBe(true);
        expect(asked).toBe(true);
        expect(host.session(id)?.time.archived).toBeGreaterThan(0);
      }
      // An older plugin's empty legacy lists archive too.
      fake.archiveInspectionExtra[fixtureIds.failed] = { worktrees: [], remote: [], recovery: { available: false, pendingInputUnknownSessionIDs: [], unverifiedRemoteRoots: [] } };
      expect(await host.archiveBranch(fixtureIds.failed, () => true)).toBe(true);
      core.dispose();
    });
  });

  describe("optimistic archive", () => {
    test("the row leaves before inspection resolves; the later archive event does not bring it back", async () => {
      const { core, host, fake, archiveCalls } = await ready();
      expect(treeIds(sessionTree(core.hosts()))).toContain(fixtureIds.idle);
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let asked = false;
      fake.addRpcHandler(async (method) => {
        if (method !== "sessions.inspect_archive") return undefined;
        asked = true;
        await held;
        return undefined;
      });
      const pending = host.archiveBranch(fixtureIds.idle, () => true);
      // The tree drops the row on the call itself, before the inspection is sent or answered.
      expect(host.session(fixtureIds.idle)?.time.archived).toBeGreaterThan(0);
      expect(treeIds(sessionTree(core.hosts()))).not.toContain(fixtureIds.idle);
      await until(() => asked, "the held inspection");
      expect(treeIds(sessionTree(core.hosts()))).not.toContain(fixtureIds.idle);
      // The archive commits while its event is held back, as on a slow event stream.
      fake.frame({ type: "disconnected" });
      release();
      expect(await pending).toBe(true);
      expect(host.session(fixtureIds.idle)?.time.archived).toBeGreaterThan(0);
      expect(treeIds(sessionTree(core.hosts()))).not.toContain(fixtureIds.idle);
      // The server's own event arrives after the reply: the row stays archived, no flicker and no second archive.
      const event = fake.emitted.find((entry) => entry.type === "session.archived" && (entry.data as { sessionID?: string }).sessionID === fixtureIds.idle)!;
      fake.frame({ type: "event", event });
      expect(host.session(fixtureIds.idle)?.time.archived).toBeGreaterThan(0);
      expect(treeIds(sessionTree(core.hosts()))).not.toContain(fixtureIds.idle);
      expect(archiveCalls().filter(([method]) => method === "sessions.archive")).toHaveLength(1);
      core.dispose();
    });

    test("a declined confirmation or a refused inspection or archive restores the row exactly", async () => {
      const { core, host, fake, archiveReads } = await ready();
      const before = host.session(fixtureIds.idle)!;
      expect(await host.archiveBranch(fixtureIds.idle, () => false)).toBe(false);
      expect(host.session(fixtureIds.idle)?.time).toEqual(before.time);
      expect(treeIds(sessionTree(core.hosts()))).toContain(fixtureIds.idle);

      const refuseInspect = fake.addRpcHandler((method) => {
        if (method === "sessions.inspect_archive") throw new FakeCallError(500, { message: "Inspection failed" });
        return undefined;
      });
      const pendingInspect = host.archiveBranch(fixtureIds.idle, () => true);
      expect(host.session(fixtureIds.idle)?.time.archived).toBeGreaterThan(0);
      expect(treeIds(sessionTree(core.hosts()))).not.toContain(fixtureIds.idle);
      await expect(pendingInspect).rejects.toThrow("Inspection failed");
      expect(host.session(fixtureIds.idle)?.time).toEqual(before.time);
      expect(treeIds(sessionTree(core.hosts()))).toContain(fixtureIds.idle);
      refuseInspect();

      let releaseArchive!: () => void;
      const heldArchive = new Promise<void>((resolve) => (releaseArchive = resolve));
      const refuseArchive = fake.addRpcHandler(async (method) => {
        if (method !== "sessions.archive") return undefined;
        await heldArchive;
        throw new FakeCallError(409, { message: "The sessions changed. Inspect them again before archiving." });
      });
      const pendingArchive = host.archiveBranch(fixtureIds.idle, () => true);
      await until(() => fake.calls.some((call) => call.path.endsWith("/sessions.archive")), "the held archive");
      expect(host.session(fixtureIds.idle)?.time.archived).toBeGreaterThan(0);
      expect(treeIds(sessionTree(core.hosts()))).not.toContain(fixtureIds.idle);
      releaseArchive();
      await expect(pendingArchive).rejects.toThrow("The sessions changed");
      expect(host.session(fixtureIds.idle)?.time).toEqual(before.time);
      expect(treeIds(sessionTree(core.hosts()))).toContain(fixtureIds.idle);
      refuseArchive();
      // The failed archive path never loaded the archive on its own.
      expect(archiveReads()).toBe(0);
      core.dispose();
    });
  });
});

describe("git", () => {
  async function ready() {
    const { core, host } = await readyFixtureCore({ streamDelayMs: 1, offlineHost: false });
    const fake = fixtureTransport(core);
    const lastCall = (path: string) => fake.calls.findLast((call) => call.path === path);
    return { core, host, fake, lastCall };
  }

  const dir = FOLDERS.harbor;

  describe("native VCS reads", () => {
    test("info and diffs in the daemon's shape; the query the app sends", async () => {
      const { core, host, lastCall } = await ready();
      expect(await host.git.info(dir)).toEqual({ provider: "git", branch: { current: "main", default: "main" } });
      const diff = await host.git.diff(dir);
      expect(diff.map((row) => [row.file, row.status, row.additions, row.deletions])).toEqual([
        ["src/dispatch/backoff.ts", "modified", 2, 1],
        ["test/jitter.test.ts", "added", 5, 0],
      ]);
      expect(diff[0]!.patch).toContain("@@ -1,3 +1,4 @@");
      expect(lastCall("/api/vcs/diff")!.query).toEqual({ mode: "working", untracked: "files", "location[directory]": dir });
      await host.git.diff(dir, { mode: "branch", context: 0, untracked: true });
      expect(lastCall("/api/vcs/diff")!.query).toMatchObject({ mode: "branch", context: "0", untracked: "files" });
      await host.git.diff(dir, { mode: "committed", base: "refs/heads/main" });
      expect(lastCall("/api/vcs/diff")!.query).toMatchObject({ mode: "committed", base: "refs/heads/main", untracked: "files" });
      await expect(host.git.diff(dir, { mode: "everything" })).rejects.toThrow('Expected "working" | "branch" | "committed"');
      expect(await host.git.diff(FOLDERS.harbor, { mode: "committed" })).toEqual([]);
      core.dispose();
    });

    test("outside a repository: no provider and no rows", async () => {
      const { core, host, fake } = await ready();
      fake.git.update(dir, (repo) => {
        repo.provider = undefined;
        repo.branch = {};
      });
      expect(await host.git.info(dir)).toEqual({ branch: {} });
      expect(await host.git.diff(dir)).toEqual([]);
      core.dispose();
    });
  });

  describe("the composer's +N −M pill", () => {
    test("the status probe: the working tree's counts at the folder, without patches; a change reads differently", async () => {
      // `statusProbe`: compared with the last look, not summed.
      const { core, host, fake, lastCall } = await ready();
      const first = await host.git.statusProbe(dir);
      expect(lastCall("/api/vcs/status")!.query).toEqual({ "location[directory]": dir });
      expect(JSON.parse(first)).toEqual([
        { file: "src/dispatch/backoff.ts", additions: 2, deletions: 1, status: "modified" },
        { file: "test/jitter.test.ts", additions: 5, deletions: 0, status: "added" },
      ]);
      expect(await host.git.statusProbe(dir)).toBe(first);
      fake.git.update(dir, (repo) => {
        repo.working = repo.working.slice(0, 1);
      });
      expect(await host.git.statusProbe(dir)).not.toBe(first);
      core.dispose();
    });


    test("sums the branch diff the pill reads, untracked files included and no context", async () => {
      const { core, host, lastCall } = await ready();
      expect(await host.git.diffStat(dir)).toEqual({ additions: 7, deletions: 1 });
      expect(lastCall("/api/vcs/diff")!.query).toMatchObject({ mode: "branch", untracked: "files", context: "0" });
      expect(await host.git.folderDiffStat(dir)).toEqual({ additions: 7, deletions: 1 });
      core.dispose();
    });

    test("a cold empty read waits for plugin.updated once before reading again; a clean folder shows none", async () => {
      const { core, host, fake } = await ready();
      fake.git.update(dir, (repo) => {
        repo.working = [];
      });
      const reads = () => fake.calls.filter((call) => call.path === "/api/vcs/diff").length;
      const before = reads();
      const started = Date.now();
      const stat = host.git.diffStat(dir);
      await until(() => reads() === before + 1, "the first read");
      // The read is recorded as it goes out; its answer, then the wait, come a moment later.
      await new Promise((resolve) => setTimeout(resolve, 100));
      fake.emit("plugin.updated", {}, { location: { directory: dir } } as never);
      expect(await stat).toEqual({ additions: 0, deletions: 0 });
      expect(reads()).toBe(before + 2);
      expect(Date.now() - started).toBeLessThan(900);
      expect(await host.git.folderDiffStat(dir)).toBe(null);
      core.dispose();
    });

    test("outside a repository the pill reads nothing after the activation wait", async () => {
      const { core, host, fake } = await ready();
      fake.git.update(dir, (repo) => {
        repo.provider = undefined;
        repo.branch = {};
      });
      const diffs = fake.calls.filter((call) => call.path === "/api/vcs/diff").length;
      const vcsReads = () => fake.calls.filter((call) => call.path === "/api/vcs").length;
      const before = vcsReads();
      expect(await host.git.folderDiffStat(dir)).toBe(null);
      // The info read waited (one second without plugin.updated) and read again; no diff read.
      expect(vcsReads()).toBe(before + 2);
      expect(fake.calls.filter((call) => call.path === "/api/vcs/diff").length).toBe(diffs);
      core.dispose();
    });
  });

  describe("daemon git RPCs (host.git)", () => {
    test("status splits staged/unstaged/untracked; stage, unstage, discard and commit change it", async () => {
      const { core, host, fake } = await ready();
      const before = await host.git.status(dir);
      expect(before).toMatchObject({ isRepo: true, branch: "main" });
      expect(before.files!.map((file) => [file.path, file.staged, file.untracked])).toEqual([
        ["src/dispatch/backoff.ts", false, false],
        ["test/jitter.test.ts", false, true],
      ]);
      expect((await host.git.fileDiff(dir, "src/dispatch/backoff.ts", { staged: false })).file!.patch).toContain("+  return Math.round");
      // Stage the tracked file: it moves from worktree to index.
      expect(await host.git.stage(dir, { paths: ["src/dispatch/backoff.ts"] })).toEqual({ error: null });
      const staged = await host.git.status(dir);
      expect(staged.files!.find((file) => file.path === "src/dispatch/backoff.ts")).toMatchObject({ staged: true, index: "M", worktree: "." });
      expect((await host.git.fileDiff(dir, "src/dispatch/backoff.ts", { staged: true })).file!.path).toBe("src/dispatch/backoff.ts");
      // Unstage returns it to the working tree.
      expect(await host.git.unstage(dir, { paths: ["src/dispatch/backoff.ts"] })).toEqual({ error: null });
      expect((await host.git.status(dir)).files!.find((file) => file.path === "src/dispatch/backoff.ts")).toMatchObject({ staged: false });
      // Discarding an untracked file needs the confirmation flag; with it the file goes.
      expect((await host.git.discard(dir, { paths: ["test/jitter.test.ts"] })).error).toContain("untracked");
      expect(await host.git.discard(dir, { paths: ["test/jitter.test.ts"], untracked: true })).toEqual({ error: null });
      expect(fake.git.repo(dir).discards).toEqual([{ paths: ["test/jitter.test.ts"], untracked: true }]);
      // Commit requires a non-empty message and something staged.
      expect(await host.git.commit(dir, { message: "  " })).toEqual({ error: "A commit message is required." });
      expect((await host.git.commit(dir, { message: "fix" })).error).toBe("Nothing is staged for commit.");
      await host.git.stage(dir, { all: true });
      const committed = await host.git.commit(dir, { message: "fix backoff" });
      expect(committed).toMatchObject({ error: null });
      expect(committed.sha).toBeTruthy();
      expect(fake.git.repo(dir).commitMessages).toEqual(["fix backoff"]);
      expect((await host.git.status(dir)).files).toEqual([]);
      core.dispose();
    });

    test("branches, commits, commit diff, checkout refusal, stash and sync", async () => {
      const { core, host, fake } = await ready();
      fake.git.update(dir, (repo) => {
        repo.branches = ["release/1.4"];
        repo.upstream = "origin/main";
        repo.ahead = 2;
        repo.behind = 1;
      });
      const branches = await host.git.branches(dir);
      expect(branches.branches!.map((branch) => branch.name)).toEqual(["main", "release/1.4"]);
      expect(branches.branches![0]).toMatchObject({ current: true, upstream: "origin/main", ahead: 2, behind: 1 });
      // Dirty switch is refused with reason "dirty" and leaves the branch alone.
      const dirty = await host.git.checkoutBranch(dir, { branch: "release/1.4" });
      expect(dirty).toMatchObject({ reason: "dirty" });
      expect((await host.git.status(dir)).branch).toBe("main");
      // Stash clears the tree, switch succeeds, pop brings changes back.
      expect(await host.git.stash(dir, { action: "push", message: "wip" })).toEqual({ error: null });
      expect(await host.git.checkoutBranch(dir, { branch: "release/1.4" })).toMatchObject({ error: null, branch: "release/1.4" });
      expect((await host.git.stash(dir, { action: "pop" })).error).toBeNull();
      expect((await host.git.status(dir)).files!.length).toBe(2);
      // Sync actions are logged; fetch/push report success.
      expect(await host.git.sync(dir, "fetch")).toMatchObject({ ok: true, error: null });
      expect(await host.git.sync(dir, "push")).toMatchObject({ ok: true, error: null });
      expect(fake.git.repo(dir).syncs).toEqual(["fetch", "push"]);
      // History: empty until a commit exists; a created branch has no diff yet.
      expect((await host.git.commits(dir)).commits).toEqual([]);
      core.dispose();
    });
  });
});

describe("files", () => {
  const until = (condition: () => boolean, what: string, timeout = 2000) => waitForCondition(condition, what, timeout);

  const root = FOLDERS.harbor;

  function setup() {
    const fake = new FakeTransport(buildFixture(Date.now()), { streamDelayMs: 1 });
    const files = createFilesApi(fake);
    const changes: FileTreeChange[] = [];
    files.onTreeChange((change) => changes.push(change));
    return { fake, files, changes };
  }

  describe("find, download and watch", () => {
    test("finds files and folders by name, relative to the folder", async () => {
      const { files } = setup();
      const found = await files.find(root, "backoff");
      // Equal matches rank shallower paths first.
      expect(found.map((entry) => entry.path)).toEqual(["test/backoff.test.ts", "src/dispatch/backoff.ts"]);
      expect((await files.find(root, "dispatch")).map((entry) => entry.path)[0]).toBe("src/dispatch");
      expect((await files.find(root, "dispatch", { includeDirectories: false })).some((entry) => entry.kind === "directory")).toBe(false);
      expect(await files.find(root, "")).toEqual([]);
      expect((await files.find(root, "logo.png", { matchMode: "suffix" })).map((entry) => entry.path)).toEqual(["test/fixtures/logo.png"]);
    });

    test("issues a download token (no HTTP URL on the fixture host)", async () => {
      const { files, fake } = setup();
      const download = await files.downloadToken(root, "test/fixtures/logo.png");
      expect(download).toMatchObject({ fileName: "logo.png", mimeType: "image/png", size: 155, path: "test/fixtures/logo.png", url: null });
      expect(fake.downloadTokens.get(download.token)).toBe(`${root}/test/fixtures/logo.png`);
      await expect(files.downloadToken(root, "nope.png")).rejects.toThrow("Requested path does not exist");
    });

    test("builds the download URL from the host's HTTP origin", async () => {
      const fake = new FakeTransport(buildFixture(Date.now()));
      const files = createFilesApi(Object.assign(Object.create(fake), { downloadBaseUrl: () => "http://127.0.0.1:3737" }));
      const download = await files.downloadToken(root, "README.md");
      expect(download.url).toBe(`http://127.0.0.1:3737/api/files/download?token=${download.token}`);
    });

    test("watches a file: edits, deletion and re-creation arrive as versions and tree changes", async () => {
      const { files, fake, changes } = setup();
      const versions: FileVersion[] = [];
      const watch = await files.watch(root, "README.md", (version) => versions.push(version));
      expect(watch.initial).toMatchObject({ status: "ready", path: "README.md", kind: "text", mimeType: "text/plain" });
      fake.touchFile(`${root}/README.md`, "# changed elsewhere\n");
      await until(() => versions.length === 1, "the edit");
      expect(versions[0]).toMatchObject({ status: "ready", size: 20 });
      expect(changes.at(-1)).toMatchObject({ kind: "written", path: "README.md" });
      fake.touchFile(`${root}/README.md`, null);
      await until(() => versions.length === 2, "the deletion");
      expect(versions[1]).toEqual({ status: "missing", cwd: root, path: "README.md" });
      expect(changes.some((change) => change.kind === "disappeared")).toBe(true);
      fake.touchFile(`${root}/README.md`, "# back\n");
      await until(() => versions.length === 3, "the re-creation");
      expect(changes.at(-1)).toMatchObject({ kind: "appeared", directories: ["."] });
      watch.stop();
      fake.touchFile(`${root}/README.md`, "# after stop\n");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(versions).toHaveLength(3);
      const image = await files.watch(root, "test/fixtures/logo.png", () => {});
      expect(image.initial).toMatchObject({ status: "ready", kind: "image", mimeType: "image/png", size: 155 });
      image.stop();
    });

    test("parentExplorerPath matches the app's rule", () => {
      expect(parentExplorerPath("README.md")).toBe(".");
      expect(parentExplorerPath("src/dispatch/backoff.ts")).toBe("src/dispatch");
      expect(parentExplorerPath("./src/x.ts")).toBe("src");
    });
  });
});

describe("host reads", () => {
  /** Holds the plugin's `method` until the returned release runs. */
  function holdRpc(fake: ReturnType<typeof fixtureTransport>, method: string, fail?: Error) {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    fake.addRpcHandler(async (name) => {
      if (name !== method) return undefined;
      await held;
      if (fail) throw fail;
      return undefined;
    });
    return release;
  }

  test("the connection epoch counts each time the host comes online", async () => {
    const core = createFixtureCore({ offlineHost: false });
    const host = core.host("local")!;
    const link = fixtureLink(core);
    // The fixture link starts online: the store's first connection.
    expect(host.connectionEpoch()).toBe(1);
    link.setStatus("offline");
    expect(host.connectionEpoch()).toBe(1);
    link.setStatus("connecting");
    link.setStatus("online");
    expect(host.connectionEpoch()).toBe(2);
    link.setStatus("error");
    link.setStatus("online");
    expect(host.connectionEpoch()).toBe(3);
    core.dispose();
  });

  test("folders load until a connected host's projects and control folder first answer, not again after a reconnect", async () => {
    const core = createFixtureCore({ offlineHost: false });
    const host = core.host("local")!;
    const fake = fixtureTransport(core);
    const release = holdRpc(fake, "info.get");
    expect(host.foldersLoading()).toBe(true);
    await until(() => fake.calls.some((call) => call.path.endsWith("/info.get")), "the control folder read");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(host.foldersLoading()).toBe(true);
    release();
    await until(() => !host.foldersLoading(), "the control folder");
    expect(host.controlFolder()).not.toBe(null);

    const link = fixtureLink(core);
    link.setStatus("offline");
    expect(host.foldersLoading()).toBe(false);
    link.setStatus("online");
    // The answers stay through the reconnect.
    expect(host.foldersLoading()).toBe(false);
    core.dispose();
  });

  test("a first read that fails answers too, and a host that isn't connected loads nothing", async () => {
    const core = createFixtureCore({ offlineHost: false });
    const host = core.host("local")!;
    const release = holdRpc(fixtureTransport(core), "info.get", new FakeCallError(500, { message: "Plugin unavailable" }));
    fixtureLink(core).setStatus("offline");
    expect(host.foldersLoading()).toBe(false);
    fixtureLink(core).setStatus("online");
    expect(host.foldersLoading()).toBe(true);
    release();
    await until(() => !host.foldersLoading(), "the failed control folder read");
    expect(host.controlFolder()).toBe(null);
    core.dispose();
  });

  test("findSession: the session, null for none, and null for a deletion the stream reported before or during the read", async () => {
    const core = createFixtureCore({ offlineHost: false });
    const host = core.host("local")!;
    const fake = fixtureTransport(core);
    await until(() => host.phase() === "ready", "the fixture host");
    expect((await host.findSession(fixtureIds.idle))?.id).toBe(fixtureIds.idle);
    expect(await host.findSession("ses_fx_nowhere")).toBe(null);

    // A deletion that arrives while the read is in flight outranks its answer.
    const path = `/api/session/${fixtureIds.notes}`;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    fake.addRoute(async (call, next) => {
      if (call.method !== "GET" || call.path !== path) return undefined;
      const answer = await next();
      await held;
      return answer;
    });
    const pending = host.findSession(fixtureIds.notes);
    await until(() => fake.calls.some((call) => call.path === path), "the read");
    fake.emit("session.deleted", { sessionID: fixtureIds.notes });
    release();
    expect(await pending).toBe(null);
    // A deletion the store already knows stays final: no read goes out.
    const reads = fake.calls.filter((call) => call.path === path).length;
    expect(await host.findSession(fixtureIds.notes)).toBe(null);
    expect(fake.calls.filter((call) => call.path === path).length).toBe(reads);
    core.dispose();
  });
});

describe("devices", () => {
  const phone: ConnectedClient = {
    id: "c1",
    current: false,
    name: "iPhone",
    platform: "ios",
    osVersion: "26.1",
    clientType: "mobile",
    appVersion: "0.8.17",
    route: "tailscale",
    encrypted: false,
    permissions: ["daemon.read"],
    connectedAt: 0,
    sockets: 1,
  };

  const LISTING: ServerInfo = { serverId: "srv_a", permissions: ["daemon.read"] };

  function fakeLink() {
    const status = signal<ConnectionStatus>("online");
    const info = signal<ServerInfo | null>(LISTING);
    const statusListeners = new Set<(status: ConnectionStatus) => void>();
    const infoListeners = new Set<(info: ServerInfo) => void>();
    const observers = new Set<(state: ConnectedClientsState) => void>();
    let subscribed = 0;
    const transport = {
      observeConnectedClients(listener: (state: ConnectedClientsState) => void) {
        subscribed++;
        observers.add(listener);
        return () => observers.delete(listener);
      },
    } as unknown as HostTransport;
    return {
      link: {
        transport,
        status: () => status(),
        serverInfo: () => info(),
        onStatus(listener: (status: ConnectionStatus) => void) {
          statusListeners.add(listener);
          return () => statusListeners.delete(listener);
        },
        onServerInfo(listener: (info: ServerInfo) => void) {
          infoListeners.add(listener);
          return () => infoListeners.delete(listener);
        },
      },
      setStatus(next: ConnectionStatus) {
        status.set(next);
        for (const listener of [...statusListeners]) listener(next);
      },
      setInfo(next: ServerInfo) {
        info.set(next);
        for (const listener of [...infoListeners]) listener(next);
      },
      send(state: ConnectedClientsState) {
        for (const observer of [...observers]) observer(state);
      },
      observers: () => observers.size,
      subscribed: () => subscribed,
    };
  }

  describe("devices", () => {
    test("reads whether the host can list its clients from server_info", () => {
      expect(devicesListable(null)).toBe("unknown");
      // No features gate any more: daemon.read alone decides.
      expect(devicesListable({ serverId: "a", permissions: ["daemon.read"] })).toBe("listing");
      expect(devicesListable({ serverId: "a", permissions: [] })).toBe("unreadable");
      expect(devicesListable(LISTING)).toBe("listing");
    });

    test("subscribes once while retained and listing, and shows Loading again after a reconnect", () => {
      const fake = fakeLink();
      const devices = createDevicesApi(fake.link);
      expect(fake.subscribed()).toBe(0);
      const release = devices.retain();
      const second = devices.retain();
      expect(fake.subscribed()).toBe(1);
      expect(devices.clients()).toEqual({ status: "loading" });
      fake.send({ status: "ready", clients: [phone] });
      expect(devices.clients()).toEqual({ status: "ready", clients: [phone] });

      fake.setStatus("offline");
      expect([devices.clients(), fake.observers()]).toEqual([{ status: "loading" }, 0]);
      fake.setStatus("online");
      expect(fake.subscribed()).toBe(2);

      second();
      expect(fake.observers()).toBe(1);
      release();
      expect([fake.observers(), devices.clients()]).toEqual([0, { status: "loading" }]);
    });

    test("unreadable until daemon.read arrives, then listing; follows a refusal", () => {
      const fake = fakeLink();
      fake.setInfo({ serverId: "srv_a", permissions: [] });
      const devices = createDevicesApi(fake.link);
      const release = devices.retain();
      expect([devices.listable(), fake.subscribed()]).toEqual(["unreadable", 0]);
      // A later server_info on the same connection.
      fake.setInfo(LISTING);
      expect([devices.listable(), fake.subscribed()]).toEqual(["listing", 1]);
      fake.send({ status: "error", message: "Forbidden" });
      expect(devices.clients()).toEqual({ status: "error", message: "Forbidden" });
      release();
    });
  });

  describe("the fixture host's devices", () => {
    test("lists this Mac and an iPad while retained, follows a change, and lets go", async () => {
      const core = createFixtureCore({ offlineHost: false, connectedClients: true });
      const host = core.host("local")!;
      const fake = fixtureTransport(core);
      expect(host.devices.listable()).toBe("listing");
      const release = host.devices.retain();
      expect(fake.connectedClientSubscriptions).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const ready = host.devices.clients();
      expect(ready.status === "ready" ? ready.clients.map((client) => [client.name, client.current, client.route]) : ready).toEqual([
        ["studio", true, "local"],
        ["Tablet", false, "tailscale"],
      ]);
      fake.setConnectedClients([{ ...fake.connectedClients[0]!, sockets: 2 }]);
      const next = host.devices.clients();
      expect(next.status === "ready" ? next.clients.map((client) => client.sockets) : next).toEqual([2]);
      release();
      expect([fake.connectedClientSubscriptions, host.devices.clients()]).toEqual([0, { status: "loading" }]);
      core.dispose();
    });
  });
});
