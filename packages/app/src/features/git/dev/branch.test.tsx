// Headless tests of the branch button, the branch sheet and the dirty-branch dialog (branch-sheet.tsx,
// dialogs.tsx) over the two-repository fixture: current branch, list/search/create/switch, the
// dirty-tree Commit / Stash & switch / Cancel paths, refusals and transport throws, the sheet's
// geometry on a phone and on the wide layout, and the selected repository every call carries.
//   nsh test src/features/git/dev/branch.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { alertMessage, alertShown, alertTexts, cancelAlerts, closeAlerts, confirmAlerts } from "../../../testing/alerts";
import { CALLS_KEY, DISCARD_KEY, SWITCH_KEY } from "./TrackCEntry";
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
    branches: string[];
    commitMessages: string[];
    stashes: string[];
  };
  refused?: string;
  threw?: string;
}

const calls = (app: App) => JSON.parse(app.storage()[CALLS_KEY] ?? "[]") as RecordedCall[];
const callsOf = (app: App, method: string) => calls(app).filter((call) => call.method === method);
/** The stash calls that change something (the commit box also reads for one to restore). */
const stashChanges = (app: App) =>
  callsOf(app, "stash").filter((call) => (call.args[0] as { action: string }).action !== "find");
const text = (app: App, id: string) => app.accessibility(`id:${id}`)?.name ?? "";

async function openPage(options: object = MAC): Promise<App> {
  const app = await open(ENTRY, options);
  await app.waitFor("id:git-branch-button-label");
  await app.waitUntil(() => text(app, "git-branch-button-label") === "main");
  return app;
}

async function openSheet(app: App): Promise<void> {
  await app.press("id:git-branch-button");
  await app.waitFor("id:git-branch-sheet");
  await app.waitFor("id:git-branch-list");
  await app.waitFor("id:git-branch-row-feature/retry");
}

test("the branch button shows the selected repository's current branch; the window a sheet opens is named for the repository", async () => {
  using app = await openPage();
  expect(text(app, "git-branch-button-label")).toBe("main");
  expect(app.accessibility("id:git-branch-button")?.label).toBe("Branch main in aurora");
  expect(app.accessibility("id:git-branch-button")?.role).toBe("button");
  await openSheet(app);
  expect(app.texts()).toContain("Branches in aurora");
  expect(app.texts()).toContain("Current: main");
  // The current branch is pinned first and marked; the others follow in git's order.
  const main = app.layout("id:git-branch-row-main")!;
  const retry = app.layout("id:git-branch-row-feature/retry")!;
  const timeout = app.layout("id:git-branch-row-fix/timeout")!;
  expect(main.y).toBeLessThan(retry.y);
  expect(retry.y).toBeLessThan(timeout.y);
  expect(text(app, "git-branch-name-main")).toBe("main");
  expect(app.accessibility("id:git-branch-row-main")?.label).toBe("main, current branch");
  expect(app.accessibility("role:option[main]")?.disabled).toBe(true);
  expect(text(app, "git-branch-row-feature/retry")).toBe("feature/retry");
  expect(app.enabled("id:git-branch-row-feature/retry")).toBe(true);
  // The sheet's list is NSH's List over the plain branch array, with one cell per branch.
  expect(app.count("id:git-branch-list")).toBe(1);
  expect(app.count("id:git-branch-row-feature/retry")).toBe(1);
  expect(app.count("id:git-branch-row-fix/timeout")).toBe(1);
  // Every call in the sheet (including the button's own read) used the selected root.
  for (const call of calls(app)) expect(call.directory).toBe(AU);
});

test("search filters the other branches while the current branch stays pinned; a query with no match says so", async () => {
  using app = await openPage();
  await openSheet(app);
  await app.type("label:Search branches", "fix");
  await app.waitUntil(() => app.shows("id:git-branch-row-feature/retry") === false);
  // The current branch always stays, the match shows, the non-match is gone.
  expect(app.shows("id:git-branch-row-main")).toBe(true);
  expect(app.shows("id:git-branch-row-fix/timeout")).toBe(true);
  expect(app.shows("id:git-branch-row-feature/retry")).toBe(false);
  await app.clear("label:Search branches");
  await app.type("label:Search branches", "zzz");
  await app.waitUntil(() => app.shows("id:git-branch-empty"));
  expect(text(app, "git-branch-empty")).toBe("No other branches match your search.");
  // The current branch is still pinned and checked so the user can see where they are.
  expect(app.shows("id:git-branch-row-main")).toBe(true);
  await app.clear("label:Search branches");
  await app.waitUntil(() => app.shows("id:git-branch-row-feature/retry"));
  expect(app.shows("id:git-branch-empty")).toBe(false);
  // Search is local: no branch was requested again for a query.
  expect(callsOf(app, "checkoutBranch")).toHaveLength(0);
});

test("switching to a clean branch switches and closes; the dirty branch instead asks first", async () => {
  using app = await openPage();
  // Make the tree clean: the fixture then switches without a dirty refusal.
  await app.host.send("git.patch", { root: AU, patch: { staged: [], working: [] } });
  await app.waitUntil(() => app.texts().includes("Stage all & Commit") === false || app.shows("id:git-commit-summary") === false);
  await openSheet(app);
  await app.press("id:git-branch-row-feature/retry");
  await app.waitUntil(() => !app.shows("id:git-branch-sheet"));
  expect(callsOf(app, "checkoutBranch")).toHaveLength(1);
  expect(callsOf(app, "checkoutBranch")[0]!.directory).toBe(AU);
  expect(callsOf(app, "checkoutBranch")[0]!.args).toEqual([{ branch: "feature/retry" }]);
  expect(app.shows("id:git-dirty-dialog")).toBe(false);
  // The button label and the target follow the new branch; a success toast confirms it.
  await app.waitUntil(() => text(app, "git-branch-button-label") === "feature/retry");
  expect(app.texts()).toContain("Switched to feature/retry");
  expect(app.shows("id:git-branch-toast")).toBe(true);
  // Every call used the selected root, never the session folder.
  for (const call of calls(app)) expect(call.directory).toBe(AU);
});

test("keys: the sheet opens with the search focused, Down moves the highlight past the current branch, Return switches", async () => {
  using app = await openPage();
  await app.host.send("git.patch", { root: AU, patch: { staged: [], working: [] } });
  await app.waitUntil(() => app.shows("id:git-commit-summary") === false);
  await openSheet(app);
  // The first enabled row is highlighted (main is the current branch); Down moves to the next one.
  await app.keyboard.press("down");
  await app.keyboard.press("return");
  await app.waitUntil(() => !app.shows("id:git-branch-sheet"));
  expect(callsOf(app, "checkoutBranch")).toHaveLength(1);
  expect(callsOf(app, "checkoutBranch")[0]!.args).toEqual([{ branch: "fix/timeout" }]);
  await app.waitUntil(() => text(app, "git-branch-button-label") === "fix/timeout");
});

test("keys: a search then Return switches to the first match; Escape closes the sheet without switching", async () => {
  using app = await openPage();
  await app.host.send("git.patch", { root: AU, patch: { staged: [], working: [] } });
  await app.waitUntil(() => app.shows("id:git-commit-summary") === false);
  await openSheet(app);
  await app.type("label:Search branches", "fix");
  await app.waitUntil(() => app.shows("id:git-branch-row-feature/retry") === false);
  await app.keyboard.press("return");
  await app.waitUntil(() => !app.shows("id:git-branch-sheet"));
  expect(callsOf(app, "checkoutBranch")[0]!.args).toEqual([{ branch: "fix/timeout" }]);
  await app.waitUntil(() => text(app, "git-branch-button-label") === "fix/timeout");
  await openSheet(app);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:git-branch-sheet"));
  expect(callsOf(app, "checkoutBranch")).toHaveLength(1);
});

test("a dirty switch opens the dirty-branch dialog naming the repository and branch, and Cancel closes it without touching anything", async () => {
  using app = await openPage();
  await openSheet(app);
  await app.press("id:git-branch-row-feature/retry");
  await app.waitFor("id:git-dirty-dialog");
  // The dialog explains why and shows the daemon's refusal text plainly.
  expect(text(app, "git-dirty-body")).toBe(
    "Switching to feature/retry in aurora would overwrite uncommitted changes. Commit them first, or stash them and switch.",
  );
  expect(text(app, "git-dirty-reason")).toBe("Uncommitted changes would be overwritten. Commit them or stash them first.");
  expect(app.texts()).toContain("Commit & switch");
  expect(app.texts()).toContain("Stash & switch");
  expect(app.texts()).toContain("Cancel");
  await app.press("id:git-dirty-cancel");
  await app.waitUntil(() => !app.shows("id:git-dirty-dialog"));
  // The sheet is still open on the branch list, nothing was staged, stashed, committed or switched.
  expect(app.shows("id:git-branch-sheet")).toBe(true);
  expect(app.shows("id:git-branch-error")).toBe(false);
  expect(stashChanges(app)).toHaveLength(0);
  expect(callsOf(app, "commit")).toHaveLength(0);
  expect(callsOf(app, "checkoutBranch")).toHaveLength(1);
  expect(calls(app).every((call) => call.state.branch === "main")).toBe(true);
  // The row is usable again: the pending flag was cleared.
  expect(app.enabled("id:git-branch-row-feature/retry")).toBe(true);
  expect(app.enabled("id:git-branch-row-fix/timeout")).toBe(true);
});

test("Stash & switch stashes everything with a branch-named message, then retries the checkout", async () => {
  using app = await openPage();
  await openSheet(app);
  await app.press("id:git-branch-row-feature/retry");
  await app.waitFor("id:git-dirty-dialog");
  await app.press("id:git-dirty-stash");
  await app.waitUntil(() => !app.shows("id:git-dirty-dialog") && !app.shows("id:git-branch-sheet"));
  const stashed = stashChanges(app);
  expect(stashed).toHaveLength(1);
  expect(stashed[0]!.directory).toBe(AU);
  expect(stashed[0]!.args).toEqual([{ action: "push", message: "hoorse: switch to feature/retry" }]);
  expect(stashed[0]!.state.stashes).toEqual(["hoorse: switch to feature/retry"]);
  expect(stashed[0]!.state.working).toEqual([]);
  // The second checkout succeeded on the now-clean tree.
  const checkouts = callsOf(app, "checkoutBranch");
  expect(checkouts).toHaveLength(2);
  expect(checkouts.every((call) => call.directory === AU)).toBe(true);
  expect(checkouts[1]!.state.branch).toBe("feature/retry");
  await app.waitUntil(() => text(app, "git-branch-button-label") === "feature/retry");
  expect(app.texts()).toContain("Stashed changes and switched to feature/retry");
  // The branch landed clean: the previous branch became switchable.
  expect(checkouts[1]!.state.branches).toContain("main");
});

test("Commit & switch asks for a message, validates it, commits every change, then retries the checkout", async () => {
  using app = await openPage();
  await openSheet(app);
  await app.press("id:git-branch-row-feature/retry");
  await app.waitFor("id:git-dirty-dialog");
  await app.press("id:git-dirty-commit");
  await app.waitFor("id:git-dirty-message");
  expect(text(app, "git-dirty-commit-body")).toBe(
    "Stages and commits every change in aurora, then switches to feature/retry.",
  );
  // Empty or whitespace-only message: refused inline, no call made.
  await app.press("id:git-dirty-commit-submit");
  await app.waitFor("id:git-dirty-error");
  expect(text(app, "git-dirty-error")).toBe("A commit message is required.");
  expect(callsOf(app, "commit")).toHaveLength(0);
  await app.type("id:git-dirty-message", "   ");
  await app.press("id:git-dirty-commit-submit");
  await app.waitFor("id:git-dirty-error");
  expect(callsOf(app, "stage")).toHaveLength(0);
  // Cancel in the message step goes back to the sheet without switching.
  await app.press("id:git-dirty-commit-cancel");
  await app.waitUntil(() => !app.shows("id:git-dirty-dialog"));
  expect(app.shows("id:git-branch-sheet")).toBe(true);
  expect(callsOf(app, "commit")).toHaveLength(0);
  // Ask again and type a real message.
  await app.press("id:git-branch-row-feature/retry");
  await app.waitFor("id:git-dirty-dialog");
  await app.press("id:git-dirty-commit");
  await app.waitFor("id:git-dirty-message");
  await app.type("id:git-dirty-message", "  Save retry work  ");
  await app.press("id:git-dirty-commit-submit");
  await app.waitUntil(() => !app.shows("id:git-dirty-dialog") && !app.shows("id:git-branch-sheet"));
  const staged = callsOf(app, "stage");
  expect(staged).toHaveLength(1);
  expect(staged[0]!.directory).toBe(AU);
  expect(staged[0]!.args).toEqual([{ all: true }]);
  expect(staged[0]!.state.staged).toEqual(["src/dispatch/backoff.ts", "test/jitter.test.ts"]);
  const committed = callsOf(app, "commit");
  expect(committed).toHaveLength(1);
  expect(committed[0]!.directory).toBe(AU);
  expect(committed[0]!.args).toEqual([{ message: "Save retry work" }]);
  expect(committed[0]!.state.commitMessages).toEqual(["Save retry work"]);
  const checkouts = callsOf(app, "checkoutBranch");
  expect(checkouts).toHaveLength(3);
  expect(checkouts[2]!.state.branch).toBe("feature/retry");
  await app.waitUntil(() => text(app, "git-branch-button-label") === "feature/retry");
  expect(app.texts()).toContain("Committed and switched to feature/retry");
  // Every call carried the selected repo root.
  for (const call of calls(app)) expect(call.directory).toBe(AU);
});

test("a stash, stage or commit refusal in the dirty dialog is shown inline and keeps the sheet open", async () => {
  for (const [action, error, press] of [
    ["stash", "fatal: cannot lock ref 'refs/stash'", "id:git-dirty-stash"],
    ["stage", "fatal: Unable to create '.git/index.lock': File exists.", "id:git-dirty-commit-submit"],
    ["commit", "Author identity unknown", "id:git-dirty-commit-submit"],
  ] as const) {
    using app = await openPage();
    await openSheet(app);
    await app.press("id:git-branch-row-feature/retry");
    await app.waitFor("id:git-dirty-dialog");
    if (action !== "stash") {
      await app.press("id:git-dirty-commit");
      await app.waitFor("id:git-dirty-message");
      await app.type("id:git-dirty-message", "Save retry work");
    }
    await app.host.send("git.fail", { action, error });
    await app.press(press);
    await app.waitFor("id:git-branch-error");
    expect(text(app, "git-branch-error")).toBe(error);
    expect(app.shows("id:git-branch-sheet")).toBe(true);
    expect(app.shows("id:git-branch-row-feature/retry")).toBe(true);
    // No second checkout happened: the switch stopped at the refusal.
    expect(callsOf(app, "checkoutBranch")).toHaveLength(1);
    await app.waitUntil(() => app.enabled("id:git-branch-row-feature/retry"));
  }
});

test("a plain checkout refusal (not dirty) is shown with the daemon's text and offers no dirty dialog", async () => {
  using app = await openPage();
  await openSheet(app);
  await app.host.send("git.fail", { action: "checkoutBranch", error: "Branch feature/retry was not found." });
  await app.press("id:git-branch-row-feature/retry");
  await app.waitFor("id:git-branch-error");
  expect(text(app, "git-branch-error")).toBe("Branch feature/retry was not found.");
  expect(app.accessibility("id:git-branch-error")?.role).toBe("alert");
  expect(app.shows("id:git-dirty-dialog")).toBe(false);
  expect(app.shows("id:git-branch-sheet")).toBe(true);
  await app.waitUntil(() => app.enabled("id:git-branch-row-feature/retry"));
});

test("a transport throw during checkout is caught and shown; the sheet stays usable", async () => {
  using app = await openPage();
  await openSheet(app);
  const message = "The host refused the connection.";
  await app.host.send("git.throw", { action: "checkoutBranch", message });
  await app.press("id:git-branch-row-feature/retry");
  await app.waitFor("id:git-branch-error");
  expect(text(app, "git-branch-error")).toBe(message);
  expect(callsOf(app, "checkoutBranch")[0]!.threw).toBe(message);
  expect(app.shows("id:git-dirty-dialog")).toBe(false);
  await app.waitUntil(() => app.enabled("id:git-branch-row-feature/retry"));
});

test("while a switch is in flight the rows are disabled and the sheet cannot be dismissed", async () => {
  using app = await openPage();
  await openSheet(app);
  await app.host.send("git.delay", { action: "checkoutBranch", ms: 600 });
  await app.press("id:git-branch-row-feature/retry");
  await app.waitUntil(() => app.texts().includes("Switching..."));
  expect(app.enabled("id:git-branch-row-fix/timeout")).toBe(false);
  expect(app.enabled("id:git-branch-close")).toBe(false);
  expect(app.enabled("id:git-branch-create")).toBe(false);
  // Escape is ignored while a switch is in flight.
  await app.keyboard.press("escape");
  await app.wait(50);
  expect(app.shows("id:git-branch-sheet")).toBe(true);
  // The delayed checkout fails with the dirty refusal and opens the dialog, from which Cancel returns.
  await app.waitFor("id:git-dirty-dialog");
  await app.press("id:git-dirty-cancel");
  await app.waitUntil(() => app.texts().includes("Switching...") === false);
  expect(app.enabled("id:git-branch-row-fix/timeout")).toBe(true);
});

test("Create new branch: validation, existing-name refusal, and a successful create & switch from the current branch", async () => {
  using app = await openPage();
  // A clean tree so the create succeeds without a dirty refusal.
  await app.host.send("git.patch", { root: AU, patch: { staged: [], working: [] } });
  await openSheet(app);
  await app.press("id:git-branch-create");
  await app.waitFor("id:git-branch-create-input");
  // Prefilled from the current branch.
  expect(app.value("id:git-branch-create-input")).toBe("main");
  // Invalid names: disabled submit with the problem shown under the field.
  for (const [bad, problem] of [
    ["bad name", "Branch names cannot contain spaces"],
    ["-dash", "Branch names cannot start with a dash"],
    ["a..b", "Branch names cannot contain .."],
    ["a/", "Branch names cannot start or end with a slash, or contain an empty path segment"],
    ["a.lock", "A branch name's part cannot end with .lock"],
    ["a@{b", "Branch names cannot contain @{"],
  ] as const) {
    await app.clear("id:git-branch-create-input");
    await app.type("id:git-branch-create-input", bad);
    await app.waitUntil(() => text(app, "git-branch-create-problem") === problem);
    expect(app.enabled("id:git-branch-create-submit")).toBe(false);
  }
  // An existing branch name is refused before any request.
  await app.clear("id:git-branch-create-input");
  await app.type("id:git-branch-create-input", "feature/retry");
  await app.waitFor("id:git-branch-create-submit");
  // The client-side validator accepts this name, so the press reports the existing branch.
  expect(app.enabled("id:git-branch-create-submit")).toBe(true);
  await app.press("id:git-branch-create-submit");
  await app.waitFor("id:git-branch-error");
  expect(text(app, "git-branch-error")).toBe("Branch feature/retry already exists.");
  expect(callsOf(app, "checkoutBranch")).toHaveLength(0);
  // Cancel returns to the list with the search field.
  await app.press("id:git-branch-create-cancel");
  await app.waitFor("id:git-branch-list");
  expect(app.shows("label:Search branches")).toBe(true);
  // Create a new branch for real.
  await app.press("id:git-branch-create");
  await app.waitFor("id:git-branch-create-input");
  await app.clear("id:git-branch-create-input");
  await app.type("id:git-branch-create-input", "feature/jitter-wave");
  await app.waitUntil(() => app.enabled("id:git-branch-create-submit"));
  await app.press("id:git-branch-create-submit");
  await app.waitUntil(() => !app.shows("id:git-branch-sheet"));
  const created = callsOf(app, "checkoutBranch");
  expect(created).toHaveLength(1);
  expect(created[0]!.directory).toBe(AU);
  expect(created[0]!.args).toEqual([{ branch: "feature/jitter-wave", create: true }]);
  expect(created[0]!.state.branch).toBe("feature/jitter-wave");
  await app.waitUntil(() => text(app, "git-branch-button-label") === "feature/jitter-wave");
  expect(app.texts()).toContain("Switched to feature/jitter-wave");
});

test("offline: the branch button stays put, the sheet explains the host is disconnected and its actions are disabled", async () => {
  using app = await openPage();
  await app.host.send("git.link", { status: "offline" });
  await app.waitUntil(() => text(app, "git-branch-button-label") === "Branch");
  await app.press("id:git-branch-button");
  await app.waitFor("id:git-branch-offline");
  expect(app.texts()).toContain("Host is not connected");
  expect(app.enabled("id:git-branch-create")).toBe(false);
  expect(app.shows("id:git-branch-row-main")).toBe(false);
  await app.press("id:git-branch-close");
  await app.waitUntil(() => !app.shows("id:git-branch-sheet"));
  // Back online reads the repository again.
  await app.host.send("git.link", { status: "online" });
  await app.waitUntil(() => text(app, "git-branch-button-label") === "main");
});

test("a failed branch read shows its error with Retry, and Retry re-reads the list", async () => {
  using app = await openPage();
  await app.host.send("git.fail", { action: "branches", error: "fatal: unable to read HEAD" });
  await app.press("id:git-branch-button");
  await app.waitFor("id:git-branch-error-state");
  expect(text(app, "git-branch-error-state")).toBe("fatal: unable to read HEAD");
  expect(app.shows("id:git-branch-row-main")).toBe(false);
  // Retry succeeds against the fixture repository.
  await app.press("id:git-branch-retry");
  await app.waitFor("id:git-branch-list");
  expect(app.shows("id:git-branch-error-state")).toBe(false);
  await app.waitFor("id:git-branch-row-feature/retry");
  expect(app.shows("id:git-branch-row-main")).toBe(true);
});

test("an empty branch list says so instead of an empty sheet", async () => {
  using app = await openPage();
  await openSheet(app);
  await app.host.send("git.patch", { root: AU, patch: { branch: { current: undefined, default: "main" }, branches: [] } });
  await app.waitUntil(() => app.shows("id:git-branch-empty"));
  expect(text(app, "git-branch-empty")).toBe("No branches in this repository yet.");
  expect(app.shows("id:git-branch-row-main")).toBe(false);
});

test("switching the selected repository re-reads the sheet's repository: harbor-api's release branch and its own branches", async () => {
  using app = await openPage();
  await openSheet(app);
  expect(app.texts()).toContain("Branches in aurora");
  // Track B changing the selection (the dev page's switcher) while the sheet stays mounted.
  const before = calls(app).length;
  await app.host.send("git.select", { root: HARBOR });
  await app.waitUntil(() => app.texts().includes("Branches in harbor-api"));
  await app.waitUntil(() => app.shows("id:git-branch-row-main"));
  expect(app.shows("id:git-branch-row-release")).toBe(true);
  expect(app.shows("id:git-branch-row-feature/retry")).toBe(false);
  expect(app.texts()).toContain("Current: release");
  expect(app.accessibility("role:option[release]")?.disabled).toBe(true);
  // Switching in harbor-api acts on harbor-api (release has no upstream and one uncommitted file).
  await app.press("id:git-branch-row-main");
  await app.waitFor("id:git-dirty-dialog");
  expect(text(app, "git-dirty-body")).toContain("Switching to main in harbor-api");
  await app.press("id:git-dirty-stash");
  await app.waitUntil(() => !app.shows("id:git-dirty-dialog") && !app.shows("id:git-branch-sheet"));
  const checkouts = callsOf(app, "checkoutBranch");
  expect(checkouts.map((call) => call.directory)).toEqual([HARBOR, HARBOR]);
  expect(checkouts[1]!.state.branch).toBe("main");
  const stashed = stashChanges(app);
  expect(stashed).toHaveLength(1);
  expect(stashed[0]!.directory).toBe(HARBOR);
  expect(stashed[0]!.args).toEqual([{ action: "push", message: "hoorse: switch to main" }]);
  // Every call since the selection changed acted on harbor-api, never aurora or the session folder.
  expect(calls(app).slice(before).every((call) => call.directory === HARBOR)).toBe(true);
  await app.waitUntil(() => text(app, "git-branch-button-label") === "main");
});

test("phone: the branch sheet is a bottom sheet and its rows and trigger are 44 pt touch targets", async () => {
  using app = await openPage(PHONE);
  const trigger = app.layout("id:git-branch-button")!;
  expect(trigger.height).toBeGreaterThanOrEqual(44);
  await openSheet(app);
  // The sheet is a bottom sheet: full width, anchored to the bottom of the window, not a centred card.
  const sheet = app.layout("id:git-branch-sheet")!;
  expect(sheet.width).toBe(PHONE.width);
  expect(sheet.y).toBeGreaterThan(0);
  expect(sheet.height).toBeGreaterThan(300);
  expect(sheet.y + sheet.height).toBeLessThanOrEqual(PHONE.height);
  const row = app.layout("id:git-branch-row-feature/retry")!;
  expect(row.x).toBe(0);
  expect(row.width).toBe(PHONE.width);
  expect(row.height).toBeGreaterThanOrEqual(44);
  expect(app.layout("id:git-branch-row-main")!.height).toBeGreaterThanOrEqual(44);
  expect(app.layout("id:git-branch-close")!.height).toBeGreaterThanOrEqual(44);
  expect(app.layout("id:git-branch-create")!.height).toBeGreaterThanOrEqual(44);
});

test("wide window: the branch sheet is a centred card, not a full-width sheet", async () => {
  using app = await openPage(MAC);
  await openSheet(app);
  // The rows sit inside the Dialog's card: at most 520 pt wide and centred in the window.
  const row = app.layout("id:git-branch-row-feature/retry")!;
  expect(row.width).toBeLessThanOrEqual(520);
  expect(row.x).toBeGreaterThan(0);
  expect(Math.abs(row.x + row.width / 2 - MAC.width / 2)).toBeLessThanOrEqual(2);
  // The card is a column of rows, not the phone's full-width bottom sheet.
  expect(app.layout("id:git-branch-row-main")!.x).toBe(row.x);
  expect(app.layout("id:git-branch-row-feature/retry")!.height).toBeLessThan(44);
});

test("Track C's registered gitDialogs(): discard confirmation names the paths, confirms only explicitly, and the dirty switch maps every choice", async () => {
  using app = await openPage();
  // Discard: untracked file warns that it will be removed from disk; Cancel resolves false.
  cancelAlerts(app);
  await app.host.send("git.discard", { root: AU, paths: ["test/jitter.test.ts"], untracked: true });
  await alertShown(app);
  expect(alertMessage(app)).toBe(
    "Discard changes to test/jitter.test.ts? This untracked file will be removed from disk. This cannot be undone.",
  );
  expect(alertTexts(app)).toContain("Discard changes?");
  await app.waitUntil(() => app.storage()[DISCARD_KEY] === "false");
  // Several files are listed; Discard resolves true with the destructive button.
  confirmAlerts(app);
  await app.host.send("git.discard", { root: AU, paths: ["a.ts", "b.ts", "c.ts"], untracked: false });
  await alertShown(app);
  expect(alertMessage(app)).toBe("Discard changes to a.ts, b.ts, c.ts? This cannot be undone.");
  await app.waitUntil(() => app.storage()[DISCARD_KEY] === "true");
  // Closing the alert without a button (Escape) cancels a discard.
  closeAlerts(app);
  await app.host.send("git.discard", { root: AU, paths: ["a.ts"], untracked: false });
  await alertShown(app);
  await app.waitUntil(() => app.storage()[DISCARD_KEY] === "false");
  // Dirty switch: Cancel, Stash & switch and Commit & switch all resolve from the registered dialog.
  await app.host.send("git.dirtySwitch", { root: AU, branch: "feature/retry" });
  await app.waitFor("id:git-dirty-dialog");
  expect(text(app, "git-dirty-body")).toContain("in aurora");
  await app.press("id:git-dirty-cancel");
  await app.waitUntil(() => app.storage()[SWITCH_KEY] === "cancel");
  await app.host.send("git.dirtySwitch", { root: AU, branch: "feature/retry" });
  await app.waitFor("id:git-dirty-dialog");
  await app.press("id:git-dirty-stash");
  await app.waitUntil(() => app.storage()[SWITCH_KEY] === "stash");
  await app.host.send("git.dirtySwitch", { root: AU, branch: "feature/retry" });
  await app.waitFor("id:git-dirty-dialog");
  await app.press("id:git-dirty-commit");
  await app.waitFor("id:git-dirty-message");
  await app.type("id:git-dirty-message", "Save retry work");
  await app.press("id:git-dirty-commit-submit");
  await app.waitUntil(() => app.storage()[SWITCH_KEY] === "commit");
  expect(app.shows("id:git-dirty-dialog")).toBe(false);
  // The registered dialogs made no git call themselves: Track B decides what to run.
  expect(stashChanges(app)).toHaveLength(0);
  expect(callsOf(app, "commit")).toHaveLength(0);
});
