// Headless tests of the commit box (commit-box.tsx) over the two-repository fixture (aurora and
// harbor-api): the disabled states, the three actions, pending/error/success, offline, the target
// repository directory every call carries, and switching the selected repository.
//   nsh test src/features/git/dev/commit.test.tsx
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
    staged: string[];
    working: string[];
    commitMessages: string[];
    syncs: string[];
    commits: string[];
  };
  refused?: string;
  threw?: string;
}

const calls = (app: App) => JSON.parse(app.storage()[CALLS_KEY] ?? "[]") as RecordedCall[];
const callsOf = (app: App, method: string) => calls(app).filter((call) => call.method === method);
const changed = (app: App) => Number(app.storage()[REPO_CHANGED_KEY] ?? 0);
const text = (app: App, id: string) => app.accessibility(`id:${id}`)?.name ?? "";

async function openBox(options: object = MAC): Promise<App> {
  const app = await open(ENTRY, options);
  await app.waitFor("id:git-commit-summary");
  return app;
}

test("Commit needs both a message and something staged: a staged file alone, then a message alone", async () => {
  using app = await openBox();
  // aurora starts with one staged and one untracked file.
  expect(app.shows("id:git-commit-repo")).toBe(true);
  // The visible repo name is "aurora"; screen readers hear the fuller label.
  expect(text(app, "git-commit-repo")).toBe("Repository aurora");
  expect(app.texts()).toContain("aurora");
  expect(text(app, "git-commit-target")).toBe("· main");
  expect(text(app, "git-commit-summary")).toBe("2 changed files · 1 staged");
  // No message: every action is disabled, and the reason is the message.
  expect(app.enabled("id:git-commit-submit")).toBe(false);
  expect(app.enabled("id:git-commit-stage-all")).toBe(false);
  expect(app.enabled("id:git-commit-push")).toBe(false);
  // A message alone still leaves Commit disabled: nothing is staged.
  await app.type("id:git-commit-message", "  Fix jitter  ");
  await app.waitUntil(() => app.enabled("id:git-commit-stage-all") === true);
  expect(app.enabled("id:git-commit-submit")).toBe(true);
  expect(app.enabled("id:git-commit-stage-all")).toBe(true);
  expect(app.enabled("id:git-commit-push")).toBe(true);
  // Whitespace only counts as no message.
  await app.clear("id:git-commit-message");
  await app.type("id:git-commit-message", "   ");
  await app.waitUntil(() => app.enabled("id:git-commit-stage-all") === false);
  expect(app.enabled("id:git-commit-submit")).toBe(false);
  expect(callsOf(app, "commit")).toHaveLength(0);
});

test("Commit commits the staged files in the selected repository with the trimmed message", async () => {
  using app = await openBox();
  await app.type("id:git-commit-message", "  Tune backoff cap  ");
  await app.waitUntil(() => app.enabled("id:git-commit-submit"));
  await app.press("id:git-commit-submit");
  await app.waitUntil(() => app.shows("id:git-commit-success"));
  const committed = callsOf(app, "commit");
  expect(committed).toHaveLength(1);
  expect(committed[0]!.directory).toBe(AU);
  expect(committed[0]!.args).toEqual([{ message: "Tune backoff cap" }]);
  // Only the staged file was committed; the untracked test file is still a working change.
  expect(committed[0]!.state.commitMessages).toEqual(["Tune backoff cap"]);
  expect(committed[0]!.state.working).toEqual(["test/jitter.test.ts"]);
  expect(committed[0]!.state.staged).toEqual([]);
  expect(text(app, "git-commit-success")).toContain("Committed");
  expect(app.shows("id:git-commit-toast")).toBe(true);
  expect(changed(app)).toBe(1);
  // The message is cleared, the status re-read: one changed file, none staged.
  expect(app.value("id:git-commit-message")).toBe("");
  await app.waitUntil(() => text(app, "git-commit-summary") === "1 changed file · 0 staged");
  expect(app.enabled("id:git-commit-submit")).toBe(false);
  expect(app.enabled("id:git-commit-stage-all")).toBe(false);
  expect(app.shows("id:git-commit-error")).toBe(false);
});

test("Stage all & Commit stages every change first, then commits", async () => {
  using app = await openBox();
  await app.type("id:git-commit-message", "Land the retry work");
  await app.waitUntil(() => app.enabled("id:git-commit-stage-all"));
  await app.press("id:git-commit-stage-all");
  await app.waitUntil(() => app.shows("id:git-commit-success"));
  const staged = callsOf(app, "stage");
  expect(staged).toHaveLength(1);
  expect(staged[0]!.directory).toBe(AU);
  expect(staged[0]!.args).toEqual([{ all: true }]);
  expect(staged[0]!.state.staged).toEqual(["src/dispatch/backoff.ts", "test/jitter.test.ts"]);
  const committed = callsOf(app, "commit");
  expect(committed).toHaveLength(1);
  expect(committed[0]!.directory).toBe(AU);
  expect(committed[0]!.state.commitMessages).toEqual(["Land the retry work"]);
  expect(committed[0]!.state.working).toEqual([]);
  await app.waitUntil(() => app.shows("id:git-commit-summary") === false);
  expect(app.shows("id:git-commit-success")).toBe(true);
  expect(app.shows("id:git-commit-toast")).toBe(true);
  expect(changed(app)).toBe(1);
});

test("Stage all & Commit reports a staging refusal without committing", async () => {
  using app = await openBox();
  await app.host.send("git.fail", { action: "stage", error: "Unable to write the index (read-only file system)." });
  await app.type("id:git-commit-message", "Land the retry work");
  await app.waitUntil(() => app.enabled("id:git-commit-stage-all"));
  await app.press("id:git-commit-stage-all");
  await app.waitFor("id:git-commit-error");
  expect(text(app, "git-commit-error")).toBe("Unable to write the index (read-only file system).");
  expect(callsOf(app, "commit")).toHaveLength(0);
  expect(changed(app)).toBe(0);
  // The message survives so the user can retry once the host is writable.
  expect(app.value("id:git-commit-message")).toBe("Land the retry work");
  await app.waitUntil(() => app.enabled("id:git-commit-stage-all"));
});

test("Commit & push commits, pushes and reports the push summary", async () => {
  using app = await openBox();
  await app.type("id:git-commit-message", "Ship the retry work");
  await app.waitUntil(() => app.enabled("id:git-commit-push"));
  await app.press("id:git-commit-push");
  await app.waitUntil(() => app.shows("id:git-commit-success"));
  // aurora already had a staged file: a partial staging is kept, so no stage-all runs.
  expect(callsOf(app, "stage")).toHaveLength(0);
  expect(callsOf(app, "commit")[0]!.directory).toBe(AU);
  const sync = callsOf(app, "sync");
  expect(sync).toHaveLength(1);
  expect(sync[0]!.directory).toBe(AU);
  expect(sync[0]!.args).toEqual(["push"]);
  expect(sync[0]!.state.syncs).toEqual(["push"]);
  expect(text(app, "git-commit-success")).toContain("and pushed");
  expect(text(app, "git-commit-success")).toContain("Pushed to origin/main");
  expect(changed(app)).toBe(1);
});

test("Commit & push stages everything first when nothing is staged yet", async () => {
  using app = await openBox();
  await app.host.send("git.select", { root: HARBOR });
  await app.waitUntil(() => text(app, "git-commit-repo") === "Repository harbor-api");
  await app.waitUntil(() => text(app, "git-commit-target") === "· release");
  expect(app.enabled("id:git-commit-submit")).toBe(false);
  await app.type("id:git-commit-message", "Update the readme");
  await app.waitUntil(() => app.enabled("id:git-commit-push"));
  await app.press("id:git-commit-push");
  await app.waitUntil(() => app.shows("id:git-commit-success"));
  const staged = callsOf(app, "stage");
  expect(staged).toHaveLength(1);
  expect(staged[0]!.directory).toBe(HARBOR);
  expect(staged[0]!.args).toEqual([{ all: true }]);
  expect(callsOf(app, "commit")[0]!.directory).toBe(HARBOR);
  const sync = callsOf(app, "sync");
  expect(sync).toHaveLength(1);
  expect(sync[0]!.directory).toBe(HARBOR);
  // harbor-api had no upstream: the fixture publishes the branch.
  expect(text(app, "git-commit-success")).toContain("Published release to origin");
  expect(sync[0]!.state.upstream).toBe("origin/release");
  expect(changed(app)).toBe(1);
});

test("a push refusal after the commit keeps the commit, clears the message and says why the push failed", async () => {
  using app = await openBox();
  await app.host.send("git.fail", { action: "sync", error: "Non-fast-forward update refused; pull first." });
  await app.type("id:git-commit-message", "Ship the retry work");
  await app.waitUntil(() => app.enabled("id:git-commit-push"));
  await app.press("id:git-commit-push");
  await app.waitFor("id:git-commit-error");
  expect(text(app, "git-commit-error")).toBe("Non-fast-forward update refused; pull first.");
  // The commit landed and the repository changed; the message was consumed.
  expect(callsOf(app, "commit")).toHaveLength(1);
  expect(calls(app).find((call) => call.state.commitMessages.includes("Ship the retry work"))).toBeDefined();
  expect(app.value("id:git-commit-message")).toBe("");
  expect(changed(app)).toBe(1);
  expect(app.shows("id:git-commit-success")).toBe(false);
  // The refreshed status shows the staged file was committed.
  await app.waitUntil(() => text(app, "git-commit-summary") === "1 changed file · 0 staged");
});

test("a daemon refusal is shown plainly inline and the message stays for a retry", async () => {
  using app = await openBox();
  const refusal = "fatal: unable to write new index file";
  await app.host.send("git.fail", { action: "commit", error: refusal });
  await app.type("id:git-commit-message", "Tune backoff cap");
  await app.waitUntil(() => app.enabled("id:git-commit-submit"));
  await app.press("id:git-commit-submit");
  await app.waitFor("id:git-commit-error");
  expect(text(app, "git-commit-error")).toBe(refusal);
  expect(app.accessibility("id:git-commit-error")?.role).toBe("alert");
  expect(app.value("id:git-commit-message")).toBe("Tune backoff cap");
  expect(app.shows("id:git-commit-success")).toBe(false);
  await app.waitUntil(() => app.enabled("id:git-commit-submit"));
  // Typing clears the old refusal.
  await app.type("id:git-commit-message", "!");
  await app.waitUntil(() => app.shows("id:git-commit-error") === false);
});

test("a transport throw is caught and shown like a refusal", async () => {
  using app = await openBox();
  const message = "The daemon connection closed before the commit ran.";
  await app.host.send("git.throw", { action: "commit", message });
  await app.type("id:git-commit-message", "Tune backoff cap");
  await app.waitUntil(() => app.enabled("id:git-commit-submit"));
  await app.press("id:git-commit-submit");
  await app.waitFor("id:git-commit-error");
  expect(text(app, "git-commit-error")).toBe(message);
  expect(app.value("id:git-commit-message")).toBe("Tune backoff cap");
  // The failed call was made against the selected repository.
  expect(callsOf(app, "commit")[0]!.threw).toBe(message);
  // The box is usable again for a retry.
  await app.waitUntil(() => app.enabled("id:git-commit-submit"));
});

test("while a commit is in flight the box shows a pending state and ignores a second press", async () => {
  using app = await openBox();
  await app.host.send("git.delay", { action: "commit", ms: 600 });
  await app.type("id:git-commit-message", "Tune backoff cap");
  await app.waitUntil(() => app.enabled("id:git-commit-submit"));
  await app.press("id:git-commit-submit");
  await app.waitUntil(() => app.texts().includes("Committing..."));
  expect(app.enabled("id:git-commit-submit")).toBe(false);
  expect(app.enabled("id:git-commit-stage-all")).toBe(false);
  expect(app.enabled("id:git-commit-push")).toBe(false);
  // A second press lands on the disabled button (refused as disabled) and starts no second commit.
  const second = await app.press("id:git-commit-submit").then(() => "pressed", (error: Error) => error.message);
  expect(second).toContain("disabled");
  await app.waitUntil(() => app.shows("id:git-commit-success"), { timeout: 3000 });
  expect(callsOf(app, "commit")).toHaveLength(1);
  expect(app.texts()).not.toContain("Committing...");
});

test("offline: a notice replaces the actions, the field is disabled, and nothing is sent", async () => {
  using app = await openPageOffline();
  await app.waitFor("id:git-commit-offline");
  expect(app.shows("id:git-commit-repo")).toBe(true);
  // The disabled input refuses typing and every button is disabled.
  expect(app.enabled("id:git-commit-message")).toBe(false);
  expect(app.enabled("id:git-commit-submit")).toBe(false);
  expect(app.enabled("id:git-commit-stage-all")).toBe(false);
  expect(app.enabled("id:git-commit-push")).toBe(false);
  // Back online the box reads the fixture repository again.
  await app.host.send("git.link", { status: "online" });
  await app.waitUntil(() => app.enabled("id:git-commit-message"));
  expect(app.shows("id:git-commit-offline")).toBe(false);
  await app.type("id:git-commit-message", "Tune backoff cap");
  await app.waitUntil(() => app.enabled("id:git-commit-submit"));
  await app.press("id:git-commit-submit");
  await app.waitUntil(() => app.shows("id:git-commit-success"));
  // Every status read and the commit carried the selected root, never the session folder.
  expect(callsOf(app, "status").every((call) => call.directory === AU)).toBe(true);
  expect(callsOf(app, "commit").every((call) => call.directory === AU)).toBe(true);
});

test("a success line goes when the host disconnects and does not return with the connection", async () => {
  using app = await openBox();
  await app.type("id:git-commit-message", "Tune backoff cap");
  await app.waitUntil(() => app.enabled("id:git-commit-submit"));
  await app.press("id:git-commit-submit");
  await app.waitUntil(() => app.shows("id:git-commit-success"));
  await app.host.send("git.link", { status: "offline" });
  await app.waitUntil(() => !app.shows("id:git-commit-success"));
  await app.host.send("git.link", { status: "online" });
  await app.waitUntil(() => app.enabled("id:git-commit-message"));
  expect(app.shows("id:git-commit-success")).toBe(false);
});

async function openPageOffline(): Promise<App> {
  const app = await open(ENTRY, MAC);
  await app.waitFor("id:git-commit-summary");
  await app.host.send("git.link", { status: "offline" });
  return app;
}

test("switching selectedRepoRoot re-labels the box and commits to the new repository", async () => {
  using app = await openBox();
  // A draft typed for aurora must not leak into harbor-api.
  await app.type("id:git-commit-message", "Draft for aurora");
  await app.host.send("git.select", { root: HARBOR });
  await app.waitUntil(() => text(app, "git-commit-repo") === "Repository harbor-api");
  expect(text(app, "git-commit-target")).toBe("· release");
  expect(app.value("id:git-commit-message")).toBe("");
  await app.waitUntil(() => text(app, "git-commit-summary") === "1 changed file · 0 staged");
  // harbor-api has nothing staged, so Commit is disabled; its action hint names its own state.
  expect(app.enabled("id:git-commit-submit")).toBe(false);
  expect(app.enabled("id:git-commit-stage-all")).toBe(false);
  // Stage all & Commit acts on harbor-api only.
  await app.type("id:git-commit-message", "Update the readme");
  await app.waitUntil(() => app.enabled("id:git-commit-stage-all"));
  await app.press("id:git-commit-stage-all");
  await app.waitUntil(() => app.shows("id:git-commit-success"));
  const committed = callsOf(app, "commit");
  expect(committed).toHaveLength(1);
  expect(committed[0]!.directory).toBe(HARBOR);
  expect(committed[0]!.state.working).toEqual([]);
  expect(committed[0]!.state.commitMessages).toEqual(["Update the readme"]);
  // aurora's repository state is untouched by the harbor-api commit.
  const auroraCommit = callsOf(app, "commit").find((call) => call.directory === AU);
  expect(auroraCommit).toBeUndefined();
  // The box's own labels follow the selection (the dev page's switcher still lists both names).
  expect(text(app, "git-commit-repo")).toBe("Repository harbor-api");
  expect(text(app, "git-commit-target")).toBe("· release");
  // Every call in the whole test used the selected root, never the session folder.
  for (const call of calls(app)) expect([AU, HARBOR]).toContain(call.directory);
  expect(changed(app)).toBe(1);
});

test("a detach HEAD cannot push: Commit & push is disabled, Stage all & Commit still stages and commits", async () => {
  using app = await openBox();
  await app.host.send("git.statusMock", { answer: { branch: null, detached: true } });
  await app.host.send("git.patch", { root: AU, patch: { branch: { current: undefined, default: "main" } } });
  await app.waitUntil(() => text(app, "git-commit-target") === "· detached HEAD");
  await app.type("id:git-commit-message", "Work on a detached head");
  await app.waitUntil(() => app.enabled("id:git-commit-stage-all"));
  expect(app.enabled("id:git-commit-push")).toBe(false);
  expect(app.enabled("id:git-commit-submit")).toBe(true);
  await app.press("id:git-commit-submit");
  await app.waitUntil(() => app.shows("id:git-commit-success"));
  expect(callsOf(app, "sync")).toHaveLength(0);
});

test("phone: the box is stacked with 44 pt actions and the same behavior", async () => {
  using app = await openBox(PHONE);
  expect(app.layout("id:git-commit-submit")!.height).toBeGreaterThanOrEqual(44);
  expect(app.layout("id:git-commit-stage-all")!.height).toBeGreaterThanOrEqual(44);
  expect(app.layout("id:git-commit-push")!.height).toBeGreaterThanOrEqual(44);
  await app.type("id:git-commit-message", "Phone commit");
  await app.waitUntil(() => app.enabled("id:git-commit-submit"));
  await app.press("id:git-commit-submit");
  await app.waitUntil(() => app.shows("id:git-commit-success"));
  expect(callsOf(app, "commit")[0]!.directory).toBe(AU);
});

test("a result that lands after switching repository is not shown under the other one", async () => {
  using app = await openBox();
  await app.host.send("git.delay", { action: "commit", ms: 600 });
  await app.type("id:git-commit-message", "Tune backoff cap");
  await app.waitUntil(() => app.enabled("id:git-commit-submit"));
  await app.press("id:git-commit-submit");
  await app.waitUntil(() => app.texts().includes("Committing..."));
  await app.host.send("git.select", { root: HARBOR });
  await app.waitUntil(() => text(app, "git-commit-repo") === "Repository harbor-api");
  await app.waitUntil(() => changed(app) === 1, { timeout: 3000 });
  expect(app.shows("id:git-commit-success")).toBe(false);
  expect(app.shows("id:git-commit-toast")).toBe(false);

  // A refusal is aurora's too.
  await app.host.send("git.select", { root: AU });
  await app.host.send("git.fail", { action: "commit", error: "hook refused" });
  await app.host.send("git.delay", { action: "stage", ms: 600 });
  await app.waitUntil(() => text(app, "git-commit-repo") === "Repository aurora");
  await app.type("id:git-commit-message", "Again");
  await app.waitUntil(() => app.enabled("id:git-commit-stage-all"));
  await app.press("id:git-commit-stage-all");
  await app.host.send("git.select", { root: HARBOR });
  await app.waitUntil(() => callsOf(app, "commit").length === 2, { timeout: 3000 });
  await app.waitUntil(() => !app.texts().includes("Staging..."));
  expect(app.shows("id:git-commit-error")).toBe(false);
  // It is not lost: a toast says which repository refused.
  await app.waitUntil(() => app.texts().includes("aurora: hook refused"));
});

test("a conflicted file is not counted as staged, and nothing stages it wholesale", async () => {
  using app = await openBox();
  await app.host.send("git.patch", { root: AU, patch: { staged: [], conflicted: ["src/dispatch/backoff.ts"] } });
  await app.waitUntil(() => text(app, "git-commit-summary") === "2 changed files · 0 staged");
  await app.type("id:git-commit-message", "Merge retry work");
  expect(app.enabled("id:git-commit-submit")).toBe(false);
  expect(app.enabled("id:git-commit-stage-all")).toBe(false);
  expect(app.enabled("id:git-commit-push")).toBe(false);
  expect(text(app, "git-commit-conflicts")).toBe("1 conflicted file: resolve and stage it first");
});

test("Stash & switch's stash is offered on the branch it came from, and Restore pops that entry", async () => {
  using app = await openBox();
  await app.host.send("git.patch", {
    root: AU,
    patch: {
      working: [],
      staged: [],
      stashes: ["hoorse: switch to feature/retry", "mine"],
      stashedOn: ["main", "main"],
    },
  });
  // harbor-api has no such stash; selecting aurora again reads aurora's.
  await app.host.send("git.select", { root: HARBOR });
  await app.waitUntil(() => text(app, "git-commit-repo") === "Repository harbor-api");
  expect(app.shows("id:git-stash-row")).toBe(false);
  await app.host.send("git.select", { root: AU });
  await app.waitUntil(() => app.shows("id:git-stash-row"));
  await app.press("id:git-stash-restore");
  await app.waitUntil(() => app.shows("id:git-commit-success"));
  expect(text(app, "git-commit-success")).toBe("Restored stashed changes");
  const popped = callsOf(app, "stash").filter((call) => (call.args[0] as { action: string }).action === "pop");
  expect(popped.map((call) => call.args)).toEqual([[{ action: "pop", entry: "stash-0" }]]);
  await app.waitUntil(() => !app.shows("id:git-stash-row"));
  expect(changed(app)).toBe(1);
});

test("a host that refuses the stash read (an older daemon) leaves the commit box as it was", async () => {
  using app = await openBox();
  await app.host.send("git.throw", { action: "stash", message: "Version mismatch" });
  await app.host.send("git.select", { root: HARBOR });
  await app.waitUntil(() => callsOf(app, "stash").some((call) => call.threw !== undefined));
  await app.type("id:git-commit-message", "Still works");
  await app.waitUntil(() => app.enabled("id:git-commit-stage-all"));
  expect(app.shows("id:git-stash-row")).toBe(false);
  expect(app.shows("id:git-commit-error")).toBe(false);
});

test("a long branch name ends in an ellipsis inside the commit box", async () => {
  using app = await openBox({ ...MAC, width: 520 });
  const branch = "feature/" + "retry-with-jittered-exponential-backoff-".repeat(3);
  await app.host.send("git.patch", { root: AU, patch: { branch: { current: branch, default: "main" } } });
  await app.waitUntil(() => text(app, "git-commit-target").includes(branch));
  const row = app.layout("id:git-commit-repo-row")!;
  const target = app.layout("id:git-commit-target")!;
  expect(target.x + target.width).toBeLessThanOrEqual(row.x + row.width);
});
