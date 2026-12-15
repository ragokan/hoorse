// Screenshots for the left/right review of code and file views on nsh's native read-only Editor. Hoorse
// has no light appearance (nsh.json pins dark, and every app theme in tokens.ts is dark), so there is
// no light/dark axis:
//   - the default app theme (artifacts/file-views/default.png, plus a hover frame when the view shows
//     something on hover - the file Source view's copy button today),
//   - every app theme (app-theme-<theme>.png; the native palette sits
//     on each app theme's code surface, so this is the axis that can actually differ),
//   - one phone-width frame (compact.png).
// The page (dev/FileViewsEntry.tsx: a file Source view, read and write tool details, a shell cat)
// and its fixtures are unchanged by the Editor change, and the waits below are on ids the change
// keeps, so this file runs as it is before and after it - and on the native/code-blocks branch,
// for the "before with #1 applied" captures. The hover frame is taken only while a Copy code
// button shows, so a view that stops offering one still runs unchanged.
//   nsh test --target macos src/features/files/dev/file-views.screens.test.tsx
// Headless runs draw nothing, so there it only checks that the page opens and the hover state.
import { type App, expect, open, test } from "nsh/test";
import { THEME_OPTIONS } from "../../../ui/tokens";
import { APP_SETTINGS_KEY } from "../../../ui/appearance/settings";

let drawn = true;

async function shot(app: App, name: string) {
  if (!drawn) return;
  await app.wait(300);
  try {
    await app.screenshot("artifacts/file-views/" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

/** One frame of the fixture page; with hover, a second frame with the file view's copy button shown. */
async function frame(app: App, name: string, hover: boolean) {
  await app.waitFor("id:file-views-page");
  await app.waitFor("id:file-code-viewer");
  await app.waitFor("id:tool-read-section");
  await app.waitFor("id:tool-read-200-section");
  await app.waitFor("id:tool-write-section");
  await app.waitFor("id:tool-write-200-section");
  await app.waitFor("id:tool-shell-section");
  await app.waitUntil(() => app.count("id:tool-call-details") >= 5);
  await shot(app, name);
  if (!hover) return;
  if (!app.shows("label:Copy code")) return;
  await app.hover("label:Copy code >> nth=0");
  expect(app.viewStyle("label:Copy code >> nth=0")?.effectiveOpacity).toBe(1);
  await shot(app, name + "-hover");
}

test("the default app theme", async () => {
  const app = await open("./FileViewsEntry.tsx", {
    platform: "macos",
    width: 1100,
    height: 2300,
  });
  await frame(app, "default", true);
});

for (const theme of THEME_OPTIONS) {
  test("app theme " + theme.name, async () => {
    const app = await open("./FileViewsEntry.tsx", {
      platform: "macos",
      width: 1100,
      height: 2300,
      storage: { [APP_SETTINGS_KEY]: JSON.stringify({ theme: theme.name }) },
    });
    await frame(app, "app-theme-" + theme.name, false);
  });
}

test("default themes at a phone width", async () => {
  const app = await open("./FileViewsEntry.tsx", {
    platform: "macos",
    width: 390,
    height: 1400,
  });
  await app.waitFor("id:file-views-page");
  await app.waitFor("id:file-code-viewer");
  await shot(app, "compact");
});

test("the file view's code opens its context menu at the pointer", async () => {
  const app = await open("./FileViewsEntry.tsx", {
    platform: "macos",
    width: 1100,
    height: 2300,
  });
  await app.waitFor("id:file-code-editor");
  // Right-click a code row itself: on a real host the Editor's rows take the secondary click.
  await app.rightClick("text:export const label: string = backoff.name;");
  await app.waitFor("id:file-code-editor-menu-content");
  await app.waitFor("id:file-code-editor-menu-copy");
  // The plain ContextMenu opens at the pointer on a real host; headless draws nothing.
  await app.wait(300);
  try {
    await app.screenshot("artifacts/file-views__context-menu.png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
  }
  app.dispose();
});
