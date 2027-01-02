// Parity guards for the combobox (combobox-popover.tsx is back on Scroll+Each exactly as at
// 2dbbc5e): the keyboard still reveals the last row, the popup/dialog heights stay as measured,
// and anchored/triggered popups with only minWidth size to their widest row (486/627pt), not
// to the bound. Headless over ComboboxListEntry.tsx:
//   nsh test src/ui/controls/dev/combobox-list.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./ComboboxListEntry.tsx";
const WINDOW = { clock: {}, platform: "macos" as const, width: 800, height: 600 };
const MODE_KEY = "@hoorse:dev/combobox-list-mode";
const optId = (n: number) => `id:combo-option-m${n}`;
// Command's search field takes no test id: found by its label.
const POPUP_SEARCH = "label:Search models";

async function openPicker(app: App) {
  await app.press("id:combo-trigger");
  await app.waitFor(POPUP_SEARCH);
  await app.waitFor(optId(1));
}

test("the keyboard reveals the last of 300 options", async () => {
  using app = await open(ENTRY, WINDOW);
  await openPicker(app);
  await app.keyboard.press("up");
  await app.wait(400);
  console.log(`COMBO_LIST after-up row300=${JSON.stringify(app.layout(optId(300)))} popup=${JSON.stringify(app.layout("id:combo-list-popup"))} shows300=${app.shows(optId(300))}`);
  await app.waitUntil(() => {
    const row = app.layout(optId(300));
    const popup = app.layout("id:combo-list-popup");
    return !!row && !!popup && row.y >= popup.y && row.y + row.height <= popup.y + popup.height + 2;
  });
  console.log(`COMBO_LIST last-row=${JSON.stringify(app.layout(optId(300)))} popup=${JSON.stringify(app.layout("id:combo-list-popup"))}`);
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().includes("chosen m300"));
});

test("arrowing down past the viewport keeps the highlighted row inside the popup", async () => {
  using app = await open(ENTRY, WINDOW);
  await openPicker(app);
  for (let i = 0; i < 20; i++) await app.keyboard.press("down");
  await app.waitUntil(() => {
    const row = app.layout(optId(21));
    const popup = app.layout("id:combo-list-popup");
    return !!row && !!popup && row.y >= popup.y && row.y + row.height <= popup.y + popup.height + 2;
  });
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().includes("chosen m21"));
});

test("popup and dialog heights stay as measured", async () => {
  for (const mode of ["0", "1", "3", "9", "40", "footer3", "desc3"]) {
    using app = await open(ENTRY, { ...WINDOW, storage: { [MODE_KEY]: mode } });
    await app.press("id:combo-trigger");
    await app.waitFor(POPUP_SEARCH);
    if (mode !== "0") await app.waitFor(optId(1));
    const popup = app.layout("id:combo-list-popup")!;
    const first = app.layout(optId(1));
    console.log(`COMBO_SIZE mode=${mode} popupH=${popup.height} popupY=${popup.y} firstYoff=${first ? first.y - popup.y : -1} firstH=${first?.height ?? -1} empty=${app.count("id:combobox-empty-text")}`);
    const expected = { "0": 85, "1": 87, "3": 159, "9": 375, "40": 398, footer3: 193, desc3: 159 }[mode]!;
    expect(popup.height).toBe(expected);
    if (first) expect(first.y - popup.y).toBe(47);
  }
  for (const mode of ["dialog3", "dialog300"]) {
    using app = await open(ENTRY, { ...WINDOW, width: 1200, height: 800, storage: { [MODE_KEY]: mode } });
    await app.waitFor(optId(1));
    const dialog = app.layout("id:combo-list-dialog")!;
    const s = app.layout(POPUP_SEARCH);
    const f = app.layout(optId(1));
    const last = app.layout(optId(mode === "dialog300" ? 300 : 3));
    console.log(`COMBO_SIZE mode=${mode} dialogH=${dialog.height} searchY=${s?.y} firstY=${f?.y} lastRowY=${last?.y}`);
    if (mode === "dialog3") {
      expect(s?.y).toBe(346);
      expect(f?.y).toBe(387);
      expect(last?.y).toBe(459);
    } else {
      expect(s?.y).toBe(134);
      expect(f?.y).toBe(175);
    }
  }
});

test("the pointer and the keys share one highlight: hovering a row moves it, Down goes on from there", async () => {
  using app = await open(ENTRY, WINDOW);
  await openPicker(app);
  // A row's background is its highlight (Command's `role:option` row).
  const lit = (n: number) => (app.viewStyle(`role:option[Model ${n}]`)?.backgroundColor ?? null) !== null;
  await app.waitUntil(() => lit(1));
  await app.hover(optId(5));
  await app.waitUntil(() => lit(5));
  expect(lit(1)).toBe(false);
  await app.keyboard.press("down");
  await app.waitUntil(() => lit(6));
  expect(lit(5)).toBe(false);
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().includes("chosen m6"));
});

/** A row's background is its highlight (Command's `role:option` row). */
const highlighted = (app: App, n: number) => (app.viewStyle(`role:option[Model ${n}]`)?.backgroundColor ?? null) !== null;

test("options that update while the list is open leave the highlight where the arrows put it", async () => {
  using app = await open(ENTRY, WINDOW);
  await openPicker(app);
  await app.waitUntil(() => highlighted(app, 1));
  for (let i = 0; i < 20; i++) await app.keyboard.press("down");
  await app.waitUntil(() => highlighted(app, 21));
  await app.host.send("combo.live", { status: "Online" });
  await app.wait(300);
  expect(app.shows(optId(21))).toBe(true);
  expect(highlighted(app, 21)).toBe(true);
  await app.keyboard.press("enter");
  await app.waitUntil(() => !app.texts().includes("chosen m1"));
  expect(app.texts()).toContain("chosen m21");
});

test("options that update while the list is open redraw the rows on screen", async () => {
  using app = await open(ENTRY, WINDOW);
  await openPicker(app);
  await app.host.send("combo.live", { status: "Connecting" });
  await app.wait(300);
  expect(app.texts(optId(2))).toEqual(["CModel 2Connecting 2"]);
  await app.host.send("combo.live", { status: "Online" });
  await app.wait(300);
  expect(app.texts(optId(2))).toEqual(["OModel 2Online 2"]);
  // A row that scrolled away comes back with its slots.
  await app.keyboard.press("up");
  await app.waitFor("id:combo-mark-m300");
  expect(app.shows(optId(2))).toBe(false);
  await app.keyboard.press("down");
  await app.waitFor(optId(2));
  expect(app.texts(optId(2))).toEqual(["OModel 2Online 2"]);
});

test("a highlighted option that leaves the list hands the highlight to the first row", async () => {
  using app = await open(ENTRY, WINDOW);
  await openPicker(app);
  await app.waitUntil(() => highlighted(app, 1));
  for (let i = 0; i < 4; i++) await app.keyboard.press("down");
  await app.waitUntil(() => highlighted(app, 5));
  await app.host.send("combo.live", { status: "Online", without: "m5" });
  await app.waitUntil(() => highlighted(app, 1));
  expect(app.shows(optId(5))).toBe(false);
});

test("the list opens on the chosen row; a query highlights its first match and clearing it the chosen row again", async () => {
  using app = await open(ENTRY, WINDOW);
  await openPicker(app);
  await app.press(optId(7));
  await app.waitUntil(() => app.texts().includes("chosen m7"));
  await openPicker(app);
  await app.waitUntil(() => highlighted(app, 7));
  await app.type(POPUP_SEARCH, "Model 30");
  await app.waitUntil(() => highlighted(app, 30));
  await app.clear(POPUP_SEARCH);
  await app.waitUntil(() => highlighted(app, 7));
});

test("a row's trailing action: its press reaches the button and does not choose the row", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [MODE_KEY]: "action3" } });
  await app.press("id:combo-trigger");
  await app.waitFor("id:combo-action-m2");
  await app.press("id:combo-action-m2");
  await app.waitUntil(() => app.texts().includes("acted m2"));
  expect(app.texts()).toContain("chosen m1");
  expect(app.shows("id:combo-action-m2")).toBe(true);
  await app.press(optId(2));
  await app.waitUntil(() => app.texts().includes("chosen m2"));
});

test("a phone's sheet: a row's trailing action does not choose the row", async () => {
  using app = await open(ENTRY, { clock: {}, platform: "android", width: 412, height: 915, storage: { [MODE_KEY]: "action3" } });
  await app.press("id:combo-trigger");
  await app.waitFor("id:combo-action-m2");
  await app.wait(600);
  await app.press("id:combo-action-m2");
  await app.waitUntil(() => app.texts().includes("acted m2"));
  expect(app.texts()).toContain("chosen m1");
  expect(app.shows("id:combo-action-m2")).toBe(true);
  await app.press(optId(2));
  await app.waitUntil(() => app.texts().includes("chosen m2"));
});

test("a footer stays inside a full popup: the rows shrink, not the footer", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [MODE_KEY]: "footer40" } });
  await app.press("id:combo-trigger");
  await app.waitFor(POPUP_SEARCH);
  await app.waitFor(optId(1));
  const popup = app.layout("id:combo-list-popup")!;
  const footer = app.layout("id:combo-footer")!;
  expect(popup.height).toBe(398);
  expect(footer.y + footer.height).toBeLessThanOrEqual(popup.y + popup.height);
});

test("an anchored popup with only minWidth sizes to its widest row, not the bound", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [MODE_KEY]: "anchored" } });
  await app.waitFor("id:combo-list-anchored-popup");
  const popup = app.layout("id:combo-list-anchored-popup")!;
  console.log(`COMBO_LIST anchored-popup=${JSON.stringify(popup)}`);
  // 506pt is the width Scroll measures for these rows at the raised ladder; the List clamped it to 238 before.
  expect(popup.width).toBe(506);
});

test("a triggered popup with only minWidth sizes to its widest row, not the bound", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [MODE_KEY]: "triggered-wide" } });
  await app.press("id:combo-trigger");
  await app.waitFor("id:combo-list-popup");
  const popup = app.layout("id:combo-list-popup")!;
  console.log(`COMBO_LIST triggered-popup=${JSON.stringify(popup)}`);
  // 649pt is the width Scroll measures for these rows at the raised ladder; the List clamped it to 238 before.
  expect(popup.width).toBe(649);
});
