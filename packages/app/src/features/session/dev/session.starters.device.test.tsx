// The empty chat's starting points on the Android phone with the keyboard up (docs/mobile.md). The keyboard
// lifts the stream, so the rows used to start under the compact header. They must start below its inset, stay above
// the composer, and still press. A device test: a headless run has no keyboard to raise.
//   scripts/device-test.sh android src/features/session/dev/session.starters.device.test.tsx
import { expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:dev/session-route";
const ROWS = ["id:empty-starter-attach", "id:empty-starter-model", "id:empty-starter-commands"];

test("the empty chat's starting points start below the header with the keyboard up, and press", async () => {
  using app = await open(ENTRY, { platform: "android", storage: { [ROUTE_KEY]: fixtureIds.untitled } });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await app.waitFor("id:empty-session-starters", { timeout: 15_000 });
  const closedY = app.layout("id:message-input-surface")!.y;
  // Focus the composer by typing nothing: the draft stays empty and the keyboard comes up.
  await app.type("id:message-input", "");
  await app.waitUntil(() => app.layout("id:message-input-surface")!.y < closedY - 100, { timeout: 10_000 });
  await app.wait(500);
  // The header inset: the compact header's measured bottom, the inset the transcript is lifted to (topOverlayInset).
  const header = app.layout("id:compact-header")!;
  const composer = app.layout("id:message-input-surface")!;
  console.log(`starters header bottom ${header.y + header.height}, composer top ${composer.y}`);
  for (const row of ROWS) {
    const box = app.layout(row)!;
    console.log(`${row} y ${box.y} bottom ${box.y + box.height}`);
    expect(box.y).toBeGreaterThanOrEqual(header.y + header.height);
    expect(box.y + box.height).toBeLessThanOrEqual(composer.y);
  }
  await app.press("id:empty-starter-model");
  // On a phone the starter opens the settings sheet (its model page is inside).
  await app.waitFor("id:agent-settings-bottom-sheet", { timeout: 15_000 });
});
