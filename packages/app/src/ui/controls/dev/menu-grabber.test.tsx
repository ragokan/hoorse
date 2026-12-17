// A phone's menu sheet: the grabber is NSH's pinned sheet grabber, a screen-reader stop that stays at the
// top of the sheet while a long menu's items scroll under it (menu.tsx Menu / ContextMenu, NSH 0.9), and the
// presentation itself: a popover in any regular-width window, a sheet only below 600 pt (the presentation
// tests at the end, including a popover's having no grabber).
//   nsh test src/ui/controls/dev/menu-grabber.test.tsx
import { expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";

const PHONE = { clock: {}, platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const GRABBER = "label:Bottom sheet handle";
const DESKTOP = { clock: {}, platform: "macos" as const, width: 1200, height: 800 };
const IPAD_REGULAR = { platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } };
const IPAD_COMPACT = { platform: "ios" as const, width: 375, height: 1194, safeArea: { top: 24, bottom: 20 } };
const ANDROID_TABLET_REGULAR = { platform: "android" as const, width: 800, height: 1280, safeArea: { top: 24, bottom: 24 } };
const ANDROID_TABLET_COMPACT = { platform: "android" as const, width: 500, height: 900, safeArea: { top: 24, bottom: 24 } };

await warmUp("./MenuGrabberEntry.tsx", PHONE);

test("phone: the short menu sheet's grabber is the 40 pt bar, centred, 5pt tall", async () => {
  const app = await open("./MenuGrabberEntry.tsx", PHONE);
  await app.waitFor("id:short-menu-trigger");
  await app.press("id:short-menu-trigger");
  await app.waitFor("id:short-item-rename");
  await app.wait(300);
  const grabber = app.layout(GRABBER);
  expect(grabber).not.toBeNull();
  expect(app.accessibility(GRABBER)?.label).toBe("Bottom sheet handle");
  // The sheet's handle bar: 5 pt tall, 40 pt wide, centred.
  expect(Math.round(grabber!.height)).toBe(5);
  expect(Math.abs(grabber!.width - 40)).toBeLessThan(2);
  expect(Math.abs(grabber!.x + grabber!.width / 2 - 412 / 2)).toBeLessThan(2);
  app.dispose();
});

test("phone: in a long menu sheet the grabber stays pinned while the items scroll", async () => {
  const app = await open("./MenuGrabberEntry.tsx", PHONE);
  await app.waitFor("id:long-menu-trigger");
  await app.press("id:long-menu-trigger");
  await app.waitFor("id:long-item-0");
  await app.wait(300);
  const before = app.layout(GRABBER);
  expect(before).not.toBeNull();
  expect(app.shows(GRABBER)).toBe(true);
  const firstBefore = app.layout("id:long-item-0")!;

  await app.scroll("id:long-menu-content", 600);
  await app.wait(300);

  // The items moved under the grabber...
  const firstAfter = app.layout("id:long-item-0");
  expect(firstAfter).not.toBeNull();
  expect(firstAfter!.y).toBeLessThan(firstBefore.y - 100);
  expect(firstAfter!.clipped).toBe(true);
  // ...and the grabber did not move with them: it is still in view at the sheet's top.
  const after = app.layout(GRABBER);
  expect(after).not.toBeNull();
  expect(app.shows(GRABBER)).toBe(true);
  expect(Math.round(after!.y)).toBe(Math.round(before!.y));
  expect(Math.round(after!.x)).toBe(Math.round(before!.x));
  app.dispose();
});

test("phone: in a long menu sheet the title scrolls with the items while the grabber stays pinned", async () => {
  const app = await open("./MenuGrabberEntry.tsx", PHONE);
  await app.waitFor("id:long-menu-trigger");
  await app.press("id:long-menu-trigger");
  await app.waitFor("id:long-item-0");
  await app.wait(300);
  const grabberBefore = app.layout(GRABBER)!;
  const titleBefore = app.layout("id:long-menu-title");
  expect(titleBefore).not.toBeNull();
  expect(app.shows("id:long-menu-title")).toBe(true);

  await app.scroll("id:long-menu-content", 200);
  await app.wait(300);

  // The title is part of the scrolling items: it moves up under the grabber...
  const titleAfter = app.layout("id:long-menu-title");
  expect(titleAfter).not.toBeNull();
  expect(titleAfter!.y).toBeLessThan(titleBefore!.y - 100);
  expect(titleAfter!.clipped).toBe(true);
  // ...and the grabber stays where it was, above them.
  const grabberAfter = app.layout(GRABBER);
  expect(grabberAfter).not.toBeNull();
  expect(app.shows(GRABBER)).toBe(true);
  expect(Math.round(grabberAfter!.y)).toBe(Math.round(grabberBefore.y));
  expect(Math.round(grabberAfter!.x)).toBe(Math.round(grabberBefore.x));
  app.dispose();
});

test("phone: a ContextMenu sheet shows the pinned grabber above its title", async () => {
  const app = await open("./MenuGrabberEntry.tsx", PHONE);
  await app.waitFor("id:ctx-area");
  await app.longPress("id:ctx-area");
  await app.waitFor("id:ctx-item-open");
  await app.waitFor(GRABBER);
  const grabber = app.layout(GRABBER);
  expect(grabber).not.toBeNull();
  expect(app.shows(GRABBER)).toBe(true);
  expect(Math.round(grabber!.height)).toBe(5);
  expect(app.shows("id:ctx-menu-title")).toBe(true);
  app.dispose();
});

test("popover: a desktop menu has no grabber and no sheet title", async () => {
  const app = await open("./MenuGrabberEntry.tsx", DESKTOP);
  await app.waitFor("id:short-menu-trigger");
  await app.press("id:short-menu-trigger");
  await app.waitFor("id:short-item-rename");
  await app.wait(300);
  expect(app.layout(GRABBER)).toBeNull();
  expect(app.shows(GRABBER)).toBe(false);
  expect(app.shows("id:short-menu-title")).toBe(false);
  app.dispose();
});

// The presentation follows a width rule (a sheet only in a compact window,
// below the 600 pt MD breakpoint): a popover at any wide window, on any platform.
const PRESENTATIONS = [
  { name: "desktop", size: DESKTOP, popup: true },
  { name: "iPad regular width", size: IPAD_REGULAR, popup: true },
  { name: "iPad compact width", size: IPAD_COMPACT, popup: false },
  { name: "phone", size: PHONE, popup: false },
  { name: "Android tablet regular width", size: ANDROID_TABLET_REGULAR, popup: true },
  { name: "Android tablet compact width", size: ANDROID_TABLET_COMPACT, popup: false },
];

for (const presentation of PRESENTATIONS) {
  test(`presentation: ${presentation.name} shows a ${presentation.popup ? "popover" : "sheet"}`, async () => {
    const app = await open("./MenuGrabberEntry.tsx", presentation.size);
    await app.waitFor("id:short-menu-trigger");
    await app.press("id:short-menu-trigger");
    await app.waitFor("id:short-item-rename");
    await app.wait(300);
    const probe = app.texts().find((t) => t.startsWith("os:")) ?? "";
    expect(probe).toContain(`popup:${presentation.popup}`);
    // The sheet carries the grabber and the title; the popover, anchored at the trigger near the top, neither.
    expect(app.shows(GRABBER)).toBe(!presentation.popup);
    expect(app.shows("id:short-menu-title")).toBe(!presentation.popup);
    const rename = app.layout("id:short-item-rename")!;
    if (presentation.popup) expect(rename.y).toBeLessThan(presentation.size.height / 2);
    else expect(rename.y).toBeGreaterThan(presentation.size.height / 2);
    app.dispose();
  });
}

test("phone: a default Menu (no compactMode) stays an anchored popover, no grabber, no sheet title", async () => {
  const app = await open("./MenuGrabberEntry.tsx", PHONE);
  await app.waitFor("id:plain-menu-trigger");
  await app.press("id:plain-menu-trigger");
  await app.waitFor("id:plain-item-rename");
  await app.wait(300);
  // The dropdown menu default: compact presents a popover unless the
  // menu opts into the sheet; the sheet's grabber and title stay absent, anchored up by its trigger.
  expect(app.shows(GRABBER)).toBe(false);
  expect(app.shows("id:plain-menu-title")).toBe(false);
  expect(app.layout("id:plain-item-rename")!.y).toBeLessThan(PHONE.height / 2);
  app.dispose();
});