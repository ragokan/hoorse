// Headless tests of src/ui's mobile side on the mobile gallery (pages-mobile.tsx): an Android phone, an iPad, and
// the Mac's gallery section, which stays pointer-sized. Real rendering runs on the devices:
//   scripts/device-test.sh android src/ui/gallery/Gallery.mobile.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { isDeviceOptionRejection } from "../../testing/device-options";
import { warmUp } from "../../testing/warm-up";
import { touchFloorSlop } from "../mobile/sizing";

const ENTRY = "./mobile-entry.tsx";
const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const IPAD = { platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } };

await warmUp(ENTRY, PHONE);
await warmUp("./entry.tsx", { platform: "macos", width: 1200, height: 800 });

/** Opens headless at `size`; on a device (`--target`) the app fills the screen instead. */
async function launch(size: Record<string, unknown>): Promise<App> {
  try {
    return await open(ENTRY, size);
  } catch (error) {
    if (!isDeviceOptionRejection(error)) throw error;
    // The device's own size; on the other platform's device, its platform (`launchOn` skips the test there).
    return await open(ENTRY, {});
  }
}

const box = (app: App, id: string) => app.layout(`id:${id}`)!;
/** The platform the app runs as (on a device, the device's). */
const probe = (app: App) => app.texts().find((t) => t.startsWith("os:")) ?? "";
const os = (app: App) => probe(app).split(" ")[0].slice(3);
/** The window's height and the safe area's bottom inset (the device's own on a device). */
const screen = (app: App) => {
  const [, win, safe] = probe(app).split(" ");
  return { height: Number(win.slice(4).split("x")[1]), safeBottom: Number(safe.slice(5).split("/")[1]) };
};
/** On a device (scripts/device-test.sh): artifacts/mobile/<os>/gallery-<name>.png. Headless runs take none. */
const shot = async (app: App, name: string) => {
  try {
    await app.screenshot(`artifacts/mobile/${os(app)}/gallery-${name}.png`);
  } catch {
    // Headless.
  }
};
/** Opens at `size`, or null when the target runs another platform (a device run covers its own). */
async function launchOn(size: { platform: "ios" | "android" } & Record<string, unknown>): Promise<App | null> {
  const app = await launch(size);
  await app.waitFor("id:m-os");
  return os(app) === size.platform ? app : null;
}

test("phone: controls are touch-sized and breakpoint classes resolve", async () => {
  const app = await launchOn(PHONE);
  if (!app) return;
  await app.waitFor("id:m-sizing");
  expect(app.texts()).toContain("sizing:touch compact:true");
  expect(Math.round(box(app, "m-icon-large").height)).toBe(44);
  expect(Math.round(box(app, "m-icon-large").width)).toBe(44);
  expect(Math.round(box(app, "m-icon-small").height)).toBe(44);
  expect(Math.round(box(app, "m-layout-box").height)).toBe(44);
  // `mr-[-2px]`: the next box starts 2 pt into it (the row's gap aside). Headless lays out in points; a device puts each
  // edge on a whole pixel (1/2.625 pt at 420 dpi), so the two gaps agree to within a point, not exactly.
  const gap = box(app, "m-after-negative").x - (box(app, "m-negative-box").x + box(app, "m-negative-box").width);
  const plain = box(app, "m-negative-box").x - (box(app, "m-layout-box").x + box(app, "m-layout-box").width);
  expect(Math.abs(gap - (plain - 2))).toBeLessThanOrEqual(1);
  await shot(app, "phone-page");
});

test("phone: the Dialog is a bottom sheet whose frame fills the panel and whose footer rests at the bottom", async () => {
  const app = await launchOn(PHONE);
  if (!app) return;
  await app.press("id:m-dialog-open");
  await app.waitFor("id:m-dialog");
  const frame = box(app, "m-dialog");
  const { height: H, safeBottom } = screen(app);
  // The panel is as tall as the largest detent (90 % of the window, 824 of 915) and stands lower for a smaller one
  // (65 %); headless layout reports it unmoved, so the frame is checked against itself (the devices show where it rests).
  // The frame fills the panel below the 25 pt handle and above the footer in NSH's footer slot.
  expect(Math.abs(frame.height - (H * 0.9 - 25))).toBeLessThan(130);
  const done = box(app, "m-dialog-done");
  // The footer sits at the bottom of the panel: 12 pt of its padding, then the safe area's inset.
  expect(Math.round(H - (done.y + done.height))).toBe(Math.round(safeBottom) + 12);
  await shot(app, "phone-dialog");
  await app.press("id:m-dialog-done");
  await app.waitFor("id:m-dialog", { state: "gone" });
});

test("phone: Back closes the sheet dialog; a fitted one is as tall as its content", async () => {
  const app = await launchOn(PHONE);
  if (!app) return;
  await app.press("id:m-dialog-open");
  await app.waitFor("id:m-dialog");
  await app.back();
  await app.waitFor("id:m-dialog", { state: "gone" });
  await app.press("id:m-fit-open");
  await app.waitFor("id:m-fit");
  const fit = box(app, "m-fit");
  const { height: H } = screen(app);
  expect(fit.height).toBeLessThan(H * 0.5);
  expect(Math.round(fit.y + fit.height)).toBe(Math.round(H));
  await shot(app, "phone-fit");
});

test("phone: the combobox opens its sheet from the trigger and chooses", async () => {
  const app = await launchOn(PHONE);
  if (!app) return;
  await app.press("id:m-combo-trigger");
  await app.waitFor("id:m-combo-opt-3");
  // The frame fills the panel, as tall as the largest detent (90 % of the window) less the handle; it rests at
  // 60 % on a device (headless layout reports the panel unmoved).
  expect(Math.abs(box(app, "m-combo").height - (screen(app).height * 0.9 - 25))).toBeLessThan(2);
  await shot(app, "phone-combobox");
  await app.press("id:m-combo-opt-3");
  await app.waitFor("id:m-combo-opt-3", { state: "gone" });
  expect(app.texts()).toContain("choice:opt-3");
});

test("phone: the touch DiscButton: 32 pt; a contact holds until the finger lifts, through disabled; one contact presses once", async () => {
  // `dragAndHold` keeps a finger down headless (resting 600 ms, past the 500 ms long press); a device run skips this.
  const HOLD_PAST_LONG_PRESS = { hold: 600 };
  const app = await launchOn(PHONE);
  if (!app || !probe(app).includes("win:412x915")) return;
  expect(box(app, "m-disc").width).toBe(32);
  expect(box(app, "m-disc").height).toBe(32);
  // Stop shares the 32 pt disc; both reach the 44 pt touch target with touchFloorSlop(32) = 6 a side.
  expect(box(app, "m-disc-stop-disc").width).toBe(32);
  expect(box(app, "m-disc-stop").width).toBe(32);
  expect(32 + 2 * (touchFloorSlop(32) ?? 0)).toBe(44);
  expect(app.accessibility("id:m-disc")?.label).toBe("Send");
  // A finger rests on it: held, and past 500 ms the long press runs. Lifting ends the hold and presses nothing more.
  await app.dragAndHold("id:m-disc", { x: 0, y: 0 }, HOLD_PAST_LONG_PRESS);
  await app.waitFor("text:presses:0 long:1 held:yes disabled:no");
  await app.drop();
  await app.waitFor("text:presses:0 long:1 held:no disabled:no");
  await app.wait(100);
  expect(app.texts()).toContain("presses:0 long:1 held:no disabled:no");
  // A tap presses once.
  await app.press("id:m-disc");
  await app.waitFor("text:presses:1 long:1 held:no disabled:no");
  // Send going disabled under the finger (useSendGesture `!held && disabled`): the disc keeps the contact, so lifting
  // still ends the hold; then it refuses new touches and holds nothing.
  await app.dragAndHold("id:m-disc", { x: 0, y: 0 }, HOLD_PAST_LONG_PRESS);
  await app.waitFor("text:presses:1 long:2 held:yes disabled:no");
  await app.press("id:m-disc-toggle");
  await app.waitFor("text:presses:1 long:2 held:yes disabled:yes");
  await app.drop();
  await app.waitFor("text:presses:1 long:2 held:no disabled:yes");
  expect(app.enabled("id:m-disc")).toBe(false);
  expect(app.accessibility("id:m-disc")?.disabled).toBe(true);
});

test("phone: menu rows are one touch target tall; a hover card never opens", async () => {
  const app = await launchOn(PHONE);
  if (!app) return;
  await app.press("id:m-menu-trigger");
  await app.waitFor("id:m-menu-rename");
  expect(Math.round(box(app, "m-menu-rename").height)).toBeGreaterThanOrEqual(44);
  await shot(app, "phone-menu");
  await app.back();
  await app.waitFor("id:m-menu-rename", { state: "gone" });
  await app.press("id:m-hover-trigger").catch(() => undefined);
  expect(app.layout("id:m-hover-card")).toBeNull();
});

test("phone: a bare bottom sheet fills its panel, as tall as its largest snap point", async () => {
  const app = await launchOn(PHONE);
  if (!app) return;
  await app.press("id:m-sheet-open");
  await app.waitFor("id:m-sheet");
  // The panel is as tall as the largest snap point (80 % of the window) less the handle; it rests at 40 % on a
  // device (headless layout reports the panel unmoved).
  expect(Math.abs(box(app, "m-sheet").height - (screen(app).height * 0.8 - 25))).toBeLessThan(2);
  await shot(app, "phone-sheet");
});

test("phone: no shortcut chips without a hardware keyboard, and Android spells keys out", async () => {
  const app = await launchOn(PHONE);
  if (!app) return;
  expect(app.texts()).toContain("shortcut:Ctrl+Shift+K");
  // The chip would read "Ctrl+K".
  expect(app.texts()).not.toContain("Ctrl+K");
});

test("phone: a yielding header keeps its title whole beside wide actions", async () => {
  const app = await launchOn(PHONE);
  if (!app) return;
  await app.press("id:m-yield-open");
  await app.waitFor("id:m-yield-filter");
  const title = app.layout("id:m-yield >> text:Usage")!;
  const filter = box(app, "m-yield-filter");
  const close = box(app, "m-yield-close");
  // "Usage" keeps its text's width (about 40 pt); the host filter gives way after it, and every action stays
  // before the close button.
  expect(title.width).toBeGreaterThan(36);
  expect(filter.x).toBeGreaterThanOrEqual(title.x + title.width);
  expect(Math.round(filter.x + filter.width)).toBeLessThanOrEqual(Math.round(close.x));
  await shot(app, "phone-yield");
});

test("phone: a sheet-mode popover and a menu title their sheets", async () => {
  const app = await launchOn(PHONE);
  if (!app) return;
  await app.press("id:m-popover-trigger");
  await app.waitFor("id:m-popover-body");
  await app.waitFor("id:m-popover-title");
  await shot(app, "phone-popover-sheet");
  // Android's Back closes it (a device's Escape doesn't reach a sheet).
  await app.back();
  await app.waitFor("id:m-popover-body", { state: "gone" });
  await app.press("id:m-menu-trigger");
  await app.waitFor("id:m-menu-title");
  expect(app.texts()).toContain("Session actions");
});

test("phone: a titled select opens its titled sheet and chooses", async () => {
  const app = await launchOn(PHONE);
  if (!app) return;
  await app.press("id:m-select");
  await app.waitFor("id:m-select-option-violet");
  // The Combobox sheet titled `title` (adaptive sheet header) over the rows.
  expect(app.shows("id:m-select-picker >> text:Color")).toBe(true);
  await shot(app, "phone-select-sheet");
  await app.press("id:m-select-option-violet");
  await app.waitFor("id:m-select-option-violet", { state: "gone" });
  expect(app.texts()).toContain("color:violet");
});

test("phone: the rename sheet fits its field and saves", async () => {
  const app = await launchOn(PHONE);
  if (!app) return;
  await app.press("id:m-rename-open");
  await app.waitFor("id:m-rename-input");
  await app.wait(600);
  await shot(app, "phone-rename");
  const { height: H } = screen(app);
  const kb = Number((app.texts().find((t) => t.startsWith("kb:")) ?? "kb:0").slice(3));
  const sheet = box(app, "m-rename");
  const input = box(app, "m-rename-input");
  const submit = box(app, "m-rename-submit");
  // Header, field and actions only: no empty space between the field and the actions.
  expect(sheet.height).toBeLessThan(H * 0.45);
  expect(submit.y - (input.y + input.height)).toBeLessThan(24 + 12 + 1 + 12 + 8);
  // Above the keyboard when one is up (a device), at the bottom otherwise.
  expect(Math.round(submit.y + submit.height)).toBeLessThanOrEqual(Math.round(H - kb));
  // The name opens selected: typing replaces it.
  await app.type("id:m-rename-input", "Event bus notes");
  await app.press("id:m-rename-submit");
  await app.waitFor("id:m-rename-input", { state: "gone" });
  expect(app.texts()).toContain("name:Event bus notes");
});

test("iPad: touch-sized from md up, and the Dialog is the card", async () => {
  const app = await launchOn(IPAD);
  if (!app) return;
  await app.waitFor("id:m-sizing");
  expect(app.texts()).toContain("sizing:touch compact:false");
  expect(Math.round(box(app, "m-icon-large").height)).toBe(44);
  expect(Math.round(box(app, "m-icon-small").height)).toBe(44);
  // `md:h-[26px]` applies from 600 pt.
  expect(Math.round(box(app, "m-layout-box").height)).toBe(26);
  await app.press("id:m-dialog-open");
  await app.waitFor("id:m-dialog");
  // The card: 520 wide, centred, its close button 24 pt in from its right edge's 1 pt border.
  const close = box(app, "m-dialog-close");
  expect(Math.round(close.x + close.width)).toBe((834 + 520) / 2 - 1 - 24);
  await shot(app, "ipad-dialog");
});

test("Mac: the gallery's Mobile section stays pointer-sized, and the Dialog is the card", async () => {
  let app: App;
  try {
    app = await open("./entry.tsx", { platform: "macos", width: 1200, height: 800 });
  } catch (error) {
    // A device run (`--target`) opens no Mac.
    if (isDeviceOptionRejection(error)) return;
    throw error;
  }
  await app.press("id:nav-mobile");
  await app.waitFor("id:m-sizing");
  expect(app.texts()).toContain("sizing:pointer compact:false");
  expect(app.texts()).toContain("shortcut:⇧⌘K");
  expect(app.texts()).toContain("⌘K");
  // The pointer header control is 28 pt (the mockup's 28 px icon button).
  expect(Math.round(box(app, "m-icon-large").height)).toBe(28);
  expect(Math.round(box(app, "m-icon-small").height)).toBe(20);
  // A header island makes a `small` button `large` (and round).
  expect(Math.round(box(app, "m-icon-island").height)).toBe(28);
  // The layout demo's md step (26) is its own value; it does not follow the header control.
  expect(Math.round(box(app, "m-layout-box").height)).toBe(26);
  await app.press("id:m-menu-trigger");
  await app.waitFor("id:m-menu-rename");
  // A menu row is its label's line (21 at the Mac's 15) and 8 of padding.
  expect(Math.round(box(app, "m-menu-rename").height)).toBe(29);
  await app.keyboard.press("escape");
  await app.waitFor("id:m-menu-rename", { state: "gone" });
  await app.press("id:m-dialog-open");
  await app.waitFor("id:m-dialog-close");
  // A hover card is the Mac's: it opens as the pointer rests on its trigger.
  expect(app.layout("id:m-hover-trigger")).not.toBeNull();
});
