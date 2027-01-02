// Merged test files (app-features-a): each former file keeps its tests under its own describe.
// Run: nsh test src/features/timeline/dev/timeline.entry-a.test.tsx
import { describe, expect, open, test, type App } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";
import { rowIconRunHitSlop } from "../../../ui";
import { inView, last, openTimeline, scrollBy, scrollUpTo } from "./test-support";

await warmUp("./Entry.tsx", { width: 1100, height: 1400 });

describe("timeline.cards.test", () => {
  async function cards(options: { platform?: "macos" } = {}) {
    const app = await open("./Entry.tsx", { clock: {}, width: 1100, height: 1400, ...options });
    await app.press("id:nav-cards");
    await app.waitFor("id:page-cards");
    await app.waitUntil(() => app.count("id:permission-request-card") === 2 && app.count("id:question-form-card") === 1);
    return app;
  }

  /** The dev page's readout of the last reply the fixture host received. */
  function replied(app: Awaited<ReturnType<typeof open>>) {
    return app.texts().find((text) => text.startsWith("replied: ")) ?? "";
  }

  test("permission cards show their title, request, resources, saved scope and actions", async () => {
    const app = await cards();
    const texts = app.texts();
    expect(texts).toContain("Run shell command");
    expect(texts).toContain("Run the database migration against the local database?");
    expect(texts).toContain("Edit files");
    expect(texts).toContain("src/dispatch/backoff.ts");
    expect(texts).toContain("Allow always: psql *");
    expect(texts.some((text) => text.includes("remembers this action"))).toBe(false);
    // One line on screen (the base step's 21 at 15); the full remembered scope is the accessibility label.
    expect(Math.round(app.layout("id:permission-request-saved-scope")!.height)).toBe(21);
    expect(app.accessibility("id:permission-request-saved-scope")?.label).toBe(
      "Allow always remembers this action for these patterns in this OpenCode project, across sessions: psql *",
    );
    expect(app.count("id:permission-request-question")).toBe(2);
    // "Allow always" only where the request can be saved (the shell one).
    expect(app.count("id:permission-request-action-always")).toBe(1);
    expect(app.count("id:permission-request-accept")).toBe(2);
    expect(app.count("id:permission-request-deny")).toBe(2);
  });

  test("Accept replies once and the card leaves", async () => {
    const app = await cards();
    await app.press("id:permission-request-accept >> nth=0");
    await app.waitUntil(() => app.count("id:permission-request-card") === 1);
    expect(replied(app)).toContain("per_fx_migration");
    expect(replied(app)).toContain("once");
  });

  test("Allow always and Deny send their decisions", async () => {
    const app = await cards();
    await app.press("id:permission-request-action-always");
    await app.waitUntil(() => app.count("id:permission-request-card") === 1);
    expect(replied(app)).toContain("always");
    await app.press("id:permission-request-deny");
    await app.waitUntil(() => app.count("id:permission-request-card") === 0);
    expect(replied(app)).toContain("per_fx_edit");
    expect(replied(app)).toContain("reject");
  });

  test("a failed permission reply keeps the card and says so", async () => {
    const app = await cards();
    await app.press("id:dev-fail-replies");
    await app.press("id:permission-request-accept >> nth=0");
    await app.waitFor("id:permission-request-issue");
    expect(app.texts().some((text) => text.startsWith("Could not send your answer. "))).toBe(true);
    expect(app.count("id:permission-request-card")).toBe(2);
    // The buttons are back: a retry goes through once the host answers.
    await app.press("id:dev-fail-replies");
    await app.press("id:permission-request-accept >> nth=0");
    await app.waitUntil(() => app.count("id:permission-request-card") === 1);
  });

  test("a question waits for an answer, pages with Next and submits every answer", async () => {
    const app = await cards();
    expect(app.count("id:question-form-question-nav-1")).toBe(1);
    expect(app.count("id:question-form-question-nav-3")).toBe(1);
    expect(app.count("id:question-form-status")).toBe(1);
    expect(app.texts()).toContain("Choose an option or type your own answer.");
    expect(app.enabled("id:question-form-primary-action")).toBe(false);
    await app.press("label:Redis");
    await app.waitFor("id:question-form-status", { state: "gone" });
    expect(app.enabled("id:question-form-primary-action")).toBe(true);
    expect(app.shows("Next")).toBe(true);
    await app.press("id:question-form-primary-action");
    await app.waitFor("text:Which invalidation signals apply?");
    expect(app.texts()).toContain("Choose at least one option or type your own answer.");
    await app.press("label:TTL");
    await app.press("label:On write");
    await app.press("id:question-form-primary-action");
    await app.waitFor("text:Warm the cache on deploy?");
    expect(app.shows("Submit")).toBe(true);
    // Back to the first question by its tab: the answer is kept.
    await app.press("id:question-form-question-nav-1");
    await app.waitFor("text:Results are ~40 KB each and change every few minutes.");
    expect(app.enabled("id:question-form-primary-action")).toBe(true);
    await app.press("id:question-form-question-nav-3");
    await app.press("id:question-form-primary-action");
    await app.waitUntil(() => app.count("id:question-form-card") === 0);
    const body = replied(app);
    expect(body).toContain("frm_fx_cache");
    expect(body).toContain("redis");
    expect(body).toContain("ttl");
    expect(body).toContain("write");
  });

  test("Next moves the focus to the next question's first option", async () => {
    const app = await cards();
    await app.press("label:Redis");
    await app.press("id:question-form-primary-action");
    await app.waitFor("text:Which invalidation signals apply?");
    expect(app.enabled("id:question-form-primary-action")).toBe(false);
    // Space toggles the focused checkbox: the first one, TTL.
    await app.keyboard.press("space");
    await app.waitUntil(() => app.enabled("id:question-form-primary-action"));
    expect(String(app.accessibility("label:TTL")?.checked)).toBe("true");
    expect(String(app.accessibility("label:On write")?.checked)).toBe("false");
    // Space again, on the same focused checkbox, unchecks it.
    await app.keyboard.press("space");
    await app.waitUntil(() => String(app.accessibility("label:TTL")?.checked) === "false");
  });

  test("a typed answer counts, and Dismiss cancels the question", async () => {
    const app = await cards();
    await app.type("id:question-form-input", "Valkey");
    await app.waitFor("id:question-form-status", { state: "gone" });
    expect(app.enabled("id:question-form-primary-action")).toBe(true);
    await app.press("id:question-form-dismiss");
    await app.waitUntil(() => app.count("id:question-form-card") === 0);
    expect(replied(app)).toContain("DELETE");
    expect(replied(app)).toContain("frm_fx_cache");
  });

  test("typing an answer keeps the focus in the input, key after key", async () => {
    // Every key changes the draft, and the input stays the one being typed in (it keeps its view and its focus
    // across renders).
    const app = await cards();
    await app.type("id:question-form-input", "Valkey");
    expect(app.value("id:question-form-input")).toBe("Valkey");
    // It still has the focus: a key goes in without a press.
    await app.keyboard.press("s");
    expect(app.value("id:question-form-input")).toBe("Valkeys");
  });

  test("a permission card's diff runs to the card's ring, between two hairlines (no inset box)", async () => {
    // The second card is the edit's: its diff is the page's one `tool-call-details` (the first card's command has none).
    const app = await cards();
    const card = app.layout("id:permission-request-card >> nth=1")!;
    const details = app.layout("id:tool-call-details")!;
    expect(details.x - card.x).toBe(1);
    expect(card.width - details.width).toBe(2);
  });

  test("the question's title is book at the role's size (15 on the Mac), in and out of the stream (card-weights.test.tsx)", async () => {
    const app = await cards({ platform: "macos" });
    const title = app.spanStyle("id:question-form-current-question >> text:/\\S/ >> nth=0");
    expect(title.fontWeight).toBe(400);
    expect(title.fontSize).toBe(15);
  });

  test("Submit keeps the keyboard focus while it sends and after a failed send", async () => {
    // The buttons stay the same views while the answer is sent and when it comes back.
    const app = await cards({ platform: "macos" });
    await app.press("id:dev-fail-replies");
    await app.press("label:Redis");
    await app.press("id:question-form-primary-action");
    await app.waitFor("id:question-form-current-question >> text:Which invalidation signals apply?");
    // From the input, Tab goes to Dismiss, then to Next; Space pages to the last question, the focus staying
    // on the button, now Submit.
    await app.type("id:question-form-input", "Webhook");
    await app.keyboard.press("tab");
    await app.keyboard.press("tab");
    await app.keyboard.press("space");
    await app.waitUntil(() => app.accessibility("id:question-form-primary-action")?.label === "Submit");
    await app.keyboard.press("space");
    await app.waitFor("text:Could not send your response. Try again.");
    expect(app.texts()).toContain("reply attempts: 1");
    // Still on Submit: Space sends again.
    await app.keyboard.press("space");
    await app.waitUntil(() => app.texts().includes("reply attempts: 2"));
  });

  test("a link step shows only where the link goes, opens it, and sends once it is confirmed", async () => {
    const app = await cards();
    await app.press("id:dev-ask-link-step");
    await app.waitUntil(() => app.count("id:question-form-card") === 2);
    // The cards follow the session order: the long chat's link step comes before the answer card.
    const card = "id:question-form-card >> nth=0";
    expect(app.texts()).toContain("https://auth.example");
    expect(app.texts().some((text) => text.includes("next=%2Fhome"))).toBe(false);
    expect(app.enabled(`${card} >> id:question-form-primary-action`)).toBe(false);
    await app.press(`${card} >> text:Open link`);
    await app.waitUntil(() => app.openedUrls().length > 0);
    expect(app.openedUrls()).toEqual(["https://auth.example/login?next=%2Fhome"]);
    expect(app.enabled(`${card} >> id:question-form-primary-action`)).toBe(false);
    await app.press(`${card} >> label:I completed this step`);
    await app.waitUntil(() => app.enabled(`${card} >> id:question-form-primary-action`));
    await app.press(`${card} >> id:question-form-primary-action`);
    await app.waitUntil(() => replied(app).includes("frm_fx_link"));
    expect(replied(app)).toContain('"auth":true');
  });

  test("a link step that is not http(s) says so and cannot be opened", async () => {
    const app = await cards();
    await app.press("id:dev-ask-bad-link-step");
    await app.waitUntil(() => app.count("id:question-form-card") === 2);
    await app.waitFor("text:Unsupported link. Only HTTP and HTTPS links can be opened.");
    expect(app.enabled("id:question-form-card >> nth=0 >> text:Open link")).toBe(false);
    expect(app.openedUrls()).toEqual([]);
  });

  test("a failed submit keeps the answers and says so", async () => {
    const app = await cards();
    await app.press("label:In-process LRU");
    await app.press("id:question-form-primary-action");
    await app.press("label:Manual purge");
    await app.press("id:question-form-primary-action");
    await app.press("id:dev-fail-replies");
    await app.press("id:question-form-primary-action");
    await app.waitFor("text:Could not send your response. Try again.");
    expect(app.count("id:question-form-card")).toBe(1);
    expect(app.enabled("id:question-form-primary-action")).toBe(true);
  });
});

describe("timeline.controls.test", () => {
  function opened(app: App) {
    return app.texts().find((text) => text.startsWith("file:") || text.startsWith("session:")) ?? "";
  }

  const timeline = () => openTimeline("timeline", "Finish the loop conversion and run the whole suite.");

  test("a tool call group opens and closes its calls", async () => {
    const app = await timeline();
    await scrollUpTo(app, "Edited 2 files and ran 2 commands");
    const before = app.count("id:tool-call-group-details");
    await app.press("text:Edited 2 files and ran 2 commands");
    await app.waitUntil(() => app.count("id:tool-call-group-details") === before + 1);
    await app.press("text:Edited 2 files and ran 2 commands");
    await app.waitUntil(() => app.count("id:tool-call-group-details") === before);
  });

  test("a task list in the stream says what it did: created N tasks, then which task started or completed", async () => {
    const app = await timeline();
    const said = new Set<string>();
    for (let step = 0; step < 25; step++) {
      const texts = app.texts();
      texts.forEach((text, index) => {
        if (/^Created \d+ tasks$/.test(text)) said.add(text);
        else if (text === "Started" || text === "Completed" || text === "Added") said.add(`${text}: ${texts[index + 1]}`);
      });
      if (!(await scrollBy(app, -600))) break;
    }
    expect([...said].sort()).toEqual(["Completed: Add full jitter to backoff()", "Completed: Write tests for the jitter range", "Created 3 tasks", "Started: Cap dispatcher attempts"]);
  });

  test("a tool call opens its details, and its file opens", async () => {
    const app = await timeline();
    const before = app.count("id:tool-call-badge-details");
    // The running turn's edit calls (standalone rows at the bottom).
    await app.press(last(app, "id:tool-call-badge-header"));
    await app.waitUntil(() => app.count("id:tool-call-badge-details") === before + 1);
    expect(app.count("id:diff-viewer") + app.count("id:tool-call-details")).toBeGreaterThan(0);
    await app.hover(last(app, "id:tool-call-badge-header"));
    await app.press(last(app, "id:tool-call-open-file"));
    await app.waitUntil(() => opened(app) === "file:src/dispatch/backoff.ts");
    await app.press(last(app, "id:tool-call-badge-header"));
    await app.waitUntil(() => app.count("id:tool-call-badge-details") === before);
  });

  test("with a wider chat, tool rows keep their 4 pt bleed and expanded details line up with the column", async () => {
    const app = await open("./Entry.tsx", { clock: {},
      platform: "macos",
      width: 1600,
      height: 900,
      storage: { "@hoorse:app-settings": JSON.stringify({ chatWidth: "wide" }) },
    });
    await app.press("id:nav-timeline");
    await app.waitFor("id:agent-stream-list");
    await app.waitFor("text:Finish the loop conversion and run the whole suite.");
    const column = app.layout(last(app, "id:assistant-message"))!;
    expect(column.width).toBe(1040);
    const badge = app.layout(last(app, "id:tool-call-badge"))!;
    expect(badge.width).toBe(1048);
    expect(badge.x).toBe(column.x - 4);
    const before = app.count("id:tool-call-badge-details");
    await app.press(last(app, "id:tool-call-badge-header"));
    await app.waitUntil(() => app.count("id:tool-call-badge-details") > before);
    const details = app.layout(last(app, "id:tool-call-badge-details"))!;
    expect(details.x).toBe(column.x);
    expect(details.width).toBe(column.width);
    app.dispose();
  });

  test("an open tool call has no ring: its details sit at the chat text's edge, 4 in from the row's hover pill", async () => {
    const app = await timeline();
    await app.press(last(app, "id:tool-call-badge-header"));
    await app.waitFor("id:tool-call-badge-details");
    const header = app.layout(last(app, "id:tool-call-badge-header"))!;
    const details = app.layout(last(app, "id:tool-call-badge-details"))!;
    expect(details.x - header.x).toBe(4);
    expect(header.width - details.width).toBe(8);
  });

  test("an edit's diff draws on the native DiffView (gutter rows, tints, code face)", async () => {
    const app = await timeline();
    // The finished turn's edit (`call_fx_edit`), inside "Edited 2 files and ran 2 commands".
    await app.press("text:Edited 2 files and ran 2 commands");
    await app.waitFor("id:tool-call-group-details");
    await app.press("id:tool-call-group-details >> text:Edit >> nth=0");
    await app.waitFor("id:diff-viewer");
    // The native view names a gutter row by side and file line number (the patch is @@ -1,3 +1,4 @@): the
    // removed `return Math.min...` is old line 2, the first added line new line 2.
    await app.waitFor("id:diff-line:new:2");
    await app.waitFor("id:diff-line:old:2");
    // The headless runner reports nsh's own base tint for the row view (its green/red at 12%); a real window draws the
    // app's `diff-add-line` and `diff-remove-line` over it (`classes`, DiffViewer), which diff-themes.screens.test.tsx
     // checks on the pixels.
    expect(app.viewStyle("id:diff-line:new:2")?.backgroundColor).toBe("#4ade801f");
    expect(app.viewStyle("id:diff-line:old:2")?.backgroundColor).toBe("#f871711f");
    // The +/- signs are their own texts beside the code, not part of the line.
    await app.waitUntil(() => app.texts().includes("+") && app.texts().includes("\u2212"));
    // The code face at its weight (`codeFontStyle()`: the system monospace, regular), its keyword in the theme's syntax
    // colours (the default Monokai Pro Darker's red). The native parse lands after the first frame (plain until then),
    // hence the wait.
    await app.waitUntil(() => app.spanStyle("id:diff-viewer >> text:const base").color === "#fc618dff", { timeout: 10_000 });
    const added = app.spanStyle("id:diff-viewer >> text:const base");
    expect(added.fontFamily).toBe("ui-monospace, monospace");
    expect(added.fontWeight).toBe(400);
    expect(added.fontSize).toBe(15);
    expect(added.color).toBe("#fc618dff");
    // The reply's code block draws in the same face.
    const block = app.spanStyle("text:export function backoff(attempt: number): number { >> nth=0");
    expect(block.fontFamily).toBe("ui-monospace, monospace");
    expect(block.fontWeight).toBe(400);
  });

  test("row icon buttons keep their frames and reach the press floor through slop", async () => {
    const app = await open("./Entry.tsx", { clock: {}, platform: "android", width: 411, height: 900 });
    await app.press("id:nav-timeline");
    await app.waitFor("id:agent-stream-list");
    await app.waitFor("text:Finish the loop conversion and run the whole suite.");
    const copy = app.layout("id:turn-copy-button >> nth=0")!;
    const stats = app.layout("id:turn-stats-trigger >> nth=0")!;
    const message = app.layout("label:Copy message >> nth=0")!;
    // Glyphs, padding and frames are unchanged.
    expect([copy.width, copy.height]).toEqual([24, 24]);
    expect([stats.width, stats.height]).toEqual([24, 24]);
    expect([message.width, message.height]).toEqual([22, 22]);
    // The shared row-icon rule lifts them to the touch floor: 10 a side for 24, 11 for 22. In the footer's 2 pt
    // run each outer side reaches the floor and each facing side takes half the gap, so the press areas meet
    // without overlapping: Copy turn and Turn stats are 35 wide, a middle Fork 26. They stay short of 44 because
    // the unchanged 2 pt gaps cannot fit two 44 pt targets.
    expect(stats.x - (copy.x + copy.width)).toBe(2);
    const footer = [rowIconRunHitSlop(24, 2, "first"), rowIconRunHitSlop(24, 2, "last")];
    expect(footer).toEqual([
      { top: 10, bottom: 10, left: 10, right: 1 },
      { top: 10, bottom: 10, left: 1, right: 10 },
    ]);
    expect(footer.map((slop) => 24 + slop.left! + slop.right!)).toEqual([35, 35]);
    expect(footer.map((slop) => 24 + slop.top! + slop.bottom!)).toEqual([44, 44]);
    expect(copy.x + copy.width + footer[0].right!).toBeLessThanOrEqual(stats.x - footer[1].left!);
    // Copy message stands alone in this trailing row (no Rewind): both sides reach the floor, 44 x 44.
    const messageSlop = rowIconRunHitSlop(22, 8, "only");
    expect(messageSlop).toEqual({ top: 11, bottom: 11, left: 11, right: 11 });
    expect([message.width + messageSlop.left! + messageSlop.right!, message.height + messageSlop.top! + messageSlop.bottom!]).toEqual([44, 44]);
    app.dispose();
  });

  test("the hover-only Open file button is hidden from accessibility on touch and stays on the Mac", async () => {
    const hasLabel = (node: unknown, label: string): boolean => {
      if (!node || typeof node !== "object") return false;
      const n = node as { label?: string; name?: string; children?: unknown[] };
      if (n.label === label || n.name === label) return true;
      return (n.children ?? []).some((child) => hasLabel(child, label));
    };
    for (const platform of ["android", "macos"] as const) {
      const app = await open("./Entry.tsx", platform === "android" ? { platform, width: 411, height: 900 } : { platform, width: 1100, height: 900 });
      await app.press("id:nav-timeline");
      await app.waitFor("id:agent-stream-list");
      await app.waitFor("text:Finish the loop conversion and run the whole suite.");
      expect(app.count("id:tool-call-open-file")).toBeGreaterThan(0);
      const tree = app.accessibility("id:agent-stream-list");
      expect(hasLabel(tree, "Open file")).toBe(platform === "macos");
      app.dispose();
    }
  });

  test("Copy turn copies the turn's text", async () => {
    const app = await timeline();
    await app.press("id:turn-copy-button >> nth=0");
    await app.waitUntil(() => (app.clipboard() ?? "").length > 0);
    // The first footer on screen closes the history turn that answered "One: depth above 10k…".
    expect(app.clipboard()).toBe("One: depth above 10k for five minutes pages on-call.");
  });

  test("a user message's copy button copies the message", async () => {
    const app = await timeline();
    await app.hover("text:Finish the loop conversion and run the whole suite.");
    await app.press(last(app, "id:user-message-copy"));
    await app.waitUntil(() => app.clipboard() === "Finish the loop conversion and run the whole suite.");
  });

  test("the todo card opens and closes its tasks", async () => {
    const app = await timeline();
    await scrollUpTo(app, "Created 3 tasks");
    const before = app.count("id:task-list-row");
    await app.press("text:Created 3 tasks");
    await app.waitUntil(() => app.count("id:task-list-row") !== before);
    await app.press("text:Created 3 tasks");
    await app.waitUntil(() => app.count("id:task-list-row") === before);
  });

  test("a task's text is the row step (14.5 on the Mac)", async () => {
    const app = await timeline();
    await scrollUpTo(app, "Created 3 tasks");
    await app.press("text:Created 3 tasks");
    await app.waitFor("id:task-list-row");
    expect(app.spanStyle("id:task-list-row >> nth=0 >> text:/jitter|dispatcher|tests/").fontSize).toBe(14.5);
  });

  test("a prompt's lines are the bubble's (1.55: 24 at 15.5), not the content's (1.62: 25)", async () => {
    const app = await timeline();
    expect(app.spanStyle("text:Finish the loop conversion and run the whole suite.").lineHeight).toBe(24);
  });

  test("an answered question reads in foreground-secondary, one tone under its answer", async () => {
    const app = await timeline();
    await scrollUpTo(app, "Should replay.ts keep its own retry loop?");
    // theme.json: foreground-secondary (the mockup's t2), not foreground-muted (#8e8e8e).
    expect(app.spanStyle("text:Should replay.ts keep its own retry loop?").color).toBe("#b2b2b2ff");
  });

  test("an agent message row's sender opens its session", async () => {
    const app = await timeline();
    await app.press("text:Add a retry metrics counter");
    await app.waitUntil(() => opened(app) === "session:ses_fx_timeline_child");
  });

  test("scrolling up shows Scroll to bottom, which goes back to the end", async () => {
    const app = await timeline();
    const prompt = "text:Finish the loop conversion and run the whole suite.";
    // Where it is, not whether its row is mounted: the list keeps some rows past its edges.
    await app.waitUntil(() => inView(app, prompt));
    await app.scroll("id:agent-stream-list", -1500);
    await app.waitUntil(() => !inView(app, prompt));
    await app.press("id:scroll-to-bottom-button");
    await app.waitUntil(() => inView(app, prompt));
  });

  test("scrolling to the top loads older pages", async () => {
    const app = await timeline();
    expect(app.shows("Where are webhook deliveries queued?")).toBe(false);
    for (let i = 0; i < 40 && !app.shows("Where are webhook deliveries queued?"); i++) await scrollBy(app, -1500);
    await app.waitFor("text:Where are webhook deliveries queued?", { timeout: 10_000 });
  });

  test("an older page that fails shows Couldn't refresh session history., whose Retry reads it (TimelineSyncErrorCallout)", async () => {
    const app = await timeline();
    expect(app.count("id:agent-timeline-sync-error")).toBe(0);
    await app.press("id:dev-fail-older");
    for (let i = 0; i < 20 && app.count("id:agent-timeline-sync-error") === 0; i++) await scrollBy(app, -1500);
    await app.waitFor("text:Couldn't refresh session history.");
    await app.waitFor("text:Retry");
    // A failed page stops the automatic paging: scrolling at the top doesn't read it again.
    await scrollBy(app, -1500);
    await app.wait(300);
    expect(app.count("id:agent-timeline-sync-error")).toBe(1);

    await app.press("id:dev-fail-older");
    await app.press("id:agent-timeline-sync-retry");
    await app.waitUntil(() => app.count("id:agent-timeline-sync-error") === 0);
    for (let i = 0; i < 40 && !app.shows("Where are webhook deliveries queued?"); i++) await scrollBy(app, -1500);
    await app.waitFor("text:Where are webhook deliveries queued?", { timeout: 10_000 });
  });

  test("a prompt streams in: the working indicator, its shell call, its text, then the turn footer", async () => {
    const app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 1100, height: 900 });
    await app.press("id:nav-live");
    await app.waitFor("id:page-live");
    await app.waitFor("id:turn-footer");
    const footers = app.count("id:turn-footer");
    // The turn holds after its start until released, so the working indicator shows on any machine.
    await app.press("id:dev-hold-turns");
    await app.press("id:dev-stream");
    await app.waitFor("text:Run the suite again.");
    await app.waitFor("id:turn-working-indicator");
    await app.press("id:dev-release-turns");
    await app.waitFor("text:Done. I updated the retry loop and ran the suite:", { timeout: 15_000 });
    await app.waitUntil(() => app.count("id:turn-working-indicator") === 0 && app.count("id:turn-footer") >= footers, { timeout: 15_000 });
    // The finished turn collapses its work into a summary line above the reply.
    expect(app.texts().filter((text) => text === "Run the suite again.").length).toBe(1);
  });

  test("a failed step shows its error", async () => {
    const app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 1100, height: 900 });
    await app.press("id:nav-live");
    await app.waitFor("id:page-live");
    await app.press("id:dev-stream-fail");
    await app.waitFor("text:The model provider is overloaded.", { timeout: 15_000 });
  });

  test("turn footers start at the chat text's edge (the copy button's glyph sits 5 in); the working indicator sits 8 in", async () => {
    const app = await open("./Entry.tsx", { clock: {}, platform: "macos", width: 1100, height: 900 });
    await app.press("id:nav-timeline");
    await app.waitFor("id:turn-footer");
    const text = app.layout("id:assistant-message >> nth=0")!.x;
    expect(app.layout("id:turn-footer >> nth=0")!.x).toBe(text);
    await app.press("id:nav-live");
    await app.waitFor("id:page-live");
    await app.press("id:dev-hold-turns");
    await app.press("id:dev-stream");
    await app.waitFor("id:turn-working-indicator");
    expect(app.layout("id:turn-working-indicator")!.x).toBe(app.layout("id:assistant-message >> nth=0")!.x + 8);
    await app.press("id:dev-release-turns");
  });
});

describe("timeline.stream.test", () => {

  test("scrolling away and back re-renders the same rows at the end", async () => {
    // The media session is settled (nothing streams at its tail), so the end a scroll back to
    // the bottom re-renders must read and lay out exactly as the first visit did.
    const app = await open("./Entry.tsx", { clock: {}, width: 1100, height: 900 });
    await app.press("id:nav-media");
    await app.waitFor("id:agent-stream-list");
    await app.waitFor("text:Write the changelog entry.");
    const texts = () => [...app.texts()].sort().join("\n");
    const lastRow = () => {
      const box = app.layout(`id:stream-row >> nth=${Math.max(0, app.count("id:stream-row") - 1)}`)!;
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    };
    const beforeTexts = texts();
    const beforeLast = lastRow();
    // Scroll far enough that the cells showing the end recycle onto older rows, then come back:
    // the re-rendered end reads and lays out exactly as it did (the markdown cache changes no output).
    await app.scroll("id:agent-stream-list", -2500);
    await app.wait(300);
    await app.press("id:scroll-to-bottom-button");
    await app.waitUntil(() => texts() === beforeTexts);
    await app.wait(300);
    expect(texts()).toBe(beforeTexts);
    expect(lastRow()).toEqual(beforeLast);
  });
});
