// The composer's pointer cursors: this drives the composer into its states and `scripts/check-cursors.mjs composer` reads
// the cursors `nsh test --trace` prints (no NSH API reads one; docs/design.md 13.1).
import { expect, open, test } from "nsh/test";

const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };

test("composer: the toolbar, Send and Stop, the attach menu and the splitters take their states", async () => {
  // A running session shows Stop; interrupting it makes the composer idle, where typing shows Send.
  const app = await open("./Entry.tsx", { ...WINDOW, storage: { "@hoorse:dev/composer-route": "session:ses_fx_working" } });
  await app.waitFor("id:message-input-stop-button");
  await app.press("id:message-input-stop-button");
  await app.waitFor("id:message-input-stop-button", { state: "gone" });
  await app.type("id:message-input", "Hello");
  await app.waitFor("id:message-input-send-button");
  await app.press("id:message-input-attach-button");
  await app.waitFor("id:message-input-attachment-menu");
  await app.keyboard.press("escape");
  // The side panel adds its splitter beside the sidebar's, both native NSH resize handles.
  await app.keyboard.press("mod+l");
  await app.waitFor("label:Resize side panel");
  expect(app.count("id:message-input")).toBe(1);
  app.dispose();
});
