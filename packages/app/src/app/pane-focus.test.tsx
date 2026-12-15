// Pane focus (testing/pane-focus-app.tsx): ⌘F goes to the pane the user is in, chat or side panel.
// The first test taps plain content with `app.touch` (headless only); the second presses controls
// only, so it also runs on macOS (`--target macos`), where a click is AppKit's.
import { expect, open, test } from "nsh/test";

const ENTRY = "./testing/pane-focus-app.tsx";
const WINDOW = { platform: "macos" as const, width: 1300, height: 820 };
const SESSION = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const state = (app: { texts(): string[] }) => app.texts().find((t) => t.startsWith("focus:")) ?? "";
const finds = (app: { texts(): string[] }) => /finds:(\S*)/.exec(state(app))?.[1] ?? "";

test("⌘F goes to the focused pane: the chat or the side panel's tab", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app/last-route": SESSION } });
  await app.waitFor("id:chat-surface");
  await app.waitUntil(() => state(app).startsWith("focus:chat open:false"));
  // A click on plain content (not a control): a touch down and up.
  const tap = (selector: string) => app.touch([{ id: 1, actions: [{ type: "down", target: selector }, { type: "up" }] }]);
  const find = async (expected: string) => {
    await app.keyboard.press("mod+f");
    await app.waitUntil(() => finds(app) === expected);
  };
  // The panel is closed: the chat has ⌘F.
  await find("chat");
  // Opening a viewer leaves the focus on the chat.
  await app.press("id:open-viewer");
  await app.waitFor("id:viewer-surface");
  expect(state(app)).toContain("focus:chat open:true");
  await find("chat,chat");
  // A press in the panel's body gives it the focus; one in the chat takes it back.
  await tap("id:viewer-surface");
  await app.waitUntil(() => state(app).startsWith("focus:panel"));
  await find("chat,chat,viewer");
  await tap("id:chat-surface");
  await app.waitUntil(() => state(app).startsWith("focus:chat"));
  await find("chat,chat,viewer,chat");
  // A press on a control in the panel counts too.
  await app.press("id:viewer-button");
  await app.waitUntil(() => state(app).startsWith("focus:panel"));
  await tap("id:chat-surface");
  await app.waitUntil(() => state(app).startsWith("focus:chat"));

  // Hiding the panel gives the chat the focus; a column hidden with the focus takes it back when it
  // shows again (side-panel/layout.tsx hiddenWithPaneFocus).
  await tap("id:viewer-surface");
  await app.waitUntil(() => state(app).startsWith("focus:panel"));
  await app.keyboard.press("mod+l");
  await app.waitUntil(() => state(app).startsWith("focus:chat open:false"));
  await find("chat,chat,viewer,chat,chat");
  await app.keyboard.press("mod+l");
  await app.waitFor("id:viewer-surface");
  await app.waitUntil(() => state(app).startsWith("focus:panel open:true"));
  await find("chat,chat,viewer,chat,chat,viewer");
  // Hidden while the chat had the focus: the chat keeps it when the column comes back.
  await tap("id:chat-surface");
  await app.waitUntil(() => state(app).startsWith("focus:chat"));
  await app.keyboard.press("mod+l");
  await app.waitUntil(() => state(app).startsWith("focus:chat open:false"));
  await app.press("id:open-viewer");
  await app.waitFor("id:viewer-surface");
  await app.wait(50);
  expect(state(app)).toContain("focus:chat open:true");

  // A tab the user types in takes the focus as it opens; closing the selected tab gives it back.
  await app.press("id:open-side-chat");
  await app.waitFor("id:side-chat-surface");
  await app.waitUntil(() => state(app).startsWith("focus:panel"));
  await find("chat,chat,viewer,chat,chat,viewer,side-chat");
  await app.press("id:close-active");
  await app.waitUntil(() => state(app).startsWith("focus:chat"));
  await app.waitFor("id:viewer-surface");
  await find("chat,chat,viewer,chat,chat,viewer,side-chat,chat");

  // Focus mode hides the column: the chat takes the focus.
  await tap("id:viewer-surface");
  await app.waitUntil(() => state(app).startsWith("focus:panel"));
  await app.keyboard.press("mod+shift+f");
  await app.waitUntil(() => state(app).startsWith("focus:chat"));
  await find("chat,chat,viewer,chat,chat,viewer,side-chat,chat,chat");
  app.dispose();
});
test("a click on a control moves the focus too, and ⌘F follows", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app/last-route": SESSION } });
  await app.waitFor("id:chat-surface");
  await app.press("id:open-viewer");
  await app.waitFor("id:viewer-button");
  await app.press("id:viewer-button");
  await app.waitUntil(() => state(app).startsWith("focus:panel"));
  await app.keyboard.press("mod+f");
  await app.waitUntil(() => finds(app) === "viewer");
  await app.press("id:chat-button");
  await app.waitUntil(() => state(app).startsWith("focus:chat"));
  await app.keyboard.press("mod+f");
  await app.waitUntil(() => finds(app) === "viewer,chat");
  app.dispose();
});

test("switching panel tabs keeps recent tabs mounted: local state survives the round trip", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app/last-route": SESSION } });
  await app.waitFor("id:chat-surface");
  const presses = () => /pressed:(\d+)/.exec(app.texts().find((t) => t.startsWith("pressed:")) ?? "")?.[1] ?? "";
  await app.press("id:open-viewer");
  await app.waitFor("id:viewer-surface");
  await app.press("id:viewer-button");
  await app.press("id:viewer-button");
  await app.waitUntil(() => presses() === "2");
  // Away to the Side chat tab and back: the viewer body stayed mounted (hidden), so its
  // local count continues instead of restarting at a remount.
  await app.press("id:open-side-chat");
  await app.waitFor("id:side-chat-surface");
  await app.press("id:open-viewer");
  await app.waitFor("id:viewer-surface");
  await app.press("id:viewer-button");
  await app.waitUntil(() => presses() === "3");
  app.dispose();
});
