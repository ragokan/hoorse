// Phone frames of the Changes tab: the sheet's file list, then the drill-in diff (one line-number column, wrapped lines, one path in the Back row).
//   scripts/device-test.sh android src/features/git/dev/changes-phone.screens.test.tsx   (frames in artifacts/mobile/android/)
// Headless runs draw nothing: there the test only walks the screens.
import { type App, expect, open, test } from "nsh/test";
import { FOLDERS } from "../../../core/fixtures";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });

async function shot(app: App, name: string): Promise<void> {
  await app.wait(500);
  try {
    await app.screenshot(`artifacts/mobile/${app.storage()["harness.platform"] ?? "headless"}/${name}.png`);
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
  }
}

test("the Changes tab, phone: the sheet list and the drill-in diff", async () => {
  using app = await open(ENTRY, { colorScheme: "dark", storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.waitFor("id:composer-diff-stat-pill");
  await app.press("id:composer-diff-stat-pill");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-list");
  await shot(app, "changes-phone-list");
  await app.press("id:git-file-unstaged-src/dispatch/backoff.ts");
  await app.waitFor("id:git-diff-list");
  await app.waitFor("id:git-drill-back");
  await shot(app, "changes-phone-diff");
  const back = app.layout("id:git-drill-back")!;
  expect(back.width).toBeGreaterThanOrEqual(43);
  expect(back.height).toBeGreaterThanOrEqual(43);
  await app.press("id:git-drill-back");
  await app.waitFor("id:git-file-list");
});
