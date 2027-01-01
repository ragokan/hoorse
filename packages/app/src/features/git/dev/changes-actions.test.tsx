// The Changes tab's file actions beyond the happy path (changes.test.tsx has it): a refusal shows
// under the list until the next action clears it, and a confirmed discard of an untracked file says so.
// No action and nothing done outside the app sends an event, so the commit box and the history follow
// only because the tab tells them.
//   nsh test src/features/git/dev/changes-actions.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { alertShown, confirmAlerts } from "../../../testing/alerts";
import { openChanges } from "./screens";

const BACKOFF = "src/dispatch/backoff.ts";
const JITTER = "test/jitter.test.ts";
const summary = (app: App) => app.accessibility("id:git-commit-summary")?.name;
const says = (app: App, text: string) => app.waitUntil(() => summary(app) === text);

/** The wide tab with the commit box, its first file (backoff) chosen and a message typed. */
async function openBox(): Promise<App> {
  const app = await openChanges();
  await app.waitFor("id:git-stage-file");
  await says(app, "2 changed files · 0 staged");
  await app.type("id:git-commit-message", "Tune the backoff");
  expect(app.enabled("id:git-commit-submit")).toBe(false);
  return app;
}

/** The phone's list of changes, opened from the composer's pill. */
async function openPhone(): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform: "ios",
    width: 390,
    height: 844,
    storage: { "@hoorse:app/last-route": JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" }) },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.waitFor("id:composer-diff-stat-pill", { timeout: 15000 });
  await app.press("id:composer-diff-stat-pill");
  await says(app, "2 changed files · 0 staged");
  return app;
}

test("a refused stage shows the host's reason until the next action, which clears it", async () => {
  using app = await openChanges();
  await app.waitFor("id:git-stage-file");
  await app.host.send("git.fail", { key: "stage", message: "fatal: Unable to create '.git/index.lock': File exists." });
  await app.press("id:git-stage-file");
  await app.waitFor("id:git-action-error");
  expect(app.texts()).toContain("fatal: Unable to create '.git/index.lock': File exists.");
  expect(app.count("id:git-group-staged")).toBe(0);
  await app.host.send("git.fail", { key: "stage", message: null });
  await app.press("id:git-stage-file");
  await app.waitFor("id:git-group-staged");
  await app.waitUntil(() => !app.shows("id:git-action-error"));
});

test("a confirmed discard of an untracked file says it was removed", async () => {
  using app = await openChanges();
  await app.press("id:git-file-untracked-test/jitter.test.ts");
  await app.waitFor("id:git-discard-file");
  confirmAlerts(app);
  await app.press("id:git-discard-file");
  await alertShown(app);
  await app.waitFor("text:Removed test/jitter.test.ts");
});

test("the commit box follows Stage, Unstage, Stage all, Unstage all and Discard", async () => {
  using app = await openBox();
  await app.press("id:git-stage-file");
  await says(app, "2 changed files · 1 staged");
  expect(app.enabled("id:git-commit-submit")).toBe(true);
  await app.press("id:git-unstage-file");
  await says(app, "2 changed files · 0 staged");
  expect(app.enabled("id:git-commit-submit")).toBe(false);
  await app.press("id:git-stage-all-unstaged");
  await says(app, "2 changed files · 1 staged");
  await app.press("id:git-unstage-all-staged");
  await says(app, "2 changed files · 0 staged");
  await app.press(`id:git-file-untracked-${JITTER}`);
  confirmAlerts(app);
  await app.press("id:git-discard-file");
  await says(app, "1 changed file · 0 staged");
});

test("on the phone, Stage all in the list arms Commit", async () => {
  using app = await openPhone();
  await app.type("id:git-commit-message", "Tune the backoff");
  await app.press("id:git-stage-all-unstaged");
  await says(app, "2 changed files · 1 staged");
  expect(app.enabled("id:git-commit-submit")).toBe(true);
});

test("Refresh updates the commit box and the history, not the list alone", async () => {
  using app = await openBox();
  await app.host.send("git.outside", { commit: [BACKOFF] });
  await app.press("id:git-refresh");
  await says(app, "1 changed file · 0 staged");
  await app.waitFor("text:From a terminal");
});

test("choosing a file notices a commit and then an amend made in a terminal", async () => {
  using app = await openBox();
  await app.host.send("git.outside", { commit: [BACKOFF] });
  await app.press(`id:git-file-untracked-${JITTER}`);
  await app.waitUntil(() => app.count(`id:git-file-unstaged-${BACKOFF}`) === 0);
  await says(app, "1 changed file · 0 staged");
  await app.waitFor("text:From a terminal");
  // The amend leaves every file as it was: only HEAD moved.
  await app.host.send("git.outside", { amend: "Reworded in a terminal" });
  await app.press(`id:git-file-untracked-${JITTER}`);
  await app.waitFor("text:Reworded in a terminal");
});

test("the chosen file's diff does not wait for the status read", async () => {
  using app = await openBox();
  await app.host.send("git.hold-status");
  await app.press(`id:git-file-untracked-${JITTER}`);
  await app.waitUntil(() => app.accessibility("id:git-diff-path")?.name === JITTER);
  await app.waitFor("id:git-diff-list");
  await app.host.send("git.release-status");
});

test("on the phone, going back to the list notices a commit made in a terminal", async () => {
  using app = await openPhone();
  await app.press(`id:git-file-untracked-${JITTER}`);
  await app.waitFor("id:git-diff-list");
  await app.host.send("git.outside", { commit: [BACKOFF] });
  await app.press("label:Back to changed files");
  await app.waitUntil(() => app.count(`id:git-file-unstaged-${BACKOFF}`) === 0);
  await says(app, "1 changed file · 0 staged");
});
