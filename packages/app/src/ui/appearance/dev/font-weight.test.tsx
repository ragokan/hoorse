// The app's weights: a text that sets no weight draws at the platform's regular weight, in the page and in the
// overlays; code at its face's weight.
//   nsh test src/ui/appearance/dev/font-weight.test.tsx
import { expect, open, test } from "nsh/test";

const ENTRY = "./WeightEntry.tsx";

for (const platform of ["macos", "ios", "android"] as const) {
  test(`${platform}: a text with no weight is 400; normal, book, medium, semibold, bold are 400, 500, 550, 600, 650`, async () => {
    const app = await open(ENTRY, { platform, width: 900, height: 700 });
    await app.waitFor("text:Plain page text");
    expect(app.spanStyle("text:Plain page text").fontWeight).toBe(400);
    expect(app.spanStyle("text:Normal text").fontWeight).toBe(400);
    expect(app.spanStyle("text:Book text").fontWeight).toBe(500);
    expect(app.spanStyle("text:Medium text").fontWeight).toBe(550);
    expect(app.spanStyle("text:Semibold text").fontWeight).toBe(600);
    expect(app.spanStyle("text:Bold text").fontWeight).toBe(650);
    app.dispose();
  });
}

test("the composer text takes the chat body's 500, except regular 400 on the Mac where AppKit smooths the input", async () => {
  for (const [platform, weight] of [["macos", 400], ["ios", 500], ["android", 500]] as const) {
    const app = await open(ENTRY, { platform, width: 900, height: 700 });
    await app.waitFor("text:Composer text");
    expect([platform, app.spanStyle("text:Composer text").fontWeight]).toEqual([platform, weight]);
    app.dispose();
  }
});

test("an input inside BookTextProvider takes the composer weight: 400 on the Mac, 500 elsewhere", async () => {
  for (const [platform, weight] of [["macos", 400], ["ios", 500], ["android", 500]] as const) {
    const app = await open(ENTRY, { platform, width: 900, height: 700 });
    await app.waitFor("text:Scoped input text");
    expect([platform, app.spanStyle("text:Scoped input text").fontWeight]).toEqual([platform, weight]);
    app.dispose();
  }
});

test("code draws at the regular 400 (SF Mono Regular on the Mac) unless a role asks for bold", async () => {
  const mac = await open(ENTRY, { platform: "macos", width: 900, height: 700 });
  await mac.waitFor("text:Mono text");
  expect(mac.spanStyle("text:Mono text").fontWeight).toBe(400);
  expect(mac.spanStyle("text:Code text").fontWeight).toBe(400);
  mac.dispose();
});

test("a role asks for bold in code (650); tracking is em of the size, in points", async () => {
  const mac = await open(ENTRY, { platform: "macos", width: 900, height: 700 });
  await mac.waitFor("text:Mono bold text");
  expect(mac.spanStyle("text:Mono bold text").fontWeight).toBe(650);
  expect(mac.spanStyle("text:Tight text").fontSize).toBe(16.5);
  const thousandths = (n: number | undefined) => Math.round((n ?? 0) * 1000);
  expect(thousandths(mac.spanStyle("text:Tight text").letterSpacing)).toBe(-165);
  // The title role on the Mac: the base step (15), 650, −0.005em.
  const title = mac.spanStyle("text:Role title");
  expect([title.fontSize, title.fontWeight]).toEqual([15, 650]);
  expect(thousandths(title.letterSpacing)).toBe(-75);
  mac.dispose();
});

test("a button's label: the Mac's 14.5 (550, the primary 650), a touch screen's 15 (its tight buttons 14)", async () => {
  for (const [platform, size, tight] of [["macos", 14.5, 14.5], ["ios", 15, 14]] as const) {
    const app = await open(ENTRY, { platform, width: 900, height: 700 });
    await app.waitFor("text:Primary label");
    const label = (text: string) => app.spanStyle(`text:${text}`);
    expect([label("Primary label").fontSize, label("Primary label").fontWeight]).toEqual([size, 650]);
    expect([label("Secondary label").fontSize, label("Secondary label").fontWeight]).toEqual([size, 550]);
    expect(label("Tight label").fontSize).toBe(tight);
    app.dispose();
  }
});

test("overlays draw at the regular weight too: popover, menu and dialog text is 400", async () => {
  const app = await open(ENTRY, { platform: "macos", width: 900, height: 700 });
  await app.waitFor("id:popover-trigger");
  await app.press("id:popover-trigger");
  await app.waitFor("text:Plain popover text");
  expect(app.spanStyle("text:Plain popover text").fontWeight).toBe(400);
  await app.keyboard.press("escape");
  await app.waitFor("text:Plain popover text", { state: "gone" });
  await app.press("id:menu-trigger");
  await app.waitFor("text:Menu entry");
  expect(app.spanStyle("text:Menu entry").fontWeight).toBe(400);
  await app.keyboard.press("escape");
  await app.waitFor("text:Menu entry", { state: "gone" });
  await app.press("id:dialog-open");
  await app.waitFor("text:Plain dialog text");
  expect(app.spanStyle("text:Plain dialog text").fontWeight).toBe(400);
  app.dispose();
});
