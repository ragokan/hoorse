// Anchored popups (`anchor` on Popover / ComboboxPopover): placed against a view or a box, kept on their side
// with `flip={false}` (capped to the room there), flipped otherwise, closed by a press outside or Escape.
import { expect, open, test, type App } from "nsh/test";
import { roomOnSide, staticAnchorRect } from "../anchored-popup";

const WINDOW = { clock: {}, platform: "macos" as const, width: 800, height: 600 };
const ANCHOR = { x: 40, y: 200, width: 120, height: 24 };
const near = (a: number, b: number, slack = 1) => Math.abs(a - b) <= slack;

// Saved with `--target web` (artifacts/ui/anchored-*-web.png); a headless run draws nothing and skips them.
async function shot(app: App, name: string): Promise<void> {
  await app.wait(250);
  try {
    await app.screenshot(`artifacts/ui/anchored-${name}-web.png`);
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
  }
}

test("roomOnSide: from the anchor's edge, less the offset and the margin, inside the safe area", () => {
  const window = { width: 800, height: 600 };
  const insets = { top: 0, right: 0, bottom: 0, left: 0 };
  expect(roomOnSide(ANCHOR, "top", 5, 16, window, insets)).toBe(179);
  expect(roomOnSide(ANCHOR, "bottom", 5, 16, window, insets)).toBe(600 - 16 - 224 - 5);
  expect(roomOnSide(ANCHOR, "right", 4, 8, window, insets)).toBe(800 - 8 - 160 - 4);
  expect(roomOnSide(ANCHOR, "top", 5, 16, window, { ...insets, top: 28 })).toBe(151);
  expect(roomOnSide({ x: 0, y: 10, width: 0, height: 0 }, "top", 5, 16, window, insets)).toBe(0);
  expect(staticAnchorRect({ origin: { x: 1, y: 2 }, size: { width: 3, height: 4 } })).toEqual({ x: 1, y: 2, width: 3, height: 4 });
  expect(staticAnchorRect({ x: 5, y: 6 })).toEqual({ x: 5, y: 6, width: 0, height: 0 });
});

async function openEntry(): Promise<App> {
  const app = await open("./AnchorEntry.tsx", WINDOW);
  await app.waitFor("id:anchor-a");
  return app;
}

test("an already-open combobox mounts once inside a keyed branch and can select a row", async () => {
  using app = await openEntry();
  await app.press("id:open-keyed-popup");
  await app.waitFor("id:keyed-popup");
  expect(app.count("id:keyed-popup")).toBe(1);
  await app.press("id:keyed-option-o2");
  await app.waitFor("text:kept closed · flipping closed · box closed · chose o2");
  await app.waitUntil(() => !app.shows("id:keyed-popup"));
});

test("flip={false}: above the view anchor whatever the room, start-aligned, its height capped to the room", async () => {
  using app = await openEntry();
  const anchor = app.layout("id:anchor-a")!;
  expect(anchor).toMatchObject({ x: ANCHOR.x, y: ANCHOR.y });
  await app.press("id:anchor-a");
  await app.waitFor("id:kept-popup");
  await app.waitFor("label:Search hosts");
  const popup = app.layout("id:kept-popup")!;
  // Above the anchor, 5 pt off (the popup's border box holds the content's box: allow its 1 pt border).
  expect(popup.y + popup.height).toBeLessThanOrEqual(anchor.y - 5 + 1);
  expect(popup.y).toBeGreaterThanOrEqual(16 - 1);
  expect(popup.height).toBeLessThanOrEqual(179);
  expect(near(popup.x, anchor.x, 1.5)).toBe(true);
  expect(popup.width).toBeGreaterThanOrEqual(238);
  await shot(app, "kept-above");
  // The search took the focus; typing filters, Return chooses and closes.
  await app.type("label:Search hosts", "Option 7");
  await app.waitUntil(() => !app.shows("text:Option 8"));
  await app.keyboard.press("enter");
  await app.waitFor("text:kept closed · flipping closed · box closed · chose o7");
  await app.waitUntil(() => !app.shows("id:kept-popup"));
});

test("a press on the anchor view is not a press outside: its own handler closes it; outside and Escape close it", async () => {
  using app = await openEntry();
  await app.press("id:anchor-a");
  await app.waitFor("id:kept-popup");
  await app.press("id:anchor-a");
  await app.waitFor("text:kept closed · flipping closed · box closed · chose none");
  await app.waitUntil(() => !app.shows("id:kept-popup"));
  await app.press("id:anchor-a");
  await app.waitFor("id:kept-popup");
  await app.press("id:outside");
  await app.waitUntil(() => !app.shows("id:kept-popup"));
  await app.press("id:anchor-a");
  await app.waitFor("label:Search hosts");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:kept-popup"));
  expect(app.texts()).toContain("kept closed · flipping closed · box closed · chose none");
});

test("flip (default): room for it on neither side, it goes below (more room) capped to the room, off its anchor", async () => {
  using app = await openEntry();
  await app.press("id:open-flipping");
  await app.waitFor("id:flipping-popup");
  const anchor = app.layout("id:anchor-a")!;
  await app.waitUntil(() => app.layout("id:flipping-popup")!.y >= anchor.y + anchor.height + 5 - 1);
  const popup = app.layout("id:flipping-popup")!;
  // 600 − 16 margin − (200 + 24) − 5 offset = 355 of room below (the popup's 1 pt border inside it).
  expect(popup.y + popup.height).toBeLessThanOrEqual(600 - 16 + 1);
  expect(popup.height).toBeLessThanOrEqual(355);
  await shot(app, "flipped-below");
  expect(near(popup.x, anchor.x, 1.5)).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:flipping-popup"));
});

test("a Popover against a box in the root view: below it, start-aligned", async () => {
  using app = await openEntry();
  await app.press("id:open-box");
  await app.waitFor("id:box-popup");
  const popup = app.layout("id:box-popup")!;
  expect(popup.y).toBeGreaterThanOrEqual(130 + 4 - 1);
  expect(near(popup.x, 500, 1.5)).toBe(true);
  expect(app.shows("text:Against a box")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:box-popup"));
  expect(app.texts()).toContain("kept closed · flipping closed · box closed · chose none");
});

test("the anchored picker's search takes the focus on each opening (autoFocus alone)", async () => {
  using app = await openEntry();
  // No app.type: the key lands in the search only if the field itself has the focus, on each opening.
  for (const key of ["o", "p"]) {
    await app.press("id:anchor-a");
    await app.waitFor("label:Search hosts");
    await app.keyboard.press(key);
    await app.waitUntil(() => app.value("label:Search hosts") === key);
    expect(app.value("label:Search hosts")).toBe(key);
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:kept-popup"));
  }
});

test("a touch outside closes the popup and does nothing else; a click on a Mac goes through", async () => {
  for (const [platform, through] of [["ios", false], ["android", false], ["macos", true]] as const) {
    using app = await open("./AnchorEntry.tsx", { ...WINDOW, platform });
    await app.waitFor("id:open-box");
    await app.press("id:open-box");
    await app.waitFor("id:box-popup");
    const outside = app.layout("id:open-flipping")!;
    const position = { x: outside.x + outside.width / 2, y: outside.y + outside.height / 2 };
    if (through) await app.press("id:open-flipping");
    else await app.press("id:box-popup-backdrop", { position });
    await app.waitUntil(() => !app.shows("id:box-popup"));
    await app.wait(300);
    expect(app.shows("id:flipping-popup")).toBe(through);
    // Nothing is left over the page: its buttons work again.
    await app.press("id:open-box");
    await app.waitFor("id:box-popup");
  }
});
