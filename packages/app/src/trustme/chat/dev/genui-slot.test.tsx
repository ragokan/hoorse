// Trustme's GenUI slot in the agent page's timeline (src/trustme/genui/slot.tsx): a chat with a card opens. A slot that
// started empty on every mount and grew when its renderer arrived changed its row's height each time, and the timeline
// mounted the row again, a loop that froze the chat. Run from packages/app: nsh test src/trustme/chat/dev/genui-slot.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { PACKING_SESSION_ID, startLiveTool } from "./picture-chat";

const ROUTE_KEY = "@hoorse:app/last-route";
// fixture.ts's MAIN_SESSION_ID (the core fixture's needsPermission session) and its answer above the split-cost widget.
// The test runner can't bundle the fixture core, so they are written out here.
const MAIN_SESSION_ID = "ses_fx_permission";
const ANSWER = "Three ways it is 14 each, with the tip in.";

test("phone: the main chat with its widget card opens and settles", async () => {
  using app = await open("./Entry.tsx", {
    platform: "ios",
    storage: { [ROUTE_KEY]: JSON.stringify({ kind: "session", hostId: "local", sessionId: MAIN_SESSION_ID }) },
    colorScheme: "dark",
  });
  await app.waitFor(`text:${ANSWER}`, { timeout: 20_000 });
  await app.wait(1500);
  expect(app.count(`text:${ANSWER}`)).toBeGreaterThan(0);
  expect(app.count("text:Hoorse ran into a problem.")).toBe(0);
});

async function startPacking(): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform: "ios",
    storage: { [ROUTE_KEY]: JSON.stringify({ kind: "session", hostId: "local", sessionId: PACKING_SESSION_ID }) },
    colorScheme: "dark",
  });
  await app.waitFor("id:trustme-pictures", { timeout: 20_000 });
  return app;
}

test("a widget written live says it is being drawn, and its page opens once its HTML is there", async () => {
  using app = await startPacking();
  const play = await startLiveTool(app, "w_live", "show_widget");
  await app.waitFor("id:genui-widget-w_live", { timeout: 10_000 });
  expect(app.count("id:genui-widget-page-w_live")).toBe(0);
  expect(app.texts("id:genui-widget-note-w_live")).toEqual(["The widget is still being drawn."]);
  await play("session.tool.called", { input: { title: "Bags", html: "<p>Two bags</p>" }, executed: true });
  await app.waitFor("id:genui-widget-page-w_live");
  expect(app.count("id:genui-widget-note-w_live")).toBe(0);
});

test("an edit written live never says it failed; one that does not apply says so when it is done", async () => {
  using app = await startPacking();
  const play = await startLiveTool(app, "w_edit", "edit_widget");
  await app.waitFor("id:genui-widget-w_edit", { timeout: 10_000 });
  expect(app.texts("id:genui-widget-note-w_edit")).toEqual(["The widget is still being drawn."]);
  await play("session.tool.called", { input: { title: "Bags", edits: [{ old: "Two", new: "Three" }] }, executed: true });
  await play("session.tool.failed", { error: { type: "failed", message: "No such widget" } });
  await app.waitFor("text:Bags could not be updated.");
});
