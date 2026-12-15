// The pointer cursors of src/ui (cursor.ts). No NSH API reads a cursor, so this drives the controls into every state and
// `scripts/check-cursors.mjs` runs it under `nsh test --trace` (which prints each view's `cursor` beside its test id)
// and checks what it shows. The helpers' own rule is tested in ../cursor.test.ts.
import { expect, open, test } from "nsh/test";

test("macOS: the controls take their states, for the cursor trace", async () => {
  const app = await open("./CursorEntry.tsx", { platform: "macos", width: 900, height: 700 });
  await app.waitFor("id:pressable");
  // A menu and its submenu.
  await app.press("id:menu-trigger");
  await app.waitFor("id:menu-item");
  await app.hover("id:submenu");
  await app.waitFor("id:submenu-item");
  await app.keyboard.press("escape");
  await app.keyboard.press("escape");
  // A select's rows.
  await app.press("id:select");
  await app.waitFor("id:select-option-a");
  await app.keyboard.press("escape");
  // A dialog, its close cross and backdrop; then a panel dialog's backdrop.
  await app.press("id:open-dialog");
  await app.waitFor("id:dialog-close");
  await app.press("id:dialog-close");
  await app.press("id:open-panel");
  await app.waitFor("id:panel-backdrop");
  expect(app.layout("id:panel-backdrop")).toBeTruthy();
  app.dispose();
});

