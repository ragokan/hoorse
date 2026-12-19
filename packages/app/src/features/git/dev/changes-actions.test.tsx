// The Changes tab's file actions beyond the happy path (changes.test.tsx has it): a refusal shows
// under the list until the next action clears it, and a confirmed discard of an untracked file says so.
//   nsh test src/features/git/dev/changes-actions.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { alertShown, confirmAlerts } from "../../../testing/alerts";
import { FOLDERS } from "../../../core/fixtures";

const ENTRY = "./Entry.tsx";
const MAC = { platform: "macos" as const, width: 1440, height: 900 };
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
/** A saved side panel left closed, so the column (wide, two-pane) presentation is the one used. */
const CLOSED_PANEL = JSON.stringify({ version: 1, width: 780, panels: { [`local\u0000${FOLDERS.aurora}\u0000ses_fx_idle`]: { tabs: [], activeTabId: "files", previewTabId: null, open: false } } });

async function openChanges(): Promise<App> {
  const app = await open(ENTRY, { clock: {}, ...MAC, storage: { "@hoorse:app/last-route": SESSION_ROUTE, "@hoorse:app/side-panel": CLOSED_PANEL } });
  await app.waitFor("id:composer-diff-stat-pill", { timeout: 15000 });
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:git-file-list");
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
