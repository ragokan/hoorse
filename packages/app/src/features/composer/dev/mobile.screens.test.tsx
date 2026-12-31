// Real mobile rendering (the script supplies the device's viewport):
// scripts/device-test.sh ios|android src/features/composer/dev/mobile.screens.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { createShot } from "../../../testing/screenshot";

const ENTRY = "../../../../dev/MobileFixtureApp.tsx";
const ROUTE = "@hoorse:app/last-route";
const INPUT = "id:message-input";
const PLACEHOLDER = "text:Message, @files, $skills, /commands";
const PNG_PATH = "assets/images/favicon.png";

async function start(route: { kind: "new" } | { kind: "session"; sessionId: string }) {
  const app = await open(ENTRY, { storage: { [ROUTE]: JSON.stringify({ ...route, hostId: "local" }) }, colorScheme: "dark" });
  await app.waitFor(INPUT, { timeout: 10000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10000 });
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]));
  return app;
}

const shot = createShot(450, (app, name: string) => `artifacts/mobile/${app.storage()["harness.platform"]}/composer-${name}.png`);

test("native New session: placeholder, fields, draft and model picker", async () => {
  using app = await start({ kind: "new" });
  const drawer = "id:mobile-panel-agent-list";
  if (app.count(drawer) > 0) {
    // A compact cold launch opens the drawer over the composer this test captures.
    await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 1);
    await app.waitFor("id:sidebar-close");
    await app.press("id:sidebar-close");
    await app.waitUntil(() => (app.viewStyle(drawer)?.effectiveOpacity ?? 0) === 0);
  }
  expect(app.shows(PLACEHOLDER)).toBe(true);
  await shot(app, "01-new-session");
  const compact = app.shows("id:compact-header");
  await app.press("id:new-workspace-project-picker-trigger");
  await app.waitFor("id:new-workspace-project-picker-add-project");
  await shot(app, "02-project-picker");
  if (compact) await app.back();
  else await app.keyboard.press("escape");
  await app.waitFor("id:new-workspace-project-picker-add-project", { state: "gone" });

  const draft = "First line\nSecond line\nThird line in a draft";
  // A typed newline is Return, which sends on the Mac: there Shift+Return breaks the line.
  if (app.storage()["harness.platform"] === "macos") {
    const lines = draft.split("\n");
    for (const [index, line] of lines.entries()) {
      if (index > 0) await app.keyboard.press("shift+enter");
      await app.type(INPUT, line);
    }
  } else await app.type(INPUT, draft);
  expect(app.value(INPUT)).toBe(draft);
  await shot(app, "03-draft");
  if (compact) {
    await app.press("id:composer-fullscreen-enter");
    await app.waitFor("id:composer-fullscreen");
    expect(app.value(INPUT)).toBe(draft);
    await shot(app, "04-fullscreen");
    await app.press("id:composer-fullscreen-exit");
  }

  await app.press("id:combined-model-selector");
  await app.waitUntil(() => app.shows("id:model-picker") || app.shows("id:agent-controls-model-sheet"));
  await shot(app, "05-model-settings");
  if (app.shows("id:agent-controls-model-sheet")) {
    await app.press("id:agent-controls-model");
    await app.type("id:model-search-input", "sonnet");
    await app.waitFor("id:phone-model-search-results");
    await shot(app, "06-model-search");
  }
}, 120000);

test("native session: placeholder, input paste and iPad keyboard lift", async () => {
  using app = await start({ kind: "session", sessionId: "ses_fx_idle" });
  expect(app.shows(PLACEHOLDER)).toBe(true);
  await shot(app, "07-session");
  const rest = app.layout("id:message-input-surface")!;
  const header = app.layout("id:session-header");
  await app.press("id:message-input-attach-button");
  await app.waitFor("id:message-input-attach-image");
  await shot(app, "08-attachments");
  await app.back();
  await app.waitFor("id:message-input-attach-image", { state: "gone" });
  await app.paste(INPUT, { text: "A native paste" });
  await app.waitUntil(() => app.value(INPUT) === "A native paste");
  await app.paste(INPUT, { files: [PNG_PATH] });
  await app.waitFor("id:composer-image-attachment-pill");
  await shot(app, "09-pasted-image");
  if (app.storage()["harness.platform"] === "ios") {
    const lifted = app.layout("id:message-input-surface")!;
    expect(header).not.toBeNull();
    expect(rest.y + rest.height - (lifted.y + lifted.height)).toBeGreaterThan(120);
    expect(app.layout("id:session-header")?.y).toBe(header?.y);
  }
}, 120000);

test("native session: one tap on a model search result picks it (keyboard up)", async () => {
  using app = await start({ kind: "session", sessionId: "ses_fx_idle" });
  await app.press("id:combined-model-selector");
  await app.waitUntil(() => app.shows("id:agent-controls-model-sheet") || app.shows("id:model-picker"));
  if (!app.shows("id:agent-controls-model-sheet")) return; // wide window: the phone sheet does not open
  await app.press("id:agent-controls-model");
  await app.waitFor("id:phone-model-page");
  await app.type("id:model-search-input", "opus");
  await app.waitFor("id:phone-model-search-results");
  const row = "id:model-row-anthropic-claude-opus-5-5";
  await app.waitFor(row);
  // One tap while the keyboard is up must pick the result and return to the sheet's settings list.
  // Regression: the search-results scroll (on-drag) ate the tap to dismiss the keyboard instead.
  await app.press(row);
  await app.waitFor("text:Select model", { timeout: 10000 });
  await shot(app, "10-model-search-picked");
  // Same with the keyboard still up over the browse list: search, clear it, then tap a browse row once.
  await app.press("id:agent-controls-model");
  await app.waitFor("id:phone-model-page");
  await app.type("id:model-search-input", "opus");
  await app.waitFor("id:phone-model-search-results");
  await app.press("id:model-search-input-clear");
  await app.waitFor("id:compact-model-list");
  await app.waitFor(row);
  await app.press(row);
  await app.waitFor("text:Select model", { timeout: 10000 });
  await shot(app, "11-model-browse-picked");
}, 120000);
