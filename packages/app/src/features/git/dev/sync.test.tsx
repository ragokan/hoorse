// Headless tests of the sync actions (sync-actions.tsx): ahead/behind readout, Push, Pull, the overflow
// Fetch/Refresh menu, disabled reasons (no upstream, detached HEAD, in-progress operation, offline),
// refusals and transport throws shown inline, success toast, the overflow menu as popover on the wide
// window and as a sheet on a phone, and the selected repository every call carries.
//   nsh test src/features/git/dev/sync.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { CALLS_KEY, REPO_CHANGED_KEY } from "./TrackCEntry";
import { AU, HARBOR } from "./fixture";

const ENTRY = "./TrackCEntry.tsx";
const MAC = { platform: "macos" as const, width: 900, height: 800 };
const PHONE = { platform: "ios" as const, width: 390, height: 844 };

interface RecordedCall {
  method: string;
  directory: string;
  args: unknown[];
  state: {
    branch: string | null;
    upstream: string | null;
    ahead: number;
    behind: number;
    syncs: string[];
  };
  refused?: string;
  threw?: string;
}

const calls = (app: App) => JSON.parse(app.storage()[CALLS_KEY] ?? "[]") as RecordedCall[];
const callsOf = (app: App, method: string) => calls(app).filter((call) => call.method === method);
const changed = (app: App) => Number(app.storage()[REPO_CHANGED_KEY] ?? 0);
const text = (app: App, id: string) => app.accessibility(`id:${id}`)?.name ?? "";

async function openSync(options: object = MAC): Promise<App> {
  const app = await open(ENTRY, options);
  await app.waitFor("id:git-sync-counts");
  await app.waitUntil(() => app.enabled("id:git-sync-push"));
  return app;
}

async function openOverflow(app: App): Promise<void> {
  await app.press("id:git-sync-overflow");
  await app.waitFor("id:git-sync-fetch");
}

test("the header reads ahead/behind in the selected repository and Push/Pull are enabled when both apply", async () => {
  using app = await openSync();
  // aurora: main, origin/main, 2 ahead, 1 behind.
  expect(text(app, "git-sync-counts")).toBe("↑2 ↓1 in aurora");
  expect(app.accessibility("id:git-sync-counts")?.name).toBe("↑2 ↓1 in aurora");
  expect(app.shows("id:git-sync-notice")).toBe(false);
  expect(app.enabled("id:git-sync-push")).toBe(true);
  expect(app.enabled("id:git-sync-pull")).toBe(true);
  expect(app.enabled("id:git-sync-overflow")).toBe(true);
  // The read used the selected root, never the session folder.
  expect(callsOf(app, "status").every((call) => call.directory === AU)).toBe(true);
});

test("Push calls sync push on the selected repository and reports the summary in a success line and toast", async () => {
  using app = await openSync();
  await app.press("id:git-sync-push");
  await app.waitUntil(() => app.shows("id:git-sync-success"));
  const pushes = callsOf(app, "sync");
  expect(pushes).toHaveLength(1);
  expect(pushes[0]!.directory).toBe(AU);
  expect(pushes[0]!.args).toEqual(["push"]);
  expect(pushes[0]!.state.syncs).toEqual(["push"]);
  expect(pushes[0]!.state.ahead).toBe(0);
  expect(text(app, "git-sync-success")).toBe("Pushed aurora · Pushed to origin/main");
  expect(app.shows("id:git-sync-toast")).toBe(true);
  expect(changed(app)).toBe(1);
  // The refreshed read has no ahead commits left (the fixture keeps behind at 1).
  await app.waitUntil(() => text(app, "git-sync-counts") === "↓1 in aurora");
});

test("Pull is fast-forward only: it calls sync pull and the behind count clears", async () => {
  using app = await openSync();
  expect(text(app, "git-sync-counts")).toBe("↑2 ↓1 in aurora");
  await app.press("id:git-sync-pull");
  await app.waitUntil(() => app.shows("id:git-sync-success"));
  const pulls = callsOf(app, "sync");
  expect(pulls).toHaveLength(1);
  expect(pulls[0]!.directory).toBe(AU);
  expect(pulls[0]!.args).toEqual(["pull"]);
  expect(pulls[0]!.state.syncs).toEqual(["pull"]);
  expect(pulls[0]!.state.behind).toBe(0);
  expect(text(app, "git-sync-success")).toBe("Pulled aurora · Fast-forward");
  expect(changed(app)).toBe(1);
  await app.waitUntil(() => text(app, "git-sync-counts") === "↑2 in aurora");
});

test("the overflow menu offers Fetch and Refresh; Fetch syncs and Refresh re-reads status", async () => {
  using app = await openSync();
  await openOverflow(app);
  expect(app.texts()).toContain("Fetch");
  expect(app.texts()).toContain("Refresh");
  expect(app.texts()).toContain("Fetch aurora from its remote");
  expect(app.texts()).toContain("Re-read status and ahead/behind");
  // Fetch runs the sync and closes the menu.
  await app.press("id:git-sync-fetch");
  await app.waitUntil(() => app.shows("id:git-sync-success"));
  const fetches = callsOf(app, "sync");
  expect(fetches).toHaveLength(1);
  expect(fetches[0]!.directory).toBe(AU);
  expect(fetches[0]!.args).toEqual(["fetch"]);
  expect(fetches[0]!.state.syncs).toEqual(["fetch"]);
  expect(text(app, "git-sync-success")).toBe("Fetched aurora · Fetched from origin");
  expect(changed(app)).toBe(1);
  expect(app.shows("id:git-sync-fetch")).toBe(false);
  // Let the success toast clear the toolbar before opening the overflow again.
  await app.waitUntil(() => !app.shows("id:git-sync-toast"), { timeout: 5000 });
  // Refresh re-reads the status from the selected repository.
  const reads = callsOf(app, "status").length;
  await app.waitUntil(() => text(app, "git-sync-counts") === "↑2 ↓1 in aurora");
  await openOverflow(app);
  await app.press("id:git-sync-refresh");
  await app.waitUntil(() => callsOf(app, "status").length > reads);
  expect(callsOf(app, "status").every((call) => call.directory === AU)).toBe(true);
  expect(callsOf(app, "sync")).toHaveLength(1);
});

test("a repository with no upstream explains why Pull is disabled and offers Push to publish it", async () => {
  using app = await openSync();
  await app.host.send("git.select", { root: HARBOR });
  // harbor-api is on release with no upstream and is up to date (the readout names the repo).
  await app.waitUntil(() => app.accessibility("id:git-sync-counts")?.name === "Not published in harbor-api");
  // It never says "Up to date" with no upstream, and the old two-line notice is gone from the header.
  expect(app.texts()).toContain("Not published");
  expect(app.texts()).not.toContain("Up to date");
  expect(app.shows("id:git-sync-notice")).toBe(false);
  expect(app.enabled("id:git-sync-pull")).toBe(false);
  expect(app.enabled("id:git-sync-push")).toBe(true);
  // Push publishes the branch; the notice goes away and Pull becomes available.
  await app.press("id:git-sync-push");
  await app.waitUntil(() => app.shows("id:git-sync-success"));
  const pushes = callsOf(app, "sync");
  expect(pushes).toHaveLength(1);
  expect(pushes[0]!.directory).toBe(HARBOR);
  expect(pushes[0]!.state.upstream).toBe("origin/release");
  expect(text(app, "git-sync-success")).toBe("Pushed harbor-api · Published release to origin");
  await app.waitUntil(() => text(app, "git-sync-counts") === "Up to date in harbor-api");
  expect(app.enabled("id:git-sync-pull")).toBe(true);
  // Every call used the selected root (aurora calls happened only before the switch).
  const lastAurora = calls(app).findLastIndex((call) => call.directory === AU);
  const firstHarbor = calls(app).findIndex((call) => call.directory === HARBOR);
  expect(firstHarbor).toBeGreaterThan(lastAurora);
  expect(calls(app).slice(firstHarbor).every((call) => call.directory === HARBOR)).toBe(true);
});

test("a push that fails after switching repository is a toast naming the one it ran in", async () => {
  using app = await openSync();
  await app.host.send("git.fail", { action: "sync", error: "Non-fast-forward update refused; pull first." });
  await app.host.send("git.delay", { action: "sync", ms: 600 });
  await app.waitUntil(() => app.enabled("id:git-sync-push"));
  await app.press("id:git-sync-push");
  await app.host.send("git.select", { root: HARBOR });
  await app.waitUntil(() => app.texts().includes("aurora: Non-fast-forward update refused; pull first."), { timeout: 3000 });
  expect(app.shows("id:git-sync-error")).toBe(false);
});

test("a detached HEAD disables Push and Pull and says so; switching back to a branch enables them again", async () => {
  using app = await openSync();
  await app.host.send("git.statusMock", { answer: { branch: null, detached: true } });
  await app.waitUntil(() => app.shows("id:git-sync-detached"));
  expect(text(app, "git-sync-detached")).toBe("Detached HEAD. Switch to a branch to push or pull.");
  expect(app.enabled("id:git-sync-push")).toBe(false);
  expect(app.enabled("id:git-sync-pull")).toBe(false);
  // The counts (ahead/behind from the fixture status) still show.
  await app.host.send("git.statusMock", { answer: null });
  await app.waitUntil(() => app.enabled("id:git-sync-push"));
  expect(app.shows("id:git-sync-detached")).toBe(false);
  expect(app.enabled("id:git-sync-pull")).toBe(true);
});

test("an in-progress merge blocks push and pull and is named in the notice", async () => {
  using app = await openSync();
  await app.host.send("git.statusMock", { answer: { operation: "merge" } });
  await app.waitUntil(() => app.shows("id:git-sync-operation"));
  expect(text(app, "git-sync-operation")).toBe("Merge in progress. Finish it before you push or pull.");
  expect(app.enabled("id:git-sync-push")).toBe(false);
  expect(app.enabled("id:git-sync-pull")).toBe(false);
  expect(callsOf(app, "sync")).toHaveLength(0);
});

test("a sync refusal is shown inline with the daemon's text, and a transport throw is caught the same way", async () => {
  // Refusal from the daemon (resolved payload with ok: false).
  let app = await openSync();
  try {
    const refusal = "Non-fast-forward update refused; pull first.";
    await app.host.send("git.fail", { action: "sync", error: refusal });
    await app.press("id:git-sync-push");
    await app.waitFor("id:git-sync-error");
    expect(text(app, "git-sync-error")).toBe(refusal);
    expect(app.accessibility("id:git-sync-error")?.role).toBe("alert");
    expect(app.shows("id:git-sync-success")).toBe(false);
    expect(app.shows("id:git-sync-toast")).toBe(false);
    // Nothing changed in the repository and the action is usable again.
    expect(changed(app)).toBe(0);
    await app.waitUntil(() => app.enabled("id:git-sync-push"));
    expect(text(app, "git-sync-counts")).toBe("↑2 ↓1 in aurora");
    // The refusal was for the push directory.
    expect(callsOf(app, "sync")[0]!.directory).toBe(AU);
    expect(callsOf(app, "sync")[0]!.refused).toBe(refusal);
  } finally {
    app.dispose();
  }
  // Transport failure (rejected promise).
  app = await openSync();
  try {
    const message = "The daemon connection closed during fetch.";
    await app.host.send("git.throw", { action: "sync", message });
    await openOverflow(app);
    await app.press("id:git-sync-fetch");
    await app.waitFor("id:git-sync-error");
    expect(text(app, "git-sync-error")).toBe(message);
    expect(callsOf(app, "sync")[0]!.threw).toBe(message);
    await app.waitUntil(() => app.enabled("id:git-sync-push"));
    expect(app.shows("id:git-sync-success")).toBe(false);
  } finally {
    app.dispose();
  }
});

test("while a sync is in flight its button is busy, every sync action is disabled, and a second request is not sent", async () => {
  using app = await openSync();
  await app.host.send("git.delay", { action: "sync", ms: 600 });
  await app.press("id:git-sync-push");
  await app.waitUntil(() => app.texts().includes("Pushing..."));
  expect(app.enabled("id:git-sync-push")).toBe(false);
  expect(app.enabled("id:git-sync-pull")).toBe(false);
  expect(app.enabled("id:git-sync-overflow")).toBe(false);
  await app.waitUntil(() => app.shows("id:git-sync-success"), { timeout: 3000 });
  expect(callsOf(app, "sync")).toHaveLength(1);
  expect(app.texts()).not.toContain("Pushing...");
  expect(app.enabled("id:git-sync-push")).toBe(true);
});

test("offline: the controls show a notice and are disabled, nothing is sent; back online reads again", async () => {
  using app = await openSync();
  await app.host.send("git.link", { status: "offline" });
  await app.waitFor("id:git-sync-offline");
  expect(app.texts()).toContain("Host is not connected");
  expect(app.enabled("id:git-sync-push")).toBe(false);
  expect(app.enabled("id:git-sync-pull")).toBe(false);
  expect(app.enabled("id:git-sync-overflow")).toBe(false);
  expect(app.enabled("id:git-branch-button")).toBe(true);
  await app.host.send("git.link", { status: "online" });
  await app.waitUntil(() => app.shows("id:git-sync-offline") === false);
  await app.waitUntil(() => app.enabled("id:git-sync-push"));
  expect(text(app, "git-sync-counts")).toBe("↑2 ↓1 in aurora");
  // Nothing was sent while offline: only reads ran (status, the branch button's branches and the
  // commit box's look for a stash).
  expect(callsOf(app, "sync")).toHaveLength(0);
  expect(calls(app).every((call) => ["status", "branches", "stash"].includes(call.method))).toBe(true);
  expect(callsOf(app, "stash").every((call) => (call.args[0] as { action: string }).action === "find")).toBe(true);
});

test("a success line goes when the host disconnects and does not return with the connection", async () => {
  using app = await openSync();
  await app.press("id:git-sync-push");
  await app.waitUntil(() => app.shows("id:git-sync-success"));
  await app.host.send("git.link", { status: "offline" });
  await app.waitUntil(() => !app.shows("id:git-sync-success"));
  await app.host.send("git.link", { status: "online" });
  await app.waitUntil(() => app.enabled("id:git-sync-push"));
  expect(app.shows("id:git-sync-success")).toBe(false);
});

test("a status read refusal disables the actions and shows the daemon's error text", async () => {
  using app = await open(ENTRY, MAC);
  await app.waitFor("id:git-sync-counts");
  await app.host.send("git.fail", { action: "status", error: "fatal: unable to read the working tree", persist: true });
  // Move to the other repository (the override stays for every status read until restored). Its
  // status read answers with the refusal, so no repository is loaded: the error is named and actions stay off.
  await app.host.send("git.select", { root: HARBOR });
  await app.waitFor("id:git-sync-error");
  expect(text(app, "git-sync-error")).toBe("fatal: unable to read the working tree");
  expect(app.enabled("id:git-sync-push")).toBe(false);
  expect(app.enabled("id:git-sync-pull")).toBe(false);
  // A new read attempt (Refresh is still available so the user can retry) shows the same text.
  await app.host.send("git.restore", { action: "status" });
  await app.host.send("git.select", { root: AU });
  await app.waitUntil(() => app.enabled("id:git-sync-push"));
  expect(app.shows("id:git-sync-error")).toBe(false);
  expect(text(app, "git-sync-counts")).toBe("↑2 ↓1 in aurora");
});

test("switching the selected repository resets the readout and clears the previous outcome", async () => {
  using app = await openSync();
  // Leave a success line from aurora.
  await openOverflow(app);
  await app.press("id:git-sync-fetch");
  await app.waitUntil(() => app.shows("id:git-sync-success"));
  expect(text(app, "git-sync-success")).toBe("Fetched aurora · Fetched from origin");
  // Switch: the success belongs to aurora and must not linger over harbor-api.
  await app.host.send("git.select", { root: HARBOR });
  await app.waitUntil(() => app.accessibility("id:git-sync-counts")?.name === "Not published in harbor-api");
  expect(app.shows("id:git-sync-success")).toBe(false);
  expect(app.texts()).toContain("Not published");
  expect(app.texts()).not.toContain("Up to date");
  // And back: aurora's counts return.
  await app.host.send("git.select", { root: AU });
  await app.waitUntil(() => text(app, "git-sync-counts") === "↑2 ↓1 in aurora");
});

test("phone: the overflow menu opens as a bottom sheet, and the touch buttons are 44 pt tall", async () => {
  using app = await openSync(PHONE);
  expect(app.layout("id:git-sync-push")!.height).toBeGreaterThanOrEqual(44);
  expect(app.layout("id:git-sync-pull")!.height).toBeGreaterThanOrEqual(44);
  // The overflow IconButton is touch-sized (44 pt).
  expect(app.layout("id:git-sync-overflow")!.height).toBeGreaterThanOrEqual(44);
  await openOverflow(app);
  // On the compact layout the menu is presented as a sheet titled for the repository.
  await app.waitFor("id:git-sync-menu-title");
  expect(app.texts()).toContain("Sync aurora");
  await app.press("id:git-sync-fetch");
  await app.waitUntil(() => app.shows("id:git-sync-success"));
  expect(callsOf(app, "sync")[0]!.args).toEqual(["fetch"]);
  expect(text(app, "git-sync-success")).toBe("Fetched aurora · Fetched from origin");
});

test("wide window: the overflow menu is an anchored popover, not a full-window backdrop", async () => {
  using app = await openSync();
  await openOverflow(app);
  // The wide window has no sheet header: the popover is just the two items.
  expect(app.shows("id:git-sync-menu-title")).toBe(false);
  const menu = app.layout("id:git-sync-menu-content")!;
  expect(menu.width).toBeLessThan(MAC.width / 2);
  expect(menu.height).toBeLessThan(MAC.height / 2);
  // Escape closes it without choosing.
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.shows("id:git-sync-fetch") === false);
  expect(callsOf(app, "sync")).toHaveLength(0);
});

test("Track C's shared helpers: folder name from a trailing-slash root, and sync counts leave out zeroes", async () => {
  const { folderName } = await import("../../../core");
  const { syncCounts, canPush, commitMessageProblem } = await import("../branch-logic");
  expect(folderName("/Users/demo/code/aurora/")).toBe("aurora");
  expect(folderName("/")).toBe("/");
  expect(folderName("")).toBe("");
  expect(syncCounts(2, 1)).toBe("↑2 ↓1");
  expect(syncCounts(2, 0)).toBe("↑2");
  expect(syncCounts(0, 3)).toBe("↓3");
  expect(syncCounts(0, 0)).toBe("");
  expect(canPush({ branch: "main", detached: false, operations: null })).toEqual({ ok: true });
  expect(canPush({ branch: "main", detached: false, operations: "rebase" })).toEqual({
    ok: false,
    reason: "Finish the in-progress rebase first",
  });
  expect(canPush({ branch: "main", detached: false, operations: null, unborn: true })).toEqual({
    ok: false,
    reason: "No commits yet",
  });
  expect(canPush({ branch: null, detached: true, operations: null })).toEqual({
    ok: false,
    reason: "Cannot push a detached HEAD",
  });
  expect(commitMessageProblem("  ")).toBe("A commit message is required.");
  expect(commitMessageProblem(" x ")).toBeNull();
});

test("a sync that ends after switching repository is not shown under the other one", async () => {
  using app = await openSync();
  await app.host.send("git.delay", { action: "sync", ms: 600 });
  await app.press("id:git-sync-push");
  await app.host.send("git.select", { root: HARBOR });
  await app.waitUntil(() => changed(app) === 1, { timeout: 3000 });
  await app.waitUntil(() => app.enabled("id:git-sync-push"));
  expect(app.shows("id:git-sync-success")).toBe(false);
});

test("a repository with no commits offers no Push, and the readout says why", async () => {
  using app = await openSync(PHONE);
  await app.host.send("git.patch", {
    root: AU,
    patch: { unborn: true, upstream: null, ahead: 0, behind: 0, commits: [] },
  });
  await app.waitUntil(() => text(app, "git-sync-counts") === "No commits yet in aurora");
  expect(app.enabled("id:git-sync-push")).toBe(false);
  expect(app.enabled("id:git-sync-pull")).toBe(false);
});
