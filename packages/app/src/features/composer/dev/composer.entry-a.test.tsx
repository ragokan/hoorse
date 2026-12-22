// Merged into this file: each former file keeps its tests under its own describe.
// Run: nsh test src/features/composer/dev/composer.entry-a.test.tsx
import { describe, type App, expect, open, test } from "nsh/test";
import { lineHeightOf } from "../../../ui";
import { composerToolbarGeometry } from "../logic/geometry";
import { callLog } from "./call-log";

describe("composer.test", () => {
  const ENTRY = "./Entry.tsx";
  const WINDOW = { clock: {}, platform: "macos" as const, width: 1200, height: 800 };
  const ROUTE_KEY = "@hoorse:dev/composer-route";
  const SESSION_ACTIONS_KEY = "@hoorse:dev/composer-session-actions";
  const DRAFT_KEY = `@hoorse:draft:${JSON.stringify(["local", "ses_fx_idle"])}`;

  const { calls, find, waitForCall } = callLog();

  test("Enter sends the prompt and clears the input", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    // Empty and idle: no send button.
    expect(app.count("id:message-input-send-button")).toBe(0);
    await app.type("id:message-input", "Hello there");
    await app.waitFor("id:message-input-send-button");
    await app.keyboard.press("enter");
    const prompt = await waitForCall(app, "POST", "/api/session/ses_fx_idle/prompt");
    expect(prompt.body?.text).toBe("Hello there");
    expect(prompt.body?.delivery).toBe("steer");
    // The shown selection is pinned before the first send (variant and Full access rules).
    expect(find(app, "POST", "/api/session/ses_fx_idle/model")[0]?.body).toEqual({
      model: { providerID: "anthropic", id: "claude-sonnet-5-5", variant: "high" },
    });
    expect(find(app, "PATCH", "/api/session/ses_fx_idle")[0]?.body).toEqual({
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    });
    await app.waitUntil(() => app.value("id:message-input") === "");
    await app.waitFor("text:› Hello there");
    app.dispose();
  });

  test("Shift+Enter is a newline; the send button sends", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "First line");
    await app.keyboard.press("shift+enter");
    await app.type("id:message-input", "Second line");
    expect(app.value("id:message-input")).toBe("First line\nSecond line");
    expect(find(app, "POST", "/api/session/ses_fx_idle/prompt").length).toBe(0);
    await app.press("id:message-input-send-button");
    const prompt = await waitForCall(app, "POST", "/api/session/ses_fx_idle/prompt");
    expect(prompt.body?.text).toBe("First line\nSecond line");
    app.dispose();
  });

  // A file copied in Finder carries its name as text too; the Mac's own paste would type it.
  test("pasting copied files types none of their names, and text pasted with a file is kept", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "look at ");
    const report = "file:///Users/demo/my%20report.pdf";
    const data = "file:///Users/demo/data.csv";
    await app.paste("id:message-input", { text: "my report.pdf", uris: [report] });
    await app.paste("id:message-input", { text: "my report.pdf\rdata.csv", uris: [report, data] });
    await app.paste("id:message-input", { text: "/Users/demo/data.csv", uris: [data] });
    expect(app.value("id:message-input")).toBe("look at ");
    await app.paste("id:message-input", { text: "the numbers,", uris: [data] });
    await app.paste("id:message-input", { text: " and data.csv again" });
    await app.waitUntil(() => app.value("id:message-input") === "look at the numbers, and data.csv again");
    app.dispose();
  });

  // The Mod+Enter send shortcut was removed: a saved value is cleared on load, and Enter sends.
  test("a saved Mod+Enter send shortcut is ignored: Enter sends and adds no newline", async () => {
    const app = await open(ENTRY, {
      ...WINDOW,
      storage: { "@hoorse:app/device-settings": JSON.stringify({ sendShortcut: "mod-enter" }) },
    });
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "One");
    await app.keyboard.press("enter");
    const prompt = await waitForCall(app, "POST", "/api/session/ses_fx_idle/prompt");
    expect(prompt.body?.text).toBe("One");
    app.dispose();
  });

  test("Stop checks for automatic resumes before interrupting a running session", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "session:ses_fx_working" } });
    await app.waitFor("id:message-input-stop-button");
    // The composer reads the session's automatic resumes while it shows (usePoolResumeControls); Stop reads them
    // again before it interrupts.
    await app.waitUntil(() => find(app, "GET", "/api/experimental/automation").length > 0);
    await app.wait(100);
    const pressedAt = calls(app).length;
    await app.press("id:message-input-stop-button");
    const interruptPath = "/api/session/ses_fx_working/interrupt";
    await waitForCall(app, "POST", interruptPath);
    const log = calls(app);
    expect(
      log
        .slice(pressedAt, log.findIndex((call) => call.path === interruptPath))
        .filter((call) => call.method === "GET" && call.path === "/api/experimental/automation")
        .map((call) => call.query?.sessionID),
      // The cancel reads them before and after deleting; the composer's observed read refreshes after it.
    ).toEqual(["ses_fx_working", "ses_fx_working", "ses_fx_working"]);
    app.dispose();
  });

  test("Send and Stop are 28 pt discs (accent; palette red 600); the editor is two content lines tall empty and grows with its text", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    // Two lines of the content type scale at the Mac's default content size (1.62 × 15.5 rounds to 25); with 11 over
    // it, an 8 pt gap, the 28 pt toolbar, 7 under it and the border, the surface is 2 × 25 + 56 = 106.
    const line = lineHeightOf(15.5, "content");
    expect(line).toBe(25);
    expect(app.layout("id:message-input")!.height).toBe(2 * line);
    expect(app.layout("id:message-input-surface")!.height).toBe(2 * line + 11 + 8 + 28 + 7 + 2);
    // The 8 pt gap between the editor and the control row, empty at the two-line minimum.
    const gapEmpty = () => app.layout("id:message-input-toolbar")!.y - (app.layout("id:message-input")!.y + app.layout("id:message-input")!.height);
    expect(gapEmpty()).toBe(8);
    expect(app.layout("id:message-input-toolbar")?.height).toBe(28);
    // Pointer sizing: the context ring's frame stays 28 pt like the send disc; Attach is 24 with 2 pt of slop.
    const pointer = composerToolbarGeometry(false, false);
    expect([pointer.disc, pointer.ring, pointer.ringStroke, pointer.slop]).toEqual([28, 16, 1.75, undefined]);
    expect([pointer.attachDisc, pointer.attachGlyph, pointer.attachSlop, pointer.attachGap]).toEqual([24, 12, 2, 4]);
    // Pointer picker glyphs 15, carets 13, row 28; the 14 pt picker label fits the row's vertical rhythm.
    expect([pointer.row, pointer.glyph, pointer.iconGlyph, pointer.caret]).toEqual([28, 15, 15, 13]);
    expect(pointer.ring).toBeLessThan(pointer.disc);
    expect(pointer.attachDisc).toBeLessThan(pointer.disc);
    for (const [id, size] of [["message-input-attach-button", 24], ["context-window-meter", 28]] as const) {
      const frame = app.layout(`id:${id}`)!;
      expect([frame.width, frame.height]).toEqual([size, size]);
    }
    // The + takes the toolbar's 4 pt gap before the model chip, like the gaps between the other controls.
    const attach = app.layout("id:message-input-attach-button")!;
    expect(attach.width + 2 * (pointer.attachSlop ?? 0)).toBe(28);
    const chip = app.layout("id:combined-model-selector")!;
    expect(chip.x - (attach.x + attach.width)).toBe(4);
    await app.type("id:message-input", "One");
    await app.waitFor("id:message-input-send-button-disc");
    const send = app.layout("id:message-input-send-button-disc")!;
    expect([send.width, send.height]).toEqual([28, 28]);
    expect(app.viewStyle("id:message-input-send-button-disc")!.backgroundColor).toBeTruthy();
    for (const line of ["Two", "Three", "Four", "Five"]) {
      await app.keyboard.press("shift+enter");
      await app.type("id:message-input", line);
    }
    await app.waitUntil(() => app.layout("id:message-input")!.height > 2 * line);
    // The gap stays under the last typed line as the field grows.
    expect(gapEmpty()).toBe(8);
    // At most half the window (400) before it scrolls.
    expect(app.layout("id:message-input")!.height).toBeLessThanOrEqual(400);
    app.dispose();

    const working = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "session:ses_fx_working" } });
    await working.waitFor("id:message-input-stop-button-disc");
    const stop = working.layout("id:message-input-stop-button-disc")!;
    // Ink & Signal: a 30 pt rounded square with a pointer (a 40 pt disc on touch), 2 over the 28 pt row's height.
    expect([stop.width, stop.height]).toEqual([30, 30]);
    expect(working.viewStyle("id:message-input-stop-button-disc")!.backgroundColor).toBe("#fc618dff");
    expect(working.accessibility("id:message-input-stop-button")?.label).toBe("Stop agent");
    working.dispose();
  });

  test("the editor's least height follows the content size setting", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app-settings": JSON.stringify({ contentFontSize: 18 }) } });
    await app.waitFor("id:message-input");
    const line = lineHeightOf(18, "content");
    expect(line).toBe(29);
    expect(app.layout("id:message-input")!.height).toBe(2 * line);
    app.dispose();
  });

  test("the queue track lists the queued prompt; Send now steers it", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "session:ses_fx_working" } });
    await app.waitFor("id:composer-queue-track");
    await app.waitFor("text:Also add a test for the 30 s cap.");
    // Editing a queued prompt is not ported: the button shows, disabled.
    expect(app.enabled("label:Edit queued message")).toBe(false);
    await app.press("label:Send queued message now");
    const patch = await waitForCall(app, "PATCH", /^\/api\/session\/ses_fx_working\/inbox\/[^/]+$/);
    expect(patch.body).toEqual({ delivery: "steer" });
    app.dispose();
  });

  test("the queue lists a message from another chat with its sender, and Send now steers it", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "session:ses_fx_working", "@hoorse:dev/composer-peer": "Billing migration" } });
    await app.waitFor("id:composer-queued-message-msg_peer_queued");
    await app.waitFor("id:composer-queued-message-msg_peer_queued >> text:From Billing migration");
    await app.waitFor("id:composer-queued-message-msg_peer_queued >> text:The migration is merged: rebase before you go on.");
    await app.press("id:composer-queued-send-msg_peer_queued");
    const patch = await waitForCall(app, "PATCH", /^\/api\/session\/ses_fx_working\/inbox\/msg_peer_queued$/);
    expect(patch.body).toEqual({ delivery: "steer" });
    app.dispose();
  });

  test("a steer left behind by Stop waits as Not sent yet: Send now goes through the queue, Remove cancels it", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "session:ses_fx_working" } });
    await app.waitFor("id:composer-queue-track");
    const inbox = /^\/api\/session\/ses_fx_working\/inbox\/[^/]+$/;
    const steerAndStop = async (text: string, nth: number) => {
      await app.type("id:message-input", text);
      await app.keyboard.press("enter");
      const prompt = await waitForCall(app, "POST", "/api/session/ses_fx_working/prompt", nth);
      await app.waitUntil(() => app.value("id:message-input") === "");
      await app.press("id:message-input-stop-button");
      await app.waitFor("text:Not sent yet");
      return prompt.body!.id as string;
    };
    const first = await steerAndStop("Check the zero case too", 1);
    expect(app.count("text:Not sent yet")).toBe(1);
    // Only the unsent row has Remove; a queued one keeps Edit (disabled) and Send now.
    expect(app.count("label:Remove message")).toBe(1);
    expect(app.count("id:composer-queue-first")).toBe(1);
    await app.press(`id:composer-queued-send-${first}`);
    await waitForCall(app, "PATCH", inbox, 2);
    expect(find(app, "PATCH", inbox).map((call) => call.body)).toEqual([{ delivery: "queue" }, { delivery: "steer" }]);
    await app.waitFor("text:Not sent yet", { state: "gone" });
    app.dispose();
  });

  test("Remove drops an unsent steer and looks it up, since a cancel answers OK for a sent one", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "session:ses_fx_working" } });
    await app.waitFor("id:composer-queue-track");
    await app.type("id:message-input", "Never mind this one");
    await app.keyboard.press("enter");
    const prompt = await waitForCall(app, "POST", "/api/session/ses_fx_working/prompt");
    await app.waitUntil(() => app.value("id:message-input") === "");
    await app.press("id:message-input-stop-button");
    await app.waitFor("text:Not sent yet");
    await app.press("label:Remove message");
    const id = prompt.body!.id as string;
    await waitForCall(app, "DELETE", `/api/session/ses_fx_working/inbox/${id}`);
    await waitForCall(app, "GET", `/api/session/ses_fx_working/message/${id}`);
    await app.waitFor("text:Not sent yet", { state: "gone" });
    app.dispose();
  });

  test("a failed session action shows a red alert above the editor and clears on send", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { [SESSION_ACTIONS_KEY]: "true" } });
    await app.waitFor("id:message-input");
    await app.press("id:dev-rewind-error");
    const error = "id:composer-send-error";
    await app.waitFor(error);
    expect(app.texts()).toContain("Could not rewind to that message.");
    expect(app.shows("text:Rewinding failed: Could not rewind to that message.")).toBe(false);
    expect(app.accessibility(error)?.role).toBe("alert");
    expect(app.spanStyle("text:Could not rewind to that message.")).toMatchObject({ color: "#ef4444ff", fontSize: 13, fontWeight: 300 });
    const alert = app.layout(error)!;
    const surface = app.layout("id:message-input-surface")!;
    expect(app.viewStyle("id:message-input-surface")?.backgroundColor).toBe("#202020ff");
    expect(alert.x).toBe(surface.x);
    expect(surface.y - (alert.y + alert.height)).toBe(12);
    await app.type("id:message-input", "Continue");
    await app.keyboard.press("enter");
    await waitForCall(app, "POST", "/api/session/ses_fx_idle/prompt");
    await app.waitFor(error, { state: "gone" });
    app.dispose();
  });

  test("a refused send keeps the text and says why; sending again retries the same message", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:dev/composer-fail-create": "prompt" } });
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "Hello again");
    await app.keyboard.press("enter");
    await app.waitFor("id:composer-send-error");
    expect(app.texts()).toContain("First prompt was refused.");
    expect(app.value("id:message-input")).toBe("Hello again");
    await app.keyboard.press("enter");
    await waitForCall(app, "POST", "/api/session/ses_fx_idle/prompt", 2);
    await app.waitUntil(() => app.value("id:message-input") === "");
    const [first, second] = find(app, "POST", "/api/session/ses_fx_idle/prompt");
    expect(second!.body).toEqual(first!.body);
    expect(first!.body?.id).toMatch(/^msg_/);
    app.dispose();
  });

  test("Alt+Enter on a refused send retries it rather than queueing a copy", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "session:ses_fx_working", "@hoorse:dev/composer-fail-create": "prompt" } });
    await app.waitFor("id:message-input-stop-button");
    await app.type("id:message-input", "Also cover the zero case");
    await app.keyboard.press("enter");
    await app.waitFor("id:composer-send-error");
    await app.keyboard.press("alt+enter");
    await waitForCall(app, "POST", "/api/session/ses_fx_working/prompt", 2);
    await app.waitUntil(() => app.value("id:message-input") === "");
    const [first, second] = find(app, "POST", "/api/session/ses_fx_working/prompt");
    expect(second!.body).toEqual(first!.body);
    expect(first!.body?.delivery).toBe("steer");
    app.dispose();
  });

  test("while running, Enter steers and Mod+Enter queues", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "session:ses_fx_working" } });
    await app.waitFor("id:message-input-stop-button");
    await app.type("id:message-input", "Also cover the zero case");
    await app.keyboard.press("enter");
    const steer = await waitForCall(app, "POST", "/api/session/ses_fx_working/prompt");
    expect(steer.body?.text).toBe("Also cover the zero case");
    expect(steer.body?.delivery).toBe("steer");
    await app.waitUntil(() => app.value("id:message-input") === "");
    await app.type("id:message-input", "And the negative case");
    await app.keyboard.press("mod+enter");
    await app.waitUntil(() => find(app, "POST", "/api/session/ses_fx_working/prompt").length === 2);
    const queued = find(app, "POST", "/api/session/ses_fx_working/prompt")[1]!;
    expect(queued.body?.text).toBe("And the negative case");
    expect(queued.body?.delivery).toBe("queue");
    app.dispose();
  });

  test("Up on an empty input recalls the last prompt; Down returns", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "");
    await app.keyboard.press("up");
    await app.waitUntil(() => app.value("id:message-input") === "How do events flow from the API to the workers?");
    await app.keyboard.press("down");
    await app.waitUntil(() => app.value("id:message-input") === "");
    app.dispose();
  });

  test("the draft is saved per session and restored", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "Half a thought");
    await app.waitUntil(() => (app.storage()[DRAFT_KEY] ?? "").includes("Half a thought"));
    const saved = JSON.parse(app.storage()[DRAFT_KEY]!) as { state: { text: string }; version: number };
    expect(saved.state.text).toBe("Half a thought");
    expect(saved.version).toBe(0);
    app.dispose();

    const again = await open(ENTRY, { ...WINDOW, storage: { [DRAFT_KEY]: JSON.stringify(saved) } });
    await again.waitFor("id:message-input");
    await again.waitUntil(() => again.value("id:message-input") === "Half a thought");
    // Another session has its own (empty) draft.
    again.dispose();
    const other = await open(ENTRY, { ...WINDOW, storage: { [DRAFT_KEY]: JSON.stringify(saved), [ROUTE_KEY]: "session:ses_fx_review" } });
    await other.waitFor("id:message-input");
    await other.wait(100);
    expect(other.value("id:message-input")).toBe("");
    other.dispose();
  });

  test("the dock slot renders above the input", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:dev-dock");
    const dock = app.layout("id:dev-dock");
    const input = app.layout("id:message-input");
    expect((dock?.y ?? 0) + (dock?.height ?? 0) <= (input?.y ?? 0)).toBe(true);
    app.dispose();
  });

  test("the composer and its dock follow every chat width setting", async () => {
    for (const [chatWidth, cap] of [["standard", 900], ["wide", 1040], ["wider", 1240], ["full", null]] as const) {
      const app = await open(ENTRY, {
        ...WINDOW,
        width: 1600,
        height: 900,
        storage: { "@hoorse:app-settings": JSON.stringify({ chatWidth }) },
      });
      await app.waitFor("id:message-input-surface");
      const outer = app.layout("id:session-composer")!;
      const surface = app.layout("id:message-input-surface")!;
      const dock = app.layout("id:dev-dock")!;
      const available = outer.width - 32;
      const width = cap === null ? available : Math.min(cap, available);
      const x = outer.x + 16 + (available - width) / 2;
      expect([surface.x, surface.width]).toEqual([x, width]);
      expect([dock.x, dock.width]).toEqual([x, width]);
      app.dispose();
    }
  });
});

describe("focus-hint.test", () => {
  const ENTRY = "./Entry.tsx";
  const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
  const HINT = "id:message-input-focus-hint";

  test("a wide editor shows the hint at its top right, clear of the placeholder", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor(HINT);
    const hint = app.layout(HINT)!;
    const input = app.layout("id:message-input")!;
    expect(hint.x + hint.width).toBe(input.x + input.width);
    expect(hint.y).toBe(input.y);
    // The hint is the chord's two keycaps and "to focus"; the measuring copy of the placeholder stays out of what is on screen.
    expect(app.texts().filter((text) => text === "to focus").length).toBe(1);
    expect(app.texts().includes("⌘") && app.texts().includes("E")).toBe(true);
    expect(app.texts().includes("Message, @files, $skills, /commands")).toBe(false);
    app.dispose();
  });

  test("while the window isn't key the input shows at rest: the hint", async () => {
    // The focused textarea blurs when its window loses the focus and is focused again on return
    // (handleInputBlur / handleInputFocus): the hint shows, then goes again.
    const app = await open(ENTRY, WINDOW);
    await app.waitFor(HINT);
    await app.keyboard.press("mod+e");
    await app.waitFor(HINT, { state: "gone" });
    await app.setLifecycle("inactive");
    await app.waitFor(HINT);
    await app.setLifecycle("active");
    await app.waitFor(HINT, { state: "gone" });
    // The input kept its focus: a key goes in without a press.
    await app.keyboard.press("x");
    expect(app.value("id:message-input")).toBe("x");
    app.dispose();
  });

  test("the placeholder is the mockup's short copy at every width; in a narrow pane it gives way to the hint", async () => {
    // The mockup's `.ph` reads "Message, @files, $skills, /commands" on the Mac as on the phone.
    const full = await open(ENTRY, WINDOW);
    await full.waitFor("id:message-input");
    expect(full.count("text:Message, @files, $skills, /commands")).toBeGreaterThan(0);
    full.dispose();
    const app = await open(ENTRY, { clock: {}, ...WINDOW, storage: { "@hoorse:dev/composer-pane-width": "400" } });
    await app.waitFor("id:message-input");
    expect(app.layout("id:message-input")!.width).toBeLessThan(400);
    expect(app.count("text:Message, @files, $skills, /commands")).toBeGreaterThan(0);
    // At 334 wide the placeholder reaches the hint, which gives way.
    await app.wait(100);
    expect(app.count(HINT)).toBe(0);
    app.dispose();
    // A wider pane, with room for both.
    const wider = await open(ENTRY, { clock: {}, ...WINDOW, storage: { "@hoorse:dev/composer-pane-width": "490" } });
    await wider.waitFor("id:message-input");
    expect(wider.layout("id:message-input")!.width).toBeLessThan(490);
    expect(wider.count("text:Message, @files, $skills, /commands")).toBeGreaterThan(0);
    await wider.waitFor(HINT);
    wider.dispose();
  });
});

describe("queue-first.test", () => {
  const ENTRY = "./Entry.tsx";
  const ROUTE_KEY = "@hoorse:dev/composer-route";
  const FAIL_CANCELS_KEY = "@hoorse:dev/composer-fail-cancels";
  const JOURNAL_KEY = `@hoorse:queue-cleanup:${JSON.stringify(["local", "ses_fx_working"])}`;
  const WORKING = { clock: {}, platform: "macos" as const, width: 1200, height: 800, storage: { [ROUTE_KEY]: "session:ses_fx_working" } };
  const QUEUED = "Also add a test for the 30 s cap.";

  const { calls } = callLog();

  const prompts = (app: App) => calls(app).filter((call) => call.method === "POST" && call.path === "/api/session/ses_fx_working/prompt");
  const cancels = (app: App) => calls(app).filter((call) => call.method === "DELETE" && /^\/api\/session\/ses_fx_working\/inbox\//.test(call.path));
  const queuedRows = (app: App) => app.texts().filter((text) => text === QUEUED || text === "Hotfix the parser first");

  test("Queue first admits the draft ahead of the queued prompt and cancels the original", async () => {
    const app = await open(ENTRY, WORKING);
    await app.waitFor(`text:${QUEUED}`);
    await app.waitFor("id:composer-queue-first");
    // Nothing to send yet.
    expect(app.enabled("id:composer-queue-first")).toBe(false);
    await app.type("id:message-input", "Hotfix the parser first");
    await app.waitUntil(() => app.enabled("id:composer-queue-first"));
    // Above the queued prompts, at the column's right edge.
    const button = app.layout("id:composer-queue-first")!;
    const track = app.layout("id:composer-queue-track")!;
    expect(button.y + button.height <= track.y).toBe(true);
    expect(Math.abs(button.x + button.width - (track.x + track.width)) < 1).toBe(true);
    await app.press("id:composer-queue-first");
    await app.waitUntil(() => cancels(app).length === 1);
    const [first, copy] = prompts(app);
    expect(first!.body).toMatchObject({ text: "Hotfix the parser first", delivery: "queue", resume: true });
    expect(copy!.body).toMatchObject({ text: QUEUED, delivery: "queue", resume: false });
    expect(first!.body!.id).not.toBe(copy!.body!.id);
    expect(cancels(app)[0]!.path).not.toContain(String(copy!.body!.id));
    // The new prompt is first in the queue; the draft is empty; the journal is cleared.
    await app.waitUntil(() => queuedRows(app).length === 2);
    expect(queuedRows(app)).toEqual(["Hotfix the parser first", QUEUED]);
    expect(app.value("id:message-input")).toBe("");
    await app.waitUntil(() => app.storage()[JOURNAL_KEY] === undefined);
    app.dispose();
  });

  test("Alt+Enter queues first while a turn runs; on an idle session it sends", async () => {
    const app = await open(ENTRY, WORKING);
    await app.waitFor(`text:${QUEUED}`);
    await app.type("id:message-input", "Hotfix the parser first");
    await app.keyboard.press("alt+enter");
    await app.waitUntil(() => cancels(app).length === 1);
    expect(prompts(app)[0]!.body).toMatchObject({ text: "Hotfix the parser first", resume: true });
    app.dispose();

    const idle = await open(ENTRY, { clock: {}, platform: "macos", width: 1200, height: 800 });
    await idle.waitFor("id:message-input");
    expect(idle.count("id:composer-queue-first")).toBe(0);
    await idle.type("id:message-input", "Just send it");
    await idle.keyboard.press("alt+enter");
    await idle.waitUntil(() => calls(idle).some((call) => call.path === "/api/session/ses_fx_idle/prompt"));
    const sent = calls(idle).find((call) => call.path === "/api/session/ses_fx_idle/prompt")!;
    expect(sent.body).toMatchObject({ text: "Just send it", delivery: "steer" });
    expect(sent.body?.resume).toBeUndefined();
    idle.dispose();
  });

  test("Queue first refuses a native command and keeps the draft", async () => {
    const app = await open(ENTRY, WORKING);
    await app.waitFor(`text:${QUEUED}`);
    await app.type("id:message-input", "/review ");
    await app.waitUntil(() => app.enabled("id:composer-queue-first"));
    await app.press("id:composer-queue-first");
    await app.waitUntil(() => app.texts().includes("Queue first is unavailable for commands. Use Steer or Queue."));
    expect(app.value("id:message-input")).toBe("/review ");
    expect(prompts(app).length).toBe(0);
    expect(calls(app).some((call) => call.method === "POST" && call.path.endsWith("/command"))).toBe(false);
    app.dispose();
  });

  test("Queue first refuses any leading /name, known or not, without reading the commands", async () => {
    const app = await open(ENTRY, WORKING);
    await app.waitFor(`text:${QUEUED}`);
    // Text after the name closes the list, so the command catalog is never read for it.
    await app.type("id:message-input", "/nosuch now");
    await app.waitUntil(() => app.enabled("id:composer-queue-first"));
    const reads = calls(app).filter((call) => call.method === "GET" && call.path === "/api/command").length;
    await app.press("id:composer-queue-first");
    await app.waitUntil(() => app.texts().includes("Queue first is unavailable for commands. Use Steer or Queue."));
    expect(app.value("id:message-input")).toBe("/nosuch now");
    expect(prompts(app).length).toBe(0);
    expect(calls(app).filter((call) => call.method === "GET" && call.path === "/api/command").length).toBe(reads);
    app.dispose();
  });

  test("a failed cleanup shows its note and Retry; Queue first waits for it", async () => {
    const app = await open(ENTRY, { ...WORKING, storage: { ...WORKING.storage, [FAIL_CANCELS_KEY]: "1" } });
    await app.waitFor(`text:${QUEUED}`);
    await app.type("id:message-input", "Hotfix the parser first");
    await app.keyboard.press("alt+enter");
    await app.waitFor("id:composer-queue-cleanup-retry");
    expect(app.texts()).toContain("Finishing queue reorder…");
    // The accepted prompt left the composer; the journal holds the pending cancel.
    expect(app.value("id:message-input")).toBe("");
    expect(JSON.parse(app.storage()[JOURNAL_KEY]!)).toMatchObject({ kind: "cancel" });
    expect(app.enabled("id:composer-queue-first")).toBe(false);
    await app.type("id:message-input", "Another one");
    await app.keyboard.press("alt+enter");
    await app.waitUntil(() => app.texts().includes("Finish the queue reorder before queueing first again."));
    expect(app.value("id:message-input")).toBe("Another one");
    await app.press("id:composer-queue-cleanup-retry");
    await app.waitFor("id:composer-queue-cleanup", { state: "gone" });
    expect(app.storage()[JOURNAL_KEY]).toBeUndefined();
    await app.waitUntil(() => queuedRows(app).length === 2);
    expect(queuedRows(app)).toEqual(["Hotfix the parser first", QUEUED]);
    app.dispose();
  });
});

describe("draft-toggle.test", () => {
  const ENTRY = "./DraftToggleEntry.tsx";
  const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
  const ROUTE_KEY = "@hoorse:dev/draft-toggle-route";
  const PROMPT_POST = /^\/api\/session\/[^/]+\/prompt$/;

  const { calls } = callLog("@hoorse:dev/draft-toggle-calls");

  const posts = (app: App, path: string | RegExp) =>
    calls(app).filter((call) => call.method === "POST" && (typeof path === "string" ? call.path === path : path.test(call.path)));

  test("unmounting the session composer releases its draft prompt: a later send refuses and posts nothing", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "Hello there");
    await app.waitFor("id:message-input-send-button");
    await app.press("id:draft-toggle");
    await app.waitUntil(() => app.count("id:message-input") === 0);
    await app.press("id:draft-send");
    await app.waitUntil(() => app.shows("send=false Open the session to send this prompt."));
    expect(app.shows("send=false Open the session to send this prompt.")).toBe(true);
    expect(posts(app, PROMPT_POST).length).toBe(0);
    app.dispose();
  });

  test("unmounting the new session screen releases its draft prompt: a later send refuses and creates nothing", async () => {
    const app = await open(ENTRY, { clock: {}, ...WINDOW, storage: { [ROUTE_KEY]: "new" } });
    await app.waitFor("id:new-workspace-screen");
    await app.type("id:message-input", "First prompt");
    await app.waitUntil(() => app.shows("draft-ready"));
    await app.press("id:draft-toggle");
    await app.waitUntil(() => app.count("id:new-workspace-screen") === 0);
    await app.press("id:draft-send");
    await app.waitUntil(() => app.shows("send=false Open the session to send this prompt."));
    expect(app.shows("send=false Open the session to send this prompt.")).toBe(true);
    expect(posts(app, "/api/session").length).toBe(0);
    expect(posts(app, PROMPT_POST).length).toBe(0);
    app.dispose();
  });
});

describe("composer.screenshots.test (salvaged assertions)", () => {
  const ENTRY = "./Entry.tsx";

  // The iOS bottom-sheet branch; model-picker.test covers the macOS dialog.
  test("the model toggle shortcut can close compact agent settings", async () => {
    const app = await open(ENTRY, { clock: {}, platform: "ios", width: 430, height: 860 });
    try {
      await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
      await app.waitFor("id:combined-model-selector");
      await app.press("id:combined-model-selector");
      await app.waitFor("id:agent-settings-bottom-sheet");
      await app.keyboard.press("mod+/");
      await app.waitUntil(() => !app.shows("id:agent-settings-bottom-sheet"));
    } finally {
      app.dispose();
    }
  });
});
