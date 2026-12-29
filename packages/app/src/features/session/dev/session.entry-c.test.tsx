// Merged from several test files: each former file keeps its tests under its own describe.
// Run: nsh test src/features/session/dev/session.entry-c.test.tsx
import { describe, expect, open, test, type App } from "nsh/test";
import { fixtureIds, FOLDERS } from "../../../core/fixtures";
import { formatTimeOfDay } from "../../../core/time";
import { inView, last } from "../../timeline/dev/test-support";

describe("session.command-hints.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const FIXTURE_KEY = "@hoorse:dev/session-fixture";
  const HINT_REPLY = "ses_tl_hint_reply";
  // theme.json: accent-bright (a link) and foreground.
  const LINK = "#fce566ff";
  const FOREGROUND = "#e7e7e7ff";

  async function session(route: string, fixture: Record<string, unknown> = {}): Promise<App> {
    const app = await open("./Entry.tsx", {
      platform: "macos",
      width: 1200,
      height: 900,
      storage: {
        [ROUTE_KEY]: route,
        [FIXTURE_KEY]: JSON.stringify({ hintReply: true, ...fixture }),
        "nsh.window:main": JSON.stringify({ mode: "normal", bounds: { origin: { x: 0, y: 0 }, size: { width: 1200, height: 900 } } }),
      },
    });
    await app.waitFor("id:session-screen");
    await app.waitFor("text:Run review");
    return app;
  }

  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  /** Match the reply's link, allowing a code span's U+FFFC padding and U+2060 glue (#5280). */
  const span = (text: string, nth = 0) => `id:assistant-message >> text:/^\\x{FFFC}?\\x{2060}?${escape(text)}\\x{2060}?\\x{FFFC}?$/ >> nth=${nth}`;
  /** The `nth` place the reply reads `text`. */
  const at = (text: string, nth = 0) => `id:assistant-message >> text:/${escape(text)}/ >> nth=${nth}`;
  // The reply's `$frontend-design`s: in code, in prose, after `echo` in code, after `US`.
  const SKILL_IN_CODE = 0;
  const SKILL_IN_PROSE = 1;

  test("a reply's commands and skills, written, in code and in prose, insert into the composer", async () => {
    const app = await session(HINT_REPLY);
    await app.waitFor("id:message-input");
    // The prose `$frontend-design` is a link once the folder's skills are read.
    await app.waitUntil(() => app.spanStyle(at("$frontend-design", SKILL_IN_PROSE)).color === LINK);
    expect(app.spanStyle(at("$frontend-design", SKILL_IN_CODE)).color).toBe(LINK);
    const steps: [string, string][] = [
      ["id:assistant-message >> text:Run review", "/review "],
      [span("/review"), "/review /review "],
      [span("$frontend-design"), "/review /review $frontend-design "],
      ["id:assistant-message >> text:Use it", "/review /review $frontend-design $frontend-design "],
      [span("$frontend-design", 1), "/review /review $frontend-design $frontend-design $frontend-design "],
    ];
    for (const [selector, text] of steps) {
      await app.press(selector);
      await app.waitUntil(() => app.value("id:message-input") === text);
    }
    // A `$skill` inside other code, after a word, or naming a command is text.
    for (const place of [at("echo $frontend-design"), at("US$frontend-design"), at("$review", 0), at("$review", 1)])
      expect(app.spanStyle(place).color).toBe(FOREGROUND);
    // A `/skill` is no command: it is the file link every unknown `/word` in code is, and opens as one.
    expect(app.spanStyle(at("/frontend-design")).color).toBe(LINK);
    await app.press(span("/frontend-design"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(app.value("id:message-input")).toBe("/review /review $frontend-design $frontend-design $frontend-design ");
    app.dispose();
  });

  test("a chat that can't write offers no hints: its commands and skills stay as they read", async () => {
    // The host refuses the chat's lease (too many sessions held), so it can't write.
    const app = await session(HINT_REPLY, { fullLeases: true });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(app.spanStyle(at("$frontend-design", SKILL_IN_PROSE)).color).toBe(FOREGROUND);
    expect(app.spanStyle(at("$frontend-design", SKILL_IN_CODE)).color).toBe(FOREGROUND);
    // A `/command` in code is the path it reads as without hints.
    expect(app.spanStyle(at("/review")).color).toBe(LINK);
    app.dispose();
  });
});

describe("session.focus.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  /** A control in the side panel's body (a Files folder row) and one in the chat (a tool call's header). */
  const PANEL = "text:src";
  const CHAT = "id:tool-call-badge-header >> nth=0";

  async function withPanel(): Promise<App> {
    const app = await open("./Entry.tsx", { platform: "macos", width: 1400, height: 900, storage: { [ROUTE_KEY]: fixtureIds.longTimeline } });
    await app.waitFor("text:Finish the loop conversion and run the whole suite.");
    await app.press("id:side-panel-toggle");
    await app.waitFor("id:files-pane-header");
    return app;
  }

  test("⌘F opens the chat's Find only while the chat has the folder's focus", async () => {
    const app = await withPanel();
    // A press in the side panel gives it the folder's focus.
    await app.press(PANEL);
    await app.keyboard.press("mod+f");
    await app.wait(200);
    expect(app.count("id:chat-find-input")).toBe(0);
    // A press in the chat takes it back.
    await app.press(CHAT);
    await app.keyboard.press("mod+f");
    await app.waitFor("id:chat-find-input");
  });

  test("Find's Escape belongs to the chat while it has the focus", async () => {
    const app = await withPanel();
    await app.press(CHAT);
    await app.keyboard.press("mod+f");
    await app.waitFor("id:chat-find-input");
    await app.press(PANEL);
    await app.keyboard.press("escape");
    await app.wait(200);
    expect(app.count("id:chat-find-input")).toBe(1);
    await app.press(CHAT);
    await app.keyboard.press("escape");
    await app.waitUntil(() => app.count("id:chat-find-input") === 0);
  });

  test("⌥⌘G opens Jump to earlier prompt only while the chat has the folder's focus", async () => {
    const app = await withPanel();
    await app.press(PANEL);
    await app.keyboard.press("mod+alt+g");
    await app.wait(200);
    expect(app.count("id:prompt-jump")).toBe(0);
    await app.press(CHAT);
    await app.keyboard.press("mod+alt+g");
    await app.waitFor("id:prompt-jump");
  });
  test("focus mode swaps the session's header for the exit bar", async () => {
    const app = await open("./Entry.tsx", { platform: "macos", width: 1400, height: 900, storage: { [ROUTE_KEY]: fixtureIds.longTimeline } });
    await app.waitFor("id:workspace-header-title");
    expect(app.count("id:workspace-focus-mode-bar")).toBe(0);
    await app.keyboard.press("mod+shift+f");
    await app.waitFor("id:workspace-exit-focus-mode");
    expect(app.count("id:workspace-header-title")).toBe(0);
    // The chat stays.
    expect(app.count("text:Finish the loop conversion and run the whole suite.")).toBeGreaterThan(0);
    await app.press("id:workspace-exit-focus-mode");
    await app.waitFor("id:workspace-header-title");
    expect(app.count("id:workspace-focus-mode-bar")).toBe(0);
  });
});

describe("session.notices.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const FIXTURE_KEY = "@hoorse:dev/session-fixture";
  const MEDIA = "ses_tl_media";

  async function session(options: Record<string, unknown> = {}, route = MEDIA) {
    const app = await open("./Entry.tsx", {
      platform: "macos",
      width: 1280,
      height: 900,
      clock: {},
      storage: { [ROUTE_KEY]: route, [FIXTURE_KEY]: JSON.stringify(options) },
    });
    await app.waitFor("id:session-screen");
    await app.waitFor("text:Write the changelog entry.");
    return app;
  }

  test("a connected service and a quiet session show no notices", async () => {
    const app = await session();
    await app.waitUntil(() => app.count("id:session-service-checking") === 0);
    expect(app.count("id:session-service-version")).toBe(0);
    expect(app.count("id:session-service-failure")).toBe(0);
    expect(app.count("id:pool-resume-notice")).toBe(0);
    expect(app.count("id:missing-folder-notice")).toBe(0);
    expect(app.count("id:session-revert-notice")).toBe(0);
  });

  test("an older OpenCode service shows the version banner", async () => {
    const app = await session({ service: "older" });
    await app.waitFor("text:OpenCode 2.1.0 is older than the tested 2.7.0. Update OpenCode to make changes.");
  });

  test("an unsupported OpenCode version shows the tunnel's message and the session takes no changes", async () => {
    const message = "OpenCode 1.0.0 is not supported. Update OpenCode.";
    const app = await session({ versionMismatch: message, service: "older", poolResume: [MEDIA] });
    // `mismatch ?? older banner`: the mismatch shows in the older service's banner's place.
    await app.waitFor(`text:${message}`);
    expect(app.count("text:OpenCode 2.1.0 is older than the tested 2.7.0. Update OpenCode to make changes.")).toBe(0);
    await app.waitFor("id:cancel-pool-resume");
    expect(app.enabled("id:cancel-pool-resume")).toBe(false);
  });

  test("a stopped service says so, with Retry service status", async () => {
    const app = await session({ service: "stopped" });
    await app.waitFor("text:OpenCode service: unavailable.");
    await app.press("text:Retry service status");
    await app.waitFor("text:OpenCode service: unavailable.");
  });

  test("a stopped service keeps the session from changes (serviceAllowsWrites)", async () => {
    const app = await session({ service: "stopped", poolResume: [MEDIA] });
    await app.waitFor("text:OpenCode service: unavailable.");
    await app.waitFor("id:cancel-pool-resume");
    // Leased and read, so only the service holds it: the same session with the service up takes changes (below).
    await app.wait(500);
    expect(app.enabled("id:cancel-pool-resume")).toBe(false);
    expect(app.count("id:session-lease-error")).toBe(0);
  });

  test("a scheduled automatic resume shows its time; Cancel deletes it and says so", async () => {
    const app = await session({ poolResume: [MEDIA] });
    await app.waitFor("id:pool-resume-notice");
    // The fixture's resume is due 2026-12-06 14:30 UTC (dev/fixture.ts nextDueAt).
    const shown = `Usage limited · resumes automatically at ${formatTimeOfDay(Date.UTC(2026, 11, 6, 14, 30))}`;
    expect(app.texts()).toContain(shown);
    await app.press("id:cancel-pool-resume");
    await app.waitFor("text:Automatic resume canceled. An already-starting turn may still arrive.");
    await app.waitUntil(() => app.count("id:pool-resume-notice") === 0);
  });

  test("a folder the host no longer has says so", async () => {
    const app = await session({ missingFolders: [FOLDERS.aurora] });
    await app.waitFor("text:This folder no longer exists.");
  });

  test("a lease the host refuses shows its error, and the session takes no changes until it is leased", async () => {
    const app = await session({ fullLeases: true, poolResume: [MEDIA] });
    await app.waitFor("id:session-lease-error");
    await app.waitFor("text:Select at most 8 folders and 32 sessions per host");
    await app.waitFor("id:cancel-pool-resume");
    expect(app.enabled("id:cancel-pool-resume")).toBe(false);
  });

  test("a leased session takes changes and shows no lease error", async () => {
    const app = await session({ poolResume: [MEDIA] });
    await app.waitFor("id:cancel-pool-resume");
    await app.waitUntil(() => app.enabled("id:cancel-pool-resume"));
    expect(app.count("id:session-lease-error")).toBe(0);
  });

  test("a staged revert asks for a rewind", async () => {
    const app = await session({ revert: [MEDIA] });
    await app.waitFor("text:This session has a staged revert. Rewind to a message to finish it.");
  });
});

describe("session.outline.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const DEVICE_SETTINGS_KEY = "@hoorse:app/device-settings";
  const MEDIA = "ses_tl_media";
  /** The app restores its window's bounds (nsh.json `restoreBounds`); the default is 1200 × 800. */
  const windowOf = (width: number, height: number) => ({
    "nsh.window:main": JSON.stringify({ mode: "normal", bounds: { origin: { x: 0, y: 0 }, size: { width, height } } }),
  });
  const FIRST_PROMPT = "Capture the dashboard screenshots and check the jitter chart.";

  async function session(storage: Record<string, string> = {}) {
    const app = await open("./Entry.tsx", { platform: "macos", width: 1400, height: 900, storage: { [ROUTE_KEY]: MEDIA, ...windowOf(1400, 900), ...storage } });
    await app.waitFor("id:session-screen");
    await app.waitFor("text:Write the changelog entry.");
    return app;
  }

  // The Chat outline setting was removed: a saved "off" is cleared on load, and the rail stays on.
  test("the outline rail shows beside a wide chat, even with a saved Chat outline off", async () => {
    // Past the 320 sidebar the chat pane is 1080 wide.
    const app = await session({ [DEVICE_SETTINGS_KEY]: JSON.stringify({ chatOutlineEnabled: false }) });
    await app.waitFor("id:chat-outline-rail");
    expect(app.count("id:chat-outline-pill")).toBe(6);
  });

  test("a chat pane narrower than 918 shows no rail", async () => {
    const app = await open("./Entry.tsx", { platform: "macos", width: 1200, height: 800, storage: { [ROUTE_KEY]: MEDIA, ...windowOf(1200, 800) } });
    await app.waitFor("text:Write the changelog entry.");
    expect(app.layout("id:agent-stream-list")!.width).toBeLessThan(918);
    await app.wait(500);
    expect(app.count("id:chat-outline-rail")).toBe(0);
  });

  test("⌘⌥G opens Jump to earlier prompt, which searches and jumps", async () => {
    const app = await session();
    await app.keyboard.press("mod+alt+g");
    await app.waitFor("id:prompt-jump");
    await app.waitFor("text:Search all prompts in this session");
    await app.waitFor(`text:${FIRST_PROMPT}`);
    // Every prompt is a row (the chat behind shows the newest ones too).
    const before = app.count("text:Write the changelog entry.");
    await app.type("label:Search session prompts", "dashboard");
    await app.waitUntil(() => app.count("text:Write the changelog entry.") === before - 1);
    await app.keyboard.press("enter");
    await app.waitUntil(() => app.count("id:prompt-jump") === 0);
    await app.waitUntil(() => inView(app, `text:${FIRST_PROMPT}`));
  });

  test("when the prompts cannot be read the picker says so, and Retry reads them again", async () => {
    // The first read of the prompt list (the rail's, at load) is refused; the picker shows that failure.
    const app = await session({ "@hoorse:dev/session-prompt-index-fail": "1" });
    await app.keyboard.press("mod+alt+g");
    await app.waitFor("id:prompt-jump");
    await app.waitFor("text:Could not load prompts · Retry");
    expect(app.count(`id:prompt-jump >> text:${FIRST_PROMPT}`)).toBe(0);
    await app.press("text:Could not load prompts · Retry");
    await app.waitFor(`id:prompt-jump >> text:${FIRST_PROMPT}`);
    expect(app.count("text:Could not load prompts · Retry")).toBe(0);
  });

  test("a query with no prompt says so; Escape closes the picker", async () => {
    const app = await session();
    await app.keyboard.press("mod+alt+g");
    await app.waitFor("id:prompt-jump");
    await app.type("label:Search session prompts", "zebra");
    await app.waitFor("text:No matching prompts");
    await app.keyboard.press("escape");
    await app.waitUntil(() => app.count("id:prompt-jump") === 0);
  });
});

describe("session.turn-actions.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const FIXTURE_KEY = "@hoorse:dev/session-fixture";
  const MEDIA = "ses_tl_media";
  const PROMPT = "Write the changelog entry.";

  async function session(options: Record<string, unknown> = {}) {
    const app = await open("./Entry.tsx", {
      platform: "macos",
      width: 1280,
      height: 900,
      storage: { [ROUTE_KEY]: MEDIA, [FIXTURE_KEY]: JSON.stringify(options) },
    });
    await app.waitFor("id:session-screen");
    await app.waitFor(`text:${PROMPT}`);
    return app;
  }

  // src/ui's Menu names its trigger's wrapper, not the popup: an open menu shows its items.
  const REWIND_ITEMS = "id:rewind-menu-conversation";
  const FORK_ITEMS = "id:assistant-fork-menu-new-agent";

  /** The last prompt's rewind menu, open. Resolves how many prompts offer a rewind. */
  async function openRewindMenu(app: App): Promise<number> {
    await app.waitUntil(() => app.count("id:rewind-menu-trigger") > 0);
    const prompts = app.count("id:rewind-menu-trigger");
    await app.hover(`text:${PROMPT} >> nth=0`);
    await app.press(last(app, "id:rewind-menu-trigger"));
    await app.waitFor(REWIND_ITEMS);
    return prompts;
  }

  test("the rewind menu warns first, and keeps Rewind files disabled with its reason", async () => {
    const app = await session();
    await openRewindMenu(app);
    for (const text of ["This action cannot be undone", "Rewind conversation", "Rewind files", "Rewind conversation and files"])
      expect(app.shows(text)).toBe(true);
    expect(app.shows("OpenCode cannot rewind files without the conversation.")).toBe(true);
    expect(app.enabled("id:rewind-menu-conversation")).toBe(true);
    expect(app.enabled("id:rewind-menu-files")).toBe(false);
    expect(app.enabled("id:rewind-menu-both")).toBe(true);
    // rewind-menu.tsx: the Undo2 16 in spacing[1] padding; the content at least 220 wide.
    const trigger = app.layout(last(app, "id:rewind-menu-trigger"))!;
    expect([trigger.width, trigger.height]).toEqual([24, 24]);
    expect(app.layout(REWIND_ITEMS)!.width).toBeGreaterThanOrEqual(220 - 2 * 4);
    // `align="end"`, below the trigger.
    const item = app.layout(REWIND_ITEMS)!;
    expect(item.y).toBeGreaterThan(trigger.y + trigger.height);
    expect(item.x + item.width).toBeLessThanOrEqual(trigger.x + trigger.width);
  });

  test("Rewind conversation rewinds to the prompt and puts its text back into the empty composer", async () => {
    const app = await session();
    expect(app.value("id:message-input")).toBe("");
    const prompts = await openRewindMenu(app);
    await app.press("id:rewind-menu-conversation");
    // The prompt leaves the stream (one rewind fewer) and its text is the composer's.
    await app.waitUntil(() => app.count("id:rewind-menu-trigger") === prompts - 1);
    await app.waitUntil(() => app.value("id:message-input") === PROMPT);
    await app.waitUntil(() => app.count(REWIND_ITEMS) === 0);
    // The composer has the focus, its caret after the text.
    await app.keyboard.press("x");
    await app.waitUntil(() => app.value("id:message-input") === `${PROMPT}x`);
  });

  test("a rewind that doesn't finish says so and leaves the composer empty", async () => {
    const app = await session({ failures: { [`POST /api/session/${MEDIA}/revert/commit`]: "The host is busy." } });
    await openRewindMenu(app);
    await app.press("id:rewind-menu-conversation");
    // The session action's error shows by the composer (screen.tsx `resolveComposerSendError`), not as a toast;
    // the stage stays.
    await app.waitFor("text:Rewind didn't finish. Choose the message again to complete it.");
    expect(app.count("text:Rewinding failed: Rewind didn't finish. Choose the message again to complete it.")).toBe(0);
    await app.waitFor("text:This session has a staged revert. Rewind to a message to finish it.");
    await app.waitUntil(() => app.count(REWIND_ITEMS) === 0);
    expect(app.value("id:message-input")).toBe("");
  });

  test("a rewind keeps text the composer already has", async () => {
    const app = await session();
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "Keep this draft");
    const prompts = await openRewindMenu(app);
    await app.press("id:rewind-menu-both");
    // The prompt leaves the stream once the rewind lands; the typed draft stays.
    await app.waitUntil(() => app.count("id:rewind-menu-trigger") === prompts - 1);
    await app.waitUntil(() => app.count(REWIND_ITEMS) === 0);
    expect(app.value("id:message-input")).toBe("Keep this draft");
  });

  test("a rewind puts the prompt's images back with its text, into an empty composer only", async () => {
    const thumbs = async () => {
      const app = await open("./Entry.tsx", {
        platform: "macos",
        width: 1280,
        height: 900,
        storage: { [ROUTE_KEY]: "ses_tl_thumbs", [FIXTURE_KEY]: JSON.stringify({ thumbs: true }) },
      });
      await app.waitFor("text:Look at these screenshots.");
      return app;
    };
    const rewind = async (app: App) => {
      await app.hover("text:Look at these screenshots. >> nth=0");
      await app.press(last(app, "id:rewind-menu-trigger"));
      await app.waitFor(REWIND_ITEMS);
      await app.press("id:rewind-menu-conversation");
      await app.waitUntil(() => app.count("id:rewind-menu-trigger") === 0 && app.count(REWIND_ITEMS) === 0);
    };
    const empty = await thumbs();
    await rewind(empty);
    await empty.waitUntil(() => empty.value("id:message-input") === "Look at these screenshots.");
    await empty.waitUntil(() => empty.count("id:composer-attachment-remove") === 2);

    const drafting = await thumbs();
    await drafting.type("id:message-input", "Keep this draft");
    await rewind(drafting);
    expect(drafting.value("id:message-input")).toBe("Keep this draft");
    expect(drafting.count("id:composer-attachment-remove")).toBe(0);
  });

  test("a prompt is held, and stays in the composer, while the rewind runs", async () => {
    const app = await session({ hold: [`POST /api/session/${MEDIA}/revert/stage`] });
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "Do this next");
    await app.waitUntil(() => app.enabled("id:message-input-send-button"));
    const prompts = await openRewindMenu(app);
    await app.press("id:rewind-menu-conversation");
    await app.waitUntil(() => !app.enabled("id:message-input-send-button"));
    // Return in the composer, which on a Mac a press reaches through the open menu.
    await app.type("id:message-input", "");
    await app.keyboard.press("enter");
    await app.keyboard.press("mod+enter");
    await app.keyboard.press("alt+enter");
    expect(app.value("id:message-input")).toBe("Do this next");
    await app.host.send("dev.release");
    await app.waitUntil(() => app.count("id:rewind-menu-trigger") === prompts - 1);
    // Sendable again, and still the reader's to send.
    await app.waitUntil(() => app.enabled("id:message-input-send-button"));
    expect(app.value("id:message-input")).toBe("Do this next");
    await app.press("id:message-input-send-button");
    await app.waitUntil(() => app.value("id:message-input") === "");
  });

  test("the reply's fork menu offers both forks", async () => {
    const app = await session();
    await app.waitUntil(() => app.count("id:assistant-fork-menu-trigger") > 0);
    await app.press(last(app, "id:assistant-fork-menu-trigger"));
    await app.waitFor(FORK_ITEMS);
    expect(app.shows("Fork to a new session")).toBe(true);
    expect(app.shows("Fork with transcript")).toBe(true);
    expect(app.enabled("id:assistant-fork-menu-new-agent")).toBe(true);
    expect(app.enabled("id:assistant-fork-menu-transcript")).toBe(true);
    // assistant-fork-menu.tsx: the Split at ICON_SIZE.sm (14) in 5 pt padding, the footer's 24 pt icon box.
    const trigger = app.layout(last(app, "id:assistant-fork-menu-trigger"))!;
    expect([trigger.width, trigger.height]).toEqual([24, 24]);
    // `align="start"`, below the trigger, at least 220 wide (the menu's 1 pt border and 4 pt padding a side).
    const item = app.layout(FORK_ITEMS)!;
    expect(item.width).toBeGreaterThanOrEqual(220 - 2 * 5);
    expect(item.y).toBeGreaterThan(trigger.y + trigger.height);
    expect(item.x).toBeGreaterThanOrEqual(trigger.x);
  });

  test("Fork to a new session opens the fork as a main-column session", async () => {
    const app = await session();
    await app.waitUntil(() => app.count("id:assistant-fork-menu-trigger") > 0);
    const title = app.texts()[0]!;
    await app.press(last(app, "id:assistant-fork-menu-trigger"));
    await app.press("id:assistant-fork-menu-new-agent");
    await app.waitFor(`text:${title} (fork)`);
    // A plain fork is not a hidden session: it stays the main column (no panel tab), as
    // its parentID-only placement decides.
    await app.waitFor("id:session-screen");
    expect(app.count("id:side-chat-session")).toBe(0);
  });

  test("Fork with transcript opens a new-session draft with the chat history attached", async () => {
    const app = await session();
    await app.waitUntil(() => app.count("id:assistant-fork-menu-trigger") > 0);
    await app.press(last(app, "id:assistant-fork-menu-trigger"));
    await app.press("id:assistant-fork-menu-transcript");
    await app.waitUntil(() => app.count("id:session-screen") === 0);
    await app.waitFor("text:Chat history.txt");
    expect(app.count("id:composer-file-attachment-pill")).toBe(1);
  });

  test("a session that takes no changes offers no rewind or fork", async () => {
    // An unsupported OpenCode version: the session reads but takes no writes.
    const app = await session({ versionMismatch: "OpenCode 1.0.0 is not supported. Update OpenCode." });
    await app.waitFor("text:OpenCode 1.0.0 is not supported. Update OpenCode.");
    expect(app.count("id:user-message-trailing-row")).toBeGreaterThan(0);
    expect(app.count("id:rewind-menu-trigger")).toBe(0);
    expect(app.count("id:assistant-fork-menu-trigger")).toBe(0);
  });
});
