// Screens of the Work card's Attention row hover: at rest and hovered, in the column (Standard 240 and Narrow 200),
// the popover, the side-panel tab and the phone sheet. Saved to artifacts/need-hover/.
//   nsh test --target web src/features/work/dev/need-hover.screens.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { readPng } from "../../timeline/dev/png";
import { createShot } from "../../../testing/screenshot";

const KEY = "@hoorse:dev/work-card";
const NEED = "id:work-need-needs_user:ses_fx_work_card:need_fx_slug";

async function frame(variant: string, width: number, height: number, cardWidth?: number): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width,
    height,
    reducedMotion: true,
    storage: { [KEY]: JSON.stringify({ session: "card", variant, ...(cardWidth === undefined ? {} : { width: cardWidth }) }) },
  });
  await app.waitFor("id:work-card", { timeout: 20_000 });
  await app.waitFor(NEED);
  await app.wait(300);
  return app;
}

const shot = createShot(0, (_app, name: string) => "artifacts/need-hover/" + name + ".png");

test("column Standard: rest and hovered", async () => {
  using app = await frame("column", 1280, 720);
  await shot(app, "column-rest");
  await app.hover(NEED);
  await app.wait(80);
  await shot(app, "column-hover");
});

test("column Narrow 200: rest and hovered", async () => {
  using app = await frame("column", 1280, 720, 200);
  await shot(app, "column-narrow-rest");
  await app.hover(NEED);
  await app.wait(80);
  await shot(app, "column-narrow-hover");
});

test("popover: rest and hovered", async () => {
  using app = await frame("popover", 1200, 720);
  await shot(app, "popover-rest");
  await app.hover(NEED);
  await app.wait(80);
  await shot(app, "popover-hover");
});

test("tab: rest and hovered", async () => {
  using app = await frame("tab", 1280, 720);
  await shot(app, "tab-rest");
  await app.hover(NEED);
  await app.wait(80);
  await shot(app, "tab-hover");
});

test("sheet: rest", async () => {
  using app = await frame("sheet", 390, 844);
  await shot(app, "sheet-rest");
});

// On hover the solid part of the plate covers the text: no glyph pixel appears inside it (the 24 pt fade left of it
// is allowed). The plate's colour matches the hovered row's background, sampled at the row's left padding.
test("column Standard: the hover plate hides every text glyph in its solid area", async () => {
  using app = await frame("column", 1280, 720);
  await app.hover(NEED);
  await app.wait(80);
  const row = app.layout(NEED)!;
  const answer = app.layout("id:work-need-answer-need_fx_slug")!;
  const dismiss = app.layout("id:work-need-dismiss-need_fx_slug")!;
  const plate = app.layout("id:work-need-plate-need_fx_slug")!;
  const png = await app.screenshot("artifacts/need-hover/hover-plate.png");
  const pixels = readPng(png);
  const scale = pixels.width / 1280;
  const px = (v: number) => Math.round(v * scale);
  const at = (x: number, y: number) => {
    const i = (y * pixels.width + x) * pixels.channels;
    return [pixels.data[i]!, pixels.data[i + 1]!, pixels.data[i + 2]!] as const;
  };
  const bg = at(px(row.x + 4), px(row.y + row.height / 2));
  const solidLeft = plate.x + plate.width * 0.2;
  const onButton = (x: number, y: number) => {
    for (const rect of [answer, dismiss]) {
      if (x >= rect.x - 1 && x <= rect.x + rect.width + 1 && y >= rect.y - 1 && y <= rect.y + rect.height + 1) return true;
    }
    return false;
  };
  let checked = 0;
  let stray = 0;
  const x0 = px(Math.max(solidLeft + 1, row.x + 2));
  const x1 = px(row.x + row.width - 10);
  const y0 = px(row.y + 2);
  const y1 = px(row.y + row.height - 2);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (onButton(x / scale, y / scale)) continue;
      checked++;
      const [r, g, b] = at(x, y);
      if (Math.abs(r - bg[0]) > 2 || Math.abs(g - bg[1]) > 2 || Math.abs(b - bg[2]) > 2) stray++;
    }
  }
  expect(checked).toBeGreaterThan(20);
  expect(stray).toBe(0);
});
