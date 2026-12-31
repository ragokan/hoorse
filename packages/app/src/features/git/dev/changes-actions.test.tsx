// The Changes tab's file actions beyond the happy path (changes.test.tsx has it): a refusal shows
// under the list until the next action clears it, and a confirmed discard of an untracked file says so.
//   nsh test src/features/git/dev/changes-actions.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { alertShown, confirmAlerts } from "../../../testing/alerts";
import { openChanges } from "./screens";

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
