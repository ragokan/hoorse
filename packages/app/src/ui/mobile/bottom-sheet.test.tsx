// The snap-point BottomSheet's visible frame on a phone: the safe area's bottom inset pads it, unless a footer
// (which takes the inset itself) is there or padBottom is false.
//   nsh test src/ui/mobile/bottom-sheet.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./dev/SheetPadEntry.tsx";
const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };

/** How far the frame's bottom padding lifts the body. */
const padding = (app: App) => app.layout("id:pad-sheet")!.height - app.layout("id:pad-body")!.height;

test("the safe area pads the frame's bottom, not with a footer or padBottom false", async () => {
  using app = await open(ENTRY, PHONE);
  await app.waitFor("id:pad-body");
  await app.waitUntil(() => padding(app) === 24);
  await app.host.send("sheet.footer", true);
  await app.waitFor("id:pad-footer");
  await app.waitUntil(() => padding(app) === 0);
  await app.host.send("sheet.footer", false);
  await app.waitUntil(() => padding(app) === 24);
  await app.host.send("sheet.pad", false);
  await app.waitUntil(() => padding(app) === 0);
});

// NSH lifts the panel by the keyboard's height less the inset, so the panel's last inset stays behind the keyboard.
test("with the keyboard up, the frame and the footer end at its top, not behind it", async () => {
  using app = await open(ENTRY, PHONE);
  await app.waitFor("id:pad-body");
  const KEYBOARD_TOP = PHONE.height - 320;
  const bottom = (id: string) => {
    const at = app.layout(id)!;
    return at.y + at.height;
  };
  await app.setKeyboardHeight(320);
  await app.waitUntil(() => bottom("id:pad-body") === KEYBOARD_TOP);
  await app.host.send("sheet.footer", true);
  await app.waitFor("id:pad-footer");
  await app.waitUntil(() => bottom("id:pad-footer") === KEYBOARD_TOP);
});
