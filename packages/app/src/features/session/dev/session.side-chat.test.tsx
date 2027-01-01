// Side chats and subagent tabs in the side panel.
//   nsh test src/features/session/dev/session.side-chat.test.tsx
import { describe, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";

await warmUp("./Entry.tsx", { platform: "android", width: 412, height: 915, safeArea: { top: 24, bottom: 24 } });

describe("session.side-chat.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const FORKS_RECORD_KEY = "@hoorse:dev/session-forks-record";

  async function session(route: string = fixtureIds.longTimeline) {
    const app = await open("./Entry.tsx", { platform: "macos", width: 1440, height: 900, storage: { [ROUTE_KEY]: route } });
    await app.waitFor("id:session-screen");
    await app.waitFor("text:Finish the loop conversion and run the whole suite.");
    return app;
  }

  test("New Side chat forks the session into a side panel tab with its own chat; closing the tab archives it", async () => {
    const app = await session();
    await app.waitFor("id:side-chat-availability");
    await app.waitUntil(() => app.enabled("id:side-chat-availability"));
    await app.press("id:side-chat-availability");
    // The fork opens as the panel's selected tab, named "Side chat", and shows its own chat with a composer.
    await app.waitFor("id:side-chat-session");
    await app.waitFor("label:Close Side chat");
    expect(app.count("id:side-chat-session >> id:session-composer")).toBe(1);
    // The fork hides the history it inherited (`sideChatCreatedAt`): its stream starts empty.
    await app.waitFor("id:side-chat-session >> id:agent-stream-empty");
    expect(app.count("id:side-chat-session >> text:Finish the loop conversion and run the whole suite.")).toBe(0);
    // Only the route's session has the header: the side chat has none.
    expect(app.count("id:side-chat-session >> id:session-header")).toBe(0);
    await app.hover("label:Close Side chat");
    await app.press("label:Close Side chat");
    await app.waitUntil(() => app.count("id:side-chat-session") === 0);
    expect(app.count("label:Close Side chat")).toBe(0);
  });

  test("the side panel's New tab menu starts a Side chat through session.side-chat", async () => {
    const app = await session();
    await app.waitUntil(() => app.enabled("id:side-chat-availability"));
    await app.press("id:side-panel-toggle");
    await app.waitFor("id:side-panel-new-tab");
    await app.press("id:side-panel-new-tab");
    await app.waitFor("id:side-panel-new-side-chat");
    expect(app.enabled("id:side-panel-new-side-chat")).toBe(true);
    await app.press("id:side-panel-new-side-chat");
    await app.waitFor("id:side-chat-session");
    await app.waitFor("label:Close Side chat");
  });

  test("New Side chat waits for the session's first response", async () => {
    // A session with no messages.
    const app = await open("./Entry.tsx", { platform: "macos", width: 1440, height: 900, storage: { [ROUTE_KEY]: fixtureIds.untitled } });
    await app.waitFor("id:session-screen");
    await app.waitFor("id:side-chat-availability");
    await app.waitFor("id:agent-stream-empty");
    expect(app.enabled("id:side-chat-availability")).toBe(false);
    // The panel's New tab menu shows why (the action's `reason`, `sideChatReason`).
    await app.press("id:side-panel-toggle");
    await app.press("id:side-panel-new-tab");
    await app.waitFor("id:side-panel-new-side-chat");
    expect(app.enabled("id:side-panel-new-side-chat")).toBe(false);
    await app.waitFor("text:Available after the first response");
    expect(app.count("text:Available after the first response")).toBe(1);
    expect(app.count("text:No main chat to fork")).toBe(0);
  });

  test("a subagent opens in the side panel as a session tab; closing it archives nothing", async () => {
    using app = await open("./Entry.tsx", { platform: "macos", width: 1440, height: 900, storage: { [ROUTE_KEY]: fixtureIds.parent } });
    await app.waitFor("id:session-screen");
    await app.waitFor("id:subagents-track-header");
    await app.press("id:subagents-track-header");
    await app.waitFor(`id:subagents-track-row-${fixtureIds.childRunning}`);
    await app.press(`id:subagents-track-row-${fixtureIds.childRunning}`);
    // The child's chat shows in the panel, with its own composer and the parent pill; the route keeps the parent.
    await app.waitFor("id:side-chat-session");
    await app.waitFor("id:side-chat-session >> id:composer-parent-agent-pill");
    expect(app.count("id:side-chat-session >> id:session-header")).toBe(0);
    expect(app.count("id:session-screen")).toBe(1);
    expect(app.count("id:session-screen >> id:composer-parent-agent-pill")).toBe(0);
    // The tab's glyph carries the child's status (sessionActivityState): it is working, so the running ring.
    await app.waitFor("role:tab[Subagent: scan npm licenses] >> label:Agent running");
    // The tab is named after the child; it closes without asking.
    await app.waitFor("label:Close Subagent: scan npm licenses");
    await app.hover("label:Close Subagent: scan npm licenses");
    await app.press("label:Close Subagent: scan npm licenses");
    await app.waitUntil(() => app.count("id:side-chat-session") === 0);
    expect(app.dialogs()).toHaveLength(0);
  });

  test("a route naming a hidden child session opens its parent with the child in the side panel", async () => {
    // Deep links, notification taps and the restored route all pass
    // the session route, which substitutes the visible ancestor and panels the child.
    using app = await open("./Entry.tsx", { platform: "macos", width: 1440, height: 900, storage: { [ROUTE_KEY]: fixtureIds.childDone } });
    await app.waitFor("id:side-chat-session");
    await app.waitFor("id:side-chat-session >> id:composer-parent-agent-pill");
    // The main column is the parent's chat, not the child's.
    await app.waitFor("id:session-screen");
    expect(app.count("id:session-screen >> id:composer-parent-agent-pill")).toBe(0);
    expect(app.count("id:side-panel-tab-row")).toBe(1);
  });

  test("a route naming a Side chat of a Side chat opens the chat that lists it, with it in the side panel", async () => {
    // A notification tap: the fork's parent is the middle Side chat, and the route's session lists both.
    using app = await open("./Entry.tsx", { platform: "macos", width: 1440, height: 900, storage: { [ROUTE_KEY]: fixtureIds.agedDone, "@hoorse:dev/session-fixture": JSON.stringify({ nestedSideChat: true }) } });
    await app.waitFor("id:side-chat-session");
    await app.waitFor("id:session-screen");
    expect(app.count("id:side-panel-tab-row")).toBe(1);
    // The main column is the chat that lists it, not the Side chat on its own.
    await app.waitFor("id:session-screen >> text:How do events flow from the API to the workers?");
  });

  test("a managed Side chat's footer follows its latest answer: the second turn's question goes to the main chat", async () => {
    using app = await session();
    await app.waitFor("id:side-chat-availability");
    await app.waitUntil(() => app.enabled("id:side-chat-availability"));
    await app.press("id:side-chat-availability");
    await app.waitFor("id:side-chat-session");
    const input = "id:side-chat-session >> id:message-input";
    const answered = (count: number) => app.count("id:side-chat-session >> text:Done. I updated the retry loop and ran the suite:") === count;
    await app.type(input, "First question");
    await app.keyboard.press("enter");
    await app.waitUntil(() => answered(1));
    await app.waitFor("id:side-send-to-main");
    // A second turn: the footer shows the first answer while it runs, then the second (the stream snapshot is read
    // reactively, not once).
    await app.type(input, "Second question");
    await app.keyboard.press("enter");
    await app.waitUntil(() => answered(2), { timeout: 15_000 });
    // The footer reads the last turn outside the running one: it follows once the second turn has ended.
    await app.waitUntil(() => app.count("id:side-chat-session >> id:turn-working-indicator") === 0, { timeout: 15_000 });
    await app.press("id:side-send-to-main");
    await app.waitUntil(() => (app.value("id:message-input >> nth=0") ?? "").includes("From Side chat"));
    const main = app.value("id:message-input >> nth=0") ?? "";
    expect(main).toContain("Second question");
    expect(main).not.toContain("First question");
  });

  test("Back to parent from a full-screen child navigates to the parent's route", async () => {
    // use-parent-agent open: a framed (full-screen) child's pill has no panel scope and
    // navigates; the archived read-only open is the route that still shows a child full-screen.
    using app = await open("./Entry.tsx", { platform: "macos", width: 1440, height: 900, storage: { [ROUTE_KEY]: "archived:" + fixtureIds.childDone } });
    await app.waitFor("id:composer-parent-agent-pill");
    await app.press("id:composer-parent-agent-pill");
    await app.waitUntil(() => app.count("id:composer-parent-agent-pill") === 0);
    expect(app.count("id:side-chat-session")).toBe(0);
    await app.waitFor("id:session-screen");
  });

  test("Side chat from a focused managed child tab forks the child (palette)", async () => {
    using app = await open("./Entry.tsx", {
      platform: "macos",
      width: 1440,
      height: 900,
      storage: { [ROUTE_KEY]: fixtureIds.parent, "@hoorse:dev/session-palette": "1" },
    });
    await app.waitFor("id:session-screen");
    await app.waitFor("id:subagents-track-header");
    await app.press("id:subagents-track-header");
    await app.waitFor("id:subagents-track-row-" + fixtureIds.childDone);
    await app.press("id:subagents-track-row-" + fixtureIds.childDone);
    await app.waitFor("id:side-chat-session");
    // The fixture child has no turn yet: ask it one, so it has the first response a fork needs.
    await app.type("id:side-chat-session >> id:message-input", "Scan them");
    await app.keyboard.press("enter");
    await app.waitUntil(() => app.texts().some((text) => text.includes("Done. I updated the retry loop")));
    // Focus the panel (the child tab), then run Side chat from the Command Center.
    await app.touch([{ id: 1, actions: [{ type: "down", target: "id:side-chat-session" }, { type: "up" }] }]);
    await app.keyboard.press("mod+p");
    await app.waitFor("id:command-center-input");
    await app.type("id:command-center-input", "side chat");
    await app.waitFor("id:command-center-result-folder:session:side-chat");
    await app.keyboard.press("enter");
    // The child's fork opens as a Side chat tab; the route stays the parent. The host was asked to fork the child, not
    // the parent (the fixture's fork drops parentID, so the fork carries no pill to show it).
    await app.waitFor("label:Close Side chat");
    expect(JSON.parse(app.storage()[FORKS_RECORD_KEY] ?? "[]")).toEqual([fixtureIds.childDone]);
    expect(app.count("id:session-screen")).toBe(1);
  });

  test("Side chat from a child tab with no response yet is disabled with its reason (palette)", async () => {
    using app = await open("./Entry.tsx", {
      platform: "macos",
      width: 1440,
      height: 900,
      storage: { [ROUTE_KEY]: fixtureIds.parent, "@hoorse:dev/session-palette": "1" },
    });
    await app.waitFor("id:session-screen");
    await app.waitFor("id:subagents-track-header");
    await app.press("id:subagents-track-header");
    await app.waitFor("id:subagents-track-row-" + fixtureIds.childRunning);
    await app.press("id:subagents-track-row-" + fixtureIds.childRunning);
    await app.waitFor("id:side-chat-session");
    await app.touch([{ id: 1, actions: [{ type: "down", target: "id:side-chat-session" }, { type: "up" }] }]);
    await app.keyboard.press("mod+p");
    await app.waitFor("id:command-center-input");
    await app.type("id:command-center-input", "side chat");
    await app.waitUntil(() => app.texts().some((text) => text.includes("Available after the first response")));
    app.dispose();
  });
});
