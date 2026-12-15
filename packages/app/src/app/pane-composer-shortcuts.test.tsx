// Composer shortcuts act on the pane the user is in (priority 100 for the framed main chat, 200 for a
// panel session while its pane is interactive):
// with a Side chat open in the side panel, Cmd+E focuses the panel composer only while the
// panel has the focus, and the main composer otherwise.
//   nsh test src/app/pane-composer-shortcuts.test.tsx
import { expect, open, test } from "nsh/test";
import { warmUp } from "../testing/warm-up";

const ENTRY = "../features/session/dev/Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1400, height: 850 };
const ROUTE_KEY = "@hoorse:dev/session-route";
/** Too narrow for a column beside the chat: the side panel is a bottom sheet over it. */
const NARROW = { platform: "macos" as const, width: 700, height: 850 };

await warmUp(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "ses_fx_timeline" } });
await warmUp(ENTRY, { ...NARROW, storage: { [ROUTE_KEY]: "ses_fx_timeline" } });
const MAIN = "id:message-input >> nth=0";
const PANEL = "id:message-input >> nth=1";
/** The Side chat's input by its subtree: where it sits among the inputs changes when the sheet remounts it. */
const SIDE_INPUT = "id:side-chat-session >> id:message-input";
const MAIN_INPUT = "id:session-screen >> id:message-input";

test("Cmd+E follows the focused pane between the main chat and a Side chat tab", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "ses_fx_timeline" } });
  await app.waitFor(MAIN);
  await app.waitFor("id:side-chat-availability");
  await app.waitUntil(() => app.enabled("id:side-chat-availability"));
  await app.press("id:side-chat-availability");
  await app.waitFor(PANEL);
  // Drafts in both composers, typed straight into each.
  await app.type(MAIN, "main draft");
  await app.type(PANEL, "side draft");
  expect(app.value(MAIN)).toContain("main draft");
  expect(app.value(PANEL)).toContain("side draft");
  // The Side chat took the panel focus as it opened: a typed character after Cmd+E lands in the
  // panel composer.
  await app.keyboard.press("mod+e");
  await app.keyboard.press("z");
  await app.waitUntil(() => (app.value(PANEL) ?? "").includes("z"));
  expect(app.value(MAIN)).not.toContain("z");
  // A press in the chat gives it the pane focus back: Cmd+E now lands in the main composer.
  await app.touch([{ id: 1, actions: [{ type: "down", target: "id:workspace-chat" }, { type: "up" }] }]);
  await app.keyboard.press("mod+e");
  await app.keyboard.press("q");
  await app.waitUntil(() => (app.value(MAIN) ?? "").includes("q"));
  expect(app.value(PANEL)).not.toContain("q");
  app.dispose();
});

/** Opens a Side chat beside the main chat: the panel takes the folder's focus as it opens. */
async function withSideChat() {
  const app = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "ses_fx_timeline" } });
  await app.waitFor(MAIN);
  await app.waitFor("id:side-chat-availability");
  await app.waitUntil(() => app.enabled("id:side-chat-availability"));
  await app.press("id:side-chat-availability");
  await app.waitFor(PANEL);
  return app;
}
const CHAT_PRESS = [{ id: 1, actions: [{ type: "down" as const, target: "id:workspace-chat" }, { type: "up" as const }] }];

test("the composer's mode and effort shortcuts act on the focused pane's composer only", async () => {
  const app = await withSideChat();
  // The mode shows in both composers ("Full access"); the effort ("High") only in the main chat's.
  const panelCount = (label: string) => app.count(`id:side-chat-session >> text:${label}`);
  const mainCount = (label: string) => app.count(`text:${label}`) - panelCount(label);
  expect(panelCount("Full access")).toBe(1);
  expect(mainCount("Full access")).toBe(1);
  expect(mainCount("High")).toBe(1);

  // The Side chat has the folder's focus: Shift+Tab cycles its mode, the main chat's keeps; the effort cycle
  // reaches no composer that shows an effort, so the main chat's stays.
  await app.keyboard.press("mod+e");
  await app.keyboard.press("shift+tab");
  await app.waitUntil(() => panelCount("Full access") === 0);
  expect(mainCount("Full access")).toBe(1);
  await app.keyboard.press("mod+shift+/");
  await app.wait(300);
  expect(mainCount("High")).toBe(1);

  // A press in the chat gives it the focus: now the main composer's mode and effort change, the Side chat's keep.
  const panelMode = app.count("id:side-chat-session >> text:Full access");
  await app.touch(CHAT_PRESS);
  await app.keyboard.press("mod+e");
  await app.keyboard.press("shift+tab");
  await app.waitUntil(() => mainCount("Full access") === 0);
  expect(panelCount("Full access")).toBe(panelMode);
  await app.keyboard.press("mod+shift+/");
  await app.waitUntil(() => mainCount("High") === 0);
  app.dispose();
});

test("Cmd+E reaches the Side chat in a reopened sheet, before any press inside it", async () => {
  // The default's coversChat (side-panel/panel.tsx SidePanelBody): the sheet's content is the focused pane
  // unless the focus is "none", so its composer takes shortcuts without a press inside the sheet first.
  const app = await open(ENTRY, { ...NARROW, storage: { [ROUTE_KEY]: "ses_fx_timeline" } });
  await app.waitFor(MAIN);
  await app.waitFor("id:side-chat-availability");
  await app.waitUntil(() => app.enabled("id:side-chat-availability"));
  await app.press("id:side-chat-availability");
  await app.waitFor("id:side-panel-sheet-header");
  await app.waitFor(PANEL);
  // Put the sheet down (the chat takes the folder's focus) and bring it back with the Side chat tab selected:
  // the folder's focus is still the chat's while the sheet covers it.
  await app.press("id:side-panel-sheet-close");
  await app.waitFor("id:side-panel-sheet-header", { state: "gone" });
  await app.keyboard.press("mod+l");
  await app.waitFor("id:side-panel-sheet-header");
  await app.keyboard.press("mod+e");
  await app.keyboard.press("z");
  await app.waitUntil(() => (app.value(SIDE_INPUT) ?? "").includes("z"));
  expect(app.value(MAIN_INPUT) ?? "").not.toContain("z");
  app.dispose();
});
