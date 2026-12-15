// Screenshots for the left/right review of code blocks on nsh's native highlighting. Hoorse has no light
// appearance (nsh.json pins dark and every app theme in tokens.ts is dark), so there is no light/dark axis:
//   - the default app theme (artifacts/code-themes/default.png, plus a hover
//     frame showing the copy button - hovering the button itself; hovering its text did not land on macOS),
//   - every app theme with the built-in code colors (app-theme-<theme>.png; the native palette sits on each
//     app theme's code surface, so this is the axis that can actually differ),
//   - one phone-width frame (compact.png).
//   nsh test --target macos src/features/timeline/dev/code-themes.screens.test.tsx
// Headless runs draw nothing, so there it only checks that the page opens and the hover state. The page and
// its fixture are unchanged by the highlighting change, so this file runs as it is before and after it.
import { type App, expect, open, test } from "nsh/test";
import { THEME_OPTIONS } from "../../../ui/tokens";
import { APP_SETTINGS_KEY } from "../../../ui/appearance/settings";

let drawn = true;

async function shot(app: App, name: string) {
  if (!drawn) return;
  await app.wait(300);
  try {
    await app.screenshot(`artifacts/code-themes/${name}.png`);
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

/** One frame of the fixture page; with hover, a second frame with the first block's copy button shown. */
async function frame(app: App, name: string, hover: boolean) {
  await app.waitFor("id:code-themes-page");
  await app.waitFor("text:/findneedle/");
  await app.waitFor("text:/end-of-fixture/");
  await shot(app, name);
  if (!hover) return;
  await app.hover("label:Copy code >> nth=0");
  expect(app.viewStyle("label:Copy code >> nth=0")?.effectiveOpacity).toBe(1);
  await shot(app, `${name}-hover`);
}

test("the default app theme", async () => {
  const app = await open("./CodeThemesEntry.tsx", {
    platform: "macos",
    width: 1100,
    height: 3000,
  });
  await frame(app, "default", true);
});

for (const theme of THEME_OPTIONS) {
  test(`app theme ${theme.name} with the built-in code colors`, async () => {
    const app = await open("./CodeThemesEntry.tsx", {
      platform: "macos",
      width: 1100,
      height: 3000,
      storage: { [APP_SETTINGS_KEY]: JSON.stringify({ theme: theme.name }) },
    });
    await frame(app, `app-theme-${theme.name}`, false);
  });
}

test("default themes at a phone width", async () => {
  const app = await open("./CodeThemesEntry.tsx", {
    platform: "macos",
    width: 390,
    height: 1400,
  });
  await app.waitFor("id:code-themes-page");
  await app.waitFor("text:/findneedle/");
  await shot(app, "compact");
});