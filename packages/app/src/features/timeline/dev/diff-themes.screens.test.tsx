// Screenshots for the left/right review of tool-call diffs on nsh's native DiffView. Hoorse has no light
// appearance (nsh.json pins dark and every app theme in tokens.ts is dark), so there is no light/dark axis:
//   - the default app theme (artifacts/diff-themes/default.png, plus a hover
//     frame over the first diff - today nothing appears on hover there),
//   - every app theme with the built-in code colors (app-theme-<theme>.png),
//   - one phone-width frame (compact.png).
//   nsh test --target macos src/features/timeline/dev/diff-themes.screens.test.tsx
// Headless runs draw nothing, so there it only checks that the page opens and the hover lands. The page and
// its fixture are unchanged by the DiffView change, so this file runs as it is before and after it; its
// waits are on the page and its labels, never on how a diff line is drawn inside the native view.
import { type App, expect, open, test } from "nsh/test";
import { DEFAULT_APPEARANCE_SETTINGS, lineHeightOf } from "../../../ui";
import { THEME_OPTIONS } from "../../../ui/tokens";
import { APP_SETTINGS_KEY } from "../../../ui/appearance/settings";
import { pngSize, readPng } from "./png";

let drawn = true;

async function shot(app: App, name: string) {
  if (!drawn) return;
  await app.wait(300);
  try {
    await app.screenshot(`artifacts/diff-themes/${name}.png`);
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

/** One frame of the fixture page; with hover, a second frame with the pointer over the first diff. */
async function frame(app: App, name: string, hover: boolean) {
  await app.waitFor("id:diff-themes-page");
  await app.waitFor("text:/Edit tool call, TypeScript/");
  await app.waitFor("text:/past the preview limit/");
  await app.waitFor("text:/end-of-fixture/");
  expect(app.count("id:tool-call-details")).toBeGreaterThan(0);
  await shot(app, name);
  if (!hover) return;
  await app.hover("id:diff-viewer >> nth=0");
  await shot(app, `${name}-hover`);
}

const channels = (color: string): [number, number, number, number] => {
  const rgba = color.match(/rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/);
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), Number(rgba[4])];
  return [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)).concat(1) as [number, number, number, number];
};

/**
 * The diff takes the theme's `diff-*` tokens, not NSH's own tints (`classes` of DiffViewer): the signs' colors (a span
 * style, so headless too), and on the pixels the rows (`diff-add-line`, `diff-remove-line` over the well: a strip past
 * the code, where a row is all fill, holds both colors) and the changed words (`diff-*-highlight` over a row). A channel
 * off by one is the compositing's rounding. A headless run draws nothing.
 */
async function expectThemeDiff(app: App, colors: Record<string, string>) {
  const sign = (text: string) => app.spanStyle(`id:diff-viewer >> text:${text} >> nth=0`).color;
  expect(sign("+")).toBe(`${colors.diffAddition}ff`);
  expect(sign("\u2212")).toBe(`${colors.diffDeletion}ff`);
  if (!drawn) return;
  let shot: Uint8Array;
  try {
    shot = await app.screenshot();
  } catch (error) {
    if (/real platform/.test(String(error))) return;
    throw error;
  }
  if (shot[25] !== 6) return;
  const scale = pngSize(shot).width / 1100;
  const image = readPng(shot, { width: Math.round(900 * scale), height: Math.round(900 * scale) });
  const well = channels(colors.surfaceWell!);
  const near = (want: number[], from = 800, tolerance = 1) => {
    let count = 0;
    for (let y = 0; y < image.height; y++) {
      for (let x = Math.round(from * scale); x < Math.round(900 * scale); x++) {
        const at = (y * image.width + x) * image.channels;
        if (want.every((value, channel) => Math.abs(image.data[at + channel]! - value) <= tolerance)) count++;
      }
    }
    return count;
  };
  const over = (base: number[], token: string) => {
    const [r, g, b, alpha] = channels(token);
    return [r, g, b].map((value, channel) => base[channel]! + (value - base[channel]!) * alpha);
  };
  for (const [name, line, word] of [["added", "diffAddLine", "diffAddHighlight"], ["removed", "diffRemoveLine", "diffRemoveHighlight"]] as const) {
    const row = over(well, colors[line]!);
    expect([name, near(row)]).not.toEqual([name, 0]);
    expect(near(row)).toBeGreaterThan(500);
    // The words sit in the code, so the whole width is looked over (two compositing steps: two off).
    expect([name, "words", near(over(row, colors[word]!), 0, 2)]).not.toEqual([name, "words", 0]);
    expect(near(over(row, colors[word]!), 0, 2)).toBeGreaterThan(100);
  }
}

test("the default app theme", async () => {
  const app = await open("./DiffThemesEntry.tsx", {
    platform: "macos",
    width: 1100,
    height: 2600,
  });
  await frame(app, "default", true);
});

for (const theme of THEME_OPTIONS) {
  test(`app theme ${theme.name} with the built-in code colors`, async () => {
    const app = await open("./DiffThemesEntry.tsx", {
      platform: "macos",
      width: 1100,
      height: 2600,
      storage: { [APP_SETTINGS_KEY]: JSON.stringify({ theme: theme.name }) },
    });
    await frame(app, `app-theme-${theme.name}`, false);
    await expectThemeDiff(app, theme.colors as unknown as Record<string, string>);
  });
}

// A patch of one hunk with no heading (`@@ -1,3 +1,4 @@`, a permission card's edit) once drew NSH's header row for it,
// blank, above its first line: it is shown as its two texts now, so the diff is its lines and the 5 above and below. A
// hunk that names its function keeps its header row. (The view's height is its rows' as the window or the headless
// runner lays them out, not an estimate.)
test("a patch's blank hunk header takes no row; a named one keeps its row", async () => {
  const app = await open("./DiffThemesEntry.tsx", { platform: "macos", width: 1100, height: 2600 });
  await app.waitFor("id:diff-themes-page");
  await app.waitFor("text:/Patch tool call, one hunk from the first line/");
  await app.wait(1200);
  const height = (nth: number) => app.layout(`id:diff-viewer >> nth=${nth}`)?.height;
  // The patch's five lines (nth 6), at the code line's pitch (the Mac's default code size) and the 5 point insets.
  const pitch = lineHeightOf(DEFAULT_APPEARANCE_SETTINGS.pointer.codeFontSize, "code");
  expect(height(6)).toBe(5 * pitch + 10);
  // The mid-file patch (nth 1): the heading's row and its six lines.
  expect(height(1)).toBe((1 + 6) * pitch + 10);
});

test("default themes at a phone width", async () => {
  const app = await open("./DiffThemesEntry.tsx", {
    platform: "macos",
    width: 390,
    height: 2400,
  });
  await app.waitFor("id:diff-themes-page");
  await app.waitFor("text:/Edit tool call, TypeScript/");
  await shot(app, "compact");
});
