// The app's weights: a text that sets no weight draws at the platform's regular weight, in the page and in the
// overlays; code at its face's weight. Text is the same built-ins on every device; the Font weight setting is the only
// offset and never touches code.
//   nsh test src/ui/appearance/dev/font-weight.test.tsx
import { expect, open, test } from "nsh/test";

const ENTRY = "./WeightEntry.tsx";

for (const [platform, regular, normal, book, medium, semibold, bold] of [
  ["macos", 350, 300, 400, 450, 500, 550],
  ["ios", 350, 300, 400, 450, 500, 550],
  ["android", 350, 300, 400, 450, 500, 550],
] as const) {
  test(`${platform}: plain page text inherits the regular ${regular}; normal, book, medium, semibold, bold are ${normal}, ${book}, ${medium}, ${semibold}, ${bold}`, async () => {
    const app = await open(ENTRY, { platform, width: 900, height: 700 });
    await app.waitFor("text:Plain page text");
    expect(app.spanStyle("text:Plain page text").fontWeight).toBe(regular);
    expect(app.spanStyle("text:Normal text").fontWeight).toBe(normal);
    expect(app.spanStyle("text:Book text").fontWeight).toBe(book);
    expect(app.spanStyle("text:Composer text").fontWeight).toBe(book);
    expect(app.spanStyle("text:Scoped input text").fontWeight).toBe(book);
    expect(app.spanStyle("text:Medium text").fontWeight).toBe(medium);
    expect(app.spanStyle("text:Semibold text").fontWeight).toBe(semibold);
    expect(app.spanStyle("text:Bold text").fontWeight).toBe(bold);
    app.dispose();
  });
}

test("the composer text takes the chat body's weight: 400 on every platform (Mac Inputs smooth like Text under auto)", async () => {
  for (const [platform, weight] of [["macos", 400], ["ios", 400], ["android", 400]] as const) {
    const app = await open(ENTRY, { platform, width: 900, height: 700 });
    await app.waitFor("text:Composer text");
    expect([platform, app.spanStyle("text:Composer text").fontWeight]).toEqual([platform, weight]);
    app.dispose();
  }
});

test("an input inside BookTextProvider takes the composer weight: 400 on every platform", async () => {
  for (const [platform, weight] of [["macos", 400], ["ios", 400], ["android", 400]] as const) {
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

test("a role asks for bold in code (600); tracking is em of the size, in points", async () => {
  const mac = await open(ENTRY, { platform: "macos", width: 900, height: 700 });
  await mac.waitFor("text:Mono bold text");
  expect(mac.spanStyle("text:Mono bold text").fontWeight).toBe(600);
  expect(mac.spanStyle("text:Tight text").fontSize).toBe(16.5);
  const thousandths = (n: number | undefined) => Math.round((n ?? 0) * 1000);
  expect(thousandths(mac.spanStyle("text:Tight text").letterSpacing)).toBe(-165);
  // The title role on the Mac: the base step (15), 550, −0.005em.
  const title = mac.spanStyle("text:Role title");
  expect([title.fontSize, title.fontWeight]).toEqual([15, 550]);
  expect(thousandths(title.letterSpacing)).toBe(-75);
  mac.dispose();
});

test("a button's label: the Mac's 14.5 (450, the primary 550), a touch screen's 15 (its tight buttons 14)", async () => {
  for (const [platform, size, tight] of [["macos", 14.5, 14.5], ["ios", 15, 14]] as const) {
    const app = await open(ENTRY, { platform, width: 900, height: 700 });
    await app.waitFor("text:Primary label");
    const label = (text: string) => app.spanStyle(`text:${text}`);
    expect([label("Primary label").fontSize, label("Primary label").fontWeight]).toEqual([size, 550]);
    expect([label("Secondary label").fontSize, label("Secondary label").fontWeight]).toEqual([size, 450]);
    expect(label("Tight label").fontSize).toBe(tight);
    app.dispose();
  }
});


for (const [platform, offset, [regular, normal, book, medium, semibold, bold]] of [
  ["macos", -100, [250, 200, 300, 350, 400, 450]],
  ["android", -100, [250, 200, 300, 350, 400, 450]],
  ["ios", -100, [250, 200, 300, 350, 400, 450]],
  ["macos", -50, [300, 250, 350, 400, 450, 500]],
  ["macos", 0, [350, 300, 400, 450, 500, 550]],
  ["macos", 50, [400, 350, 450, 500, 550, 600]],
  ["android", -50, [300, 250, 350, 400, 450, 500]],
  ["android", 0, [350, 300, 400, 450, 500, 550]],
  ["android", 50, [400, 350, 450, 500, 550, 600]],
  ["macos", 100, [450, 400, 500, 550, 600, 650]],
  ["android", 100, [450, 400, 500, 550, 600, 650]],
  ["ios", 100, [450, 400, 500, 550, 600, 650]],
] as const) {
  test(`${platform} at Font weight ${offset > 0 ? "+" : ""}${offset}: text is ${regular}/${normal}/${book}/${medium}/${semibold}/${bold}, code stays 400 and 600`, async () => {
    const app = await open(ENTRY, {
      platform,
      width: 900,
      height: 700,
      storage: { "@hoorse:app-settings": JSON.stringify({ textWeightOffset: offset }) },
    });
    await app.waitFor("text:Plain page text");
    expect(app.spanStyle("text:Plain page text").fontWeight).toBe(regular);
    expect(app.spanStyle("text:Normal text").fontWeight).toBe(normal);
    expect(app.spanStyle("text:Book text").fontWeight).toBe(book);
    expect(app.spanStyle("text:Medium text").fontWeight).toBe(medium);
    expect(app.spanStyle("text:Semibold text").fontWeight).toBe(semibold);
    expect(app.spanStyle("text:Bold text").fontWeight).toBe(bold);
    expect(app.spanStyle("text:Mono text").fontWeight).toBe(400);
    expect(app.spanStyle("text:Mono bold text").fontWeight).toBe(600);
    expect(app.spanStyle("text:Code text").fontWeight).toBe(400);
    app.dispose();
  });
}

test("overlays: plain popover and dialog text is 350; a menu entry's label is normal (300)", async () => {
  const app = await open(ENTRY, { platform: "macos", width: 900, height: 700 });
  await app.waitFor("id:popover-trigger");
  await app.press("id:popover-trigger");
  await app.waitFor("text:Plain popover text");
  expect(app.spanStyle("text:Plain popover text").fontWeight).toBe(350);
  await app.keyboard.press("escape");
  await app.waitFor("text:Plain popover text", { state: "gone" });
  await app.press("id:menu-trigger");
  await app.waitFor("text:Menu entry");
  expect(app.spanStyle("text:Menu entry").fontWeight).toBe(300);
  await app.keyboard.press("escape");
  await app.waitFor("text:Menu entry", { state: "gone" });
  await app.press("id:dialog-open");
  await app.waitFor("text:Plain dialog text");
  expect(app.spanStyle("text:Plain dialog text").fontWeight).toBe(350);
  app.dispose();
});
