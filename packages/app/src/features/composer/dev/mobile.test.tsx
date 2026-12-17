// Headless mobile layout and interaction checks. Device rendering is in mobile.screens.test.tsx.
import { type App, expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";
import { DEFAULT_APPEARANCE_SETTINGS, lineHeightOf, RADIUS, TOOLBAR_ATTACH_GLYPH_SIZES, TOOLBAR_ATTACH_SIZES, TOOLBAR_DISC_GLYPH_SIZES, TOOLBAR_DISC_SIZES, TOOLBAR_STOP_GLYPH_SIZES, TOOLBAR_STOP_SIZES, touchFloorSlop } from "../../../ui";
import { composerToolbarGeometry } from "../logic/geometry";

const ENTRY = "./Entry.tsx";
const SESSION = "../../session/dev/Entry.tsx";
const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 }, clock: {} };
const IPAD = { platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 }, clock: {} };
const ROUTE = "@hoorse:dev/composer-route";
const INPUT = "id:message-input";
const SHORT_PLACEHOLDER = "text:Message, @files, $skills, /commands";
const CREATE = "id:workspace-create-submit";
const EDITOR = "id:composer-fullscreen";
const SETTINGS = "id:agent-controls-model-sheet";
const MODEL_PAGE = "id:agent-controls-model-browser-sheet";
const PNG_PATH = "assets/images/favicon.png";

await warmUp(ENTRY, { ...PHONE, storage: { [ROUTE]: "new" } });
await warmUp(SESSION, { ...PHONE, storage: { "@hoorse:dev/session-route": "ses_fx_idle" } });

const box = (app: App, id: string) => app.layout(`id:${id}`)!;
const promptCalls = (app: App) => (
  JSON.parse(app.storage()["@hoorse:dev/composer-calls"] ?? "[]") as { method: string; path: string; body?: { text: string; delivery: string } }[]
).filter((call) => call.method === "POST" && call.path.endsWith("/prompt"));

async function newSession(size: typeof PHONE | typeof IPAD, extra: Record<string, string> = {}) {
  const app = await open(ENTRY, { ...size, storage: { [ROUTE]: "new", ...extra } });
  await app.waitFor(CREATE);
  await app.waitFor("id:launch-cover", { state: "gone" });
  if (size.width < 600) {
    const drawer = "id:mobile-panel-agent-list";
    // Cold launch reveals the drawer. Swipe it away to exercise the composer under it.
    await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 1);
    await app.wait(300);
    await app.drag(drawer, { x: -size.width * 0.45 });
    await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 0);
  }
  expect(app.shows(SHORT_PLACEHOLDER)).toBe(true);
  // The editor's least height is the content type scale's line height: one and a half lines on phones (the compact
  // layout), two on the iPad.
  const input = box(app, "message-input");
  const line = lineHeightOf(DEFAULT_APPEARANCE_SETTINGS.touch.contentFontSize, "content");
  expect(line).toBe(25);
  if (size.width < 600) {
    // One and a half native lines, never the old two-line minimum of 2 * line.
    expect(input.height).toBeGreaterThanOrEqual(1.5 * line - 1);
    expect(input.height).toBeLessThan(2 * line);
  } else {
    expect(input.height).toBe(2 * line);
  }
  expect(box(app, "message-input-toolbar").height).toBe(44);
  expect(box(app, "workspace-create-submit-disc").height).toBe(size.width < 600 || size.platform === "ios" ? 32 : 28);
  expect(app.shows("id:message-input-focus-hint")).toBe(false);
  return app;
}

for (const size of [PHONE, IPAD, { ...IPAD, width: 1194, height: 834 }, { ...IPAD, width: 375 }]) {
  test(`${size.platform} ${size.width}×${size.height}: New session places the fields and composer for the window`, async () => {
    using app = await newSession(size);
    const host = box(app, "host-picker-trigger");
    const project = box(app, "new-workspace-project-picker-trigger");
    const title = box(app, "new-session-title-input");
    const surface = box(app, "message-input-surface");
    if (size.width < 600) {
      // The phone shows the plain heading under the header, the form top-aligned under it.
      expect(app.shows("id:new-workspace-title")).toBe(true);
      const heading = box(app, "new-workspace-title");
      const form = box(app, "new-workspace-form");
      expect(heading.y - form.y).toBeLessThan(16);
      expect(host.y - (heading.y + heading.height)).toBeGreaterThanOrEqual(16);
      expect(app.shows("id:compact-header")).toBe(true);
      expect(host.height).toBe(56);
      expect(project.y - (host.y + host.height)).toBe(8);
      expect(project.width).toBe(host.width);
      expect(title.height).toBe(44);
      expect(title.y - (project.y + project.height) >= 16).toBe(true);
      expect(surface.y - (title.y + title.height)).toBe(8);
      // The mockup's `.pcmp`: the composer 4 above the home bar (the safe area), 8 in from each side.
      expect(size.height - (surface.y + surface.height)).toBe(size.safeArea.bottom + 4);
      expect([surface.x, surface.width]).toEqual([8, size.width - 16]);
      // Focusing the composer does not move the heading or the fields.
      await app.type("id:message-input", "x");
      expect(box(app, "new-workspace-title").y).toBe(heading.y);
      expect(box(app, "host-picker-trigger").y).toBe(host.y);
    } else {
      expect(app.shows("id:new-workspace-title")).toBe(true);
      expect(host.height).toBe(28);
      expect(project.y).toBe(host.y);
      expect(title.y < host.y).toBe(true);
      const form = box(app, "new-workspace-form");
      expect(Math.abs((box(app, "new-workspace-title").y + surface.y + surface.height) / 2 - (form.y + (form.height - 68) / 2)) < 4).toBe(true);
    }
  });
}

test("Android New session opens the Host and Project sheets; title Next moves to the draft", async () => {
  using app = await newSession(PHONE);
  await app.press("id:host-picker-trigger");
  await app.waitFor("id:new-workspace-host-picker-add-host");
  await app.press("id:new-workspace-host-picker-option-local");
  await app.waitFor("id:new-workspace-host-picker-add-host", { state: "gone" });
  await app.press("id:new-workspace-project-picker-trigger");
  await app.type("id:new-workspace-project-picker-search", "harb");
  await app.press("text:harbor-api");
  await app.waitFor("id:new-workspace-project-picker-search", { state: "gone" });
  await app.type("id:new-session-title-input", "Mobile setup");
  await app.submit("id:new-session-title-input");
  await app.keyboard.press("x");
  expect(app.value(INPUT)).toBe("x");
});

test("Android model settings: search, Back to the catalog, Back Home, Back to the draft", async () => {
  using app = await newSession(PHONE, { "@hoorse:dev/composer-catalog": "extended" });
  await app.press("id:combined-model-selector");
  await app.waitFor(SETTINGS);
  // The frame fills the panel, as tall as the largest snap point (90% of the window) less the handle; the model
  // sheet rests at 72% on a device (headless layout reports the panel unmoved; sheet-root.device checks the rest).
  const sheet = box(app, "agent-settings-bottom-sheet");
  expect(Math.abs(sheet.height - (PHONE.height * 0.9 - 25))).toBeLessThan(2);
  await app.press("id:agent-controls-model");
  await app.waitFor(MODEL_PAGE);
  await app.type("id:model-search-input", "opus");
  await app.waitFor("id:phone-model-search-results");
  await app.back();
  await app.waitUntil(() => app.value("id:model-search-input") === "");
  expect(app.shows(MODEL_PAGE)).toBe(true);
  await app.back();
  await app.waitFor(SETTINGS);
  await app.press("id:mode-option-ask");
  await app.back();
  await app.waitFor(SETTINGS, { state: "gone" });
  expect(app.shows(INPUT)).toBe(true);
});

test("Android 384 dp: the empty editor is one and a half content lines tall", async () => {
  using app = await open(SESSION, { ...PHONE, width: 384, height: 800, storage: { "@hoorse:dev/session-route": "ses_fx_idle" } });
  await app.waitFor(INPUT);
  const line = lineHeightOf(DEFAULT_APPEARANCE_SETTINGS.touch.contentFontSize, "content");
  const input = box(app, "message-input");
  expect(input.height).toBeGreaterThanOrEqual(1.5 * line - 1);
  expect(input.height).toBeLessThan(2 * line);
  const surface = box(app, "message-input-surface");
  expect(app.viewStyle("id:message-input-surface")?.cornerRadii).toEqual(Array(4).fill(RADIUS.control));
  expect(surface.height).toBe(input.height + 10 + 44 + 4 + 2);
  // Touch keeps no editor-to-toolbar gap: its discs already sit 6 pt into the 44 pt row.
  expect(box(app, "message-input-toolbar").y - (input.y + input.height)).toBe(0);
  // The composer lane equals the chat width: 8 in from each side at 384.
  expect([surface.x, surface.width]).toEqual([8, 384 - 16]);
});

test("Android 384 dp: the composer's touch controls keep 44 pt targets with the smaller Attach disc and context ring", async () => {
  const touch = composerToolbarGeometry(true, true);
  const wideTouch = composerToolbarGeometry(true, false);
  const pointer = composerToolbarGeometry(false, false);
  expect([touch.disc, touch.ring, touch.ringStroke, touch.slop]).toEqual([32, 12, 1.75, 6]);
  expect([touch.attachDisc, touch.attachGlyph, touch.attachSlop, touch.attachGap]).toEqual([26, 12, 9, 9]);
  expect(touch.ring).toBeLessThan(touch.disc);
  expect(touch.attachDisc).toBeLessThan(touch.disc);
  expect(touch.disc).toBe(TOOLBAR_DISC_SIZES.touch);
  expect([TOOLBAR_DISC_SIZES.touch, TOOLBAR_STOP_SIZES.touch, TOOLBAR_DISC_GLYPH_SIZES.touch, TOOLBAR_STOP_GLYPH_SIZES.touch]).toEqual([32, 32, 16, 15]);
  expect([TOOLBAR_ATTACH_SIZES.touch, TOOLBAR_ATTACH_GLYPH_SIZES.touch]).toEqual([26, 12]);
  expect([touch.top, touch.horizontal, touch.bottom]).toEqual([10, 12, 4]);
  expect([wideTouch.top, wideTouch.horizontal, wideTouch.bottom]).toEqual([12, 15, 5]);
  // Touch pickers keep their glyphs (16 beside a label, 20 icon-only), caret 12 and 44 pt row, even when the
  // New session screen asks for the content-size variant.
  expect([touch.row, touch.glyph, touch.iconGlyph, touch.caret]).toEqual([44, 16, 20, 12]);
  expect(composerToolbarGeometry(true, true, "content")).toEqual(touch);
  expect(composerToolbarGeometry(true, false, "content")).toEqual(wideTouch);
  expect([pointer.disc, pointer.ring, pointer.ringStroke, pointer.slop]).toEqual([28, 16, 1.75, undefined]);
  expect([pointer.attachDisc, pointer.attachGlyph, pointer.attachSlop, pointer.attachGap]).toEqual([24, 12, 2, 4]);
  expect([pointer.top, pointer.horizontal, pointer.bottom]).toEqual([11, 13, 7]);
  const slop = 6;
  const attachSlop = 9;
  using working = await open(SESSION, { ...PHONE, width: 384, height: 800, storage: { "@hoorse:dev/session-route": "ses_fx_working" } });
  await working.waitFor(INPUT);
  await working.waitFor("id:message-input-stop-button-disc");
  const attach = box(working, "message-input-attach-button");
  const chip = box(working, "combined-model-selector");
  const ring = box(working, "context-window-meter");
  const stop = box(working, "message-input-stop-button-disc");
  expect([attach.width, attach.height]).toEqual([26, 26]);
  expect([ring.width, ring.height]).toEqual([32, 32]);
  expect([stop.width, stop.height]).toEqual([32, 32]);
  expect(chip.height).toBe(32);
  // The touch target is 44: the frame plus touchFloorSlop (9 each side at Attach's 26, 6 at the 32 pt ring and Stop).
  for (const frame of [attach, ring, stop]) {
    expect(frame.height + 2 * (touchFloorSlop(frame.height) ?? 0)).toBe(44);
    expect(frame.width + 2 * (touchFloorSlop(frame.width) ?? 0)).toBe(44);
  }
  expect(attach.width + 2 * attachSlop).toBe(44);
  expect(chip.height + 2 * slop).toBe(44);
  // Neighbours' slops do not overlap: the + and the model chip, the chip and the ring, the ring and Stop.
  expect(chip.x - (attach.x + attach.width)).toBe(attachSlop);
  expect(attach.x + attach.width + attachSlop).toBeLessThanOrEqual(chip.x);
  expect(chip.x + chip.width + slop).toBeLessThanOrEqual(ring.x);
  expect(ring.x + ring.width + slop).toBeLessThanOrEqual(stop.x - slop);
  // The send disc has the same 32 pt frame and 44 pt target, clear of the ring and inside the composer.
  using idle = await open(SESSION, { ...PHONE, width: 384, height: 800, storage: { "@hoorse:dev/session-route": "ses_fx_idle" } });
  await idle.waitFor(INPUT);
  await idle.type(INPUT, "Hello");
  await idle.waitFor("id:message-input-send-button-disc");
  const send = box(idle, "message-input-send-button-disc");
  const idleRing = box(idle, "context-window-meter");
  const surface = box(idle, "message-input-surface");
  expect([send.width, send.height]).toEqual([32, 32]);
  expect(send.width + 2 * (touchFloorSlop(send.width) ?? 0)).toBe(44);
  expect(idleRing.x + idleRing.width + slop).toBeLessThanOrEqual(send.x - slop);
  expect(send.x + send.width + slop).toBeLessThanOrEqual(surface.x + surface.width);
});

test("iPad 834: the touch composer's Attach disc is 26 pt and its ring and Stop frames stay 32 pt; the model chip keeps its text size", async () => {
  using app = await open(SESSION, { ...IPAD, width: 834, height: 1194, storage: { "@hoorse:dev/session-route": "ses_fx_working" } });
  await app.waitFor(INPUT);
  await app.waitFor("id:message-input-stop-button-disc");
  for (const [id, size] of [["message-input-attach-button", 26], ["context-window-meter", 32], ["message-input-stop-button-disc", 32]] as const) {
    const frame = box(app, id);
    expect([frame.width, frame.height]).toEqual([size, size]);
  }
  // Touch picker labels take the reasoning picker's style: 14 pt, foreground-secondary. At this width the thinking
  // picker collapses to its glyph; the model and access labels still match. The weight is not pinned here: the
  // headless runner starts every iOS window in the phone idiom (it has no iPad), so it reads the phone's 450, not
  // an iPad's 400. The Android test below and font-weight.test.tsx pin the phone weights.
  const expected = { color: "#b2b2b2ff", fontSize: 14, letterSpacing: 0 };
  await app.waitFor("id:agent-thinking-selector");
  await app.waitFor("id:mode-control");
  const model = app.spanStyle("id:combined-model-selector >> text:Claude Sonnet 5.5");
  expect(model).toMatchObject(expected);
  expect(app.spanStyle("id:mode-control >> text:Full access")).toEqual(model);
});

test("Android: the model label and its inline thinking label share the reasoning picker's style (book, 450 on phones)", async () => {
  using app = await newSession(PHONE);
  const expected = { color: "#b2b2b2ff", fontSize: 14, fontWeight: 450, letterSpacing: 0 };
  const model = app.spanStyle("id:combined-model-selector >> text:Claude Sonnet 5.5");
  expect(model).toMatchObject(expected);
  expect(app.spanStyle("id:combined-model-selector >> text:High")).toEqual(model);
});

test("Android model settings: the chosen thinking level and mode move their fill, weight and colour", async () => {
  using app = await newSession(PHONE, { "@hoorse:dev/composer-catalog": "extended" });
  await app.press("id:combined-model-selector");
  await app.waitFor(SETTINGS);
  await app.waitFor("id:session-variant:low");
  // The sheet's home rows are 44 pt high (the single-line Model row and the hint rows alike).
  expect(Math.round(box(app, "agent-controls-model").height)).toBe(44);
  // A row stays mounted while the choice moves, so its tint, medium label and orange (Full access, only while chosen) must follow the selection.
  // The labels are scoped to their row. nth=0 takes the label before its hint ("Ask" is also in "Asks before acting"),
  // and the composer's toolbar repeats the chosen thinking level outside the row.
  const fill = (id: string) => app.viewStyle("id:" + id)?.backgroundColor ?? null;
  const label = (row: string, text: string) => app.spanStyle("id:" + row + " >> text:" + text + " >> nth=0")!;
  await app.press("id:session-variant:high");
  await app.wait(300);
  const lowRest = label("session-variant:low", "Low").fontWeight;
  await app.press("id:session-variant:low");
  await app.wait(300);
  expect(fill("session-variant:low")).not.toBe(null);
  expect(fill("session-variant:high")).toBe(null);
  expect(label("session-variant:low", "Low").fontWeight).toBeGreaterThan(lowRest);
  await app.press("id:session-variant:high");
  await app.wait(300);
  expect(fill("session-variant:high")).not.toBe(null);
  expect(fill("session-variant:low")).toBe(null);
  expect(label("session-variant:low", "Low").fontWeight).toBe(lowRest);
  await app.press("id:mode-option-allow");
  await app.wait(300);
  expect(fill("mode-option-allow")).toBe(null);
  expect(fill("mode-option-ask")).toBe(null);
  expect(label("mode-option-allow", "Full access").color).not.toBe(label("mode-option-ask", "Ask").color);
  await app.press("id:mode-option-ask");
  await app.wait(300);
  expect(fill("mode-option-ask")).not.toBe(null);
  expect(fill("mode-option-allow")).toBe(null);
  expect(label("mode-option-ask", "Ask").fontWeight).toBeGreaterThan(label("mode-option-allow", "Full access").fontWeight);
  expect(label("mode-option-allow", "Full access").color).toBe(label("mode-option-ask", "Ask").color);
});

test("Android model browser: an expanded provider's list fits its models, capped at 220", async () => {
  // The open provider's list is its rows (36 pt each, plus the list's 4 pt bottom padding), up to the 220 cap where it scrolls.
  // Default catalog: Anthropic is open with its 3 models, so the card ends at the last row instead of 220 pt down.
  using app = await newSession(PHONE);
  await app.press("id:combined-model-selector");
  await app.waitFor(SETTINGS);
  await app.press("id:agent-controls-model");
  await app.waitFor(MODEL_PAGE);
  await app.waitFor("id:compact-model-list");
  await app.wait(300);
  const list = box(app, "compact-model-list");
  expect(list.height).toBe(3 * 36 + 4);
  const rows = ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"].map((id) => box(app, "model-row-anthropic-" + id));
  for (const row of rows) expect(row.y >= list.y && row.y + row.height <= list.y + list.height).toBe(true);
  expect(Math.max(...rows.map((row) => row.y + row.height))).toBe(list.y + list.height - 4);
  // The long catalog's Bulk provider (300 models) still caps at 220 and scrolls inside it.
  using bulk = await open(ENTRY, { ...PHONE, storage: { [ROUTE]: "session:ses_fx_idle", "@hoorse:dev/composer-catalog": "long" } });
  await bulk.waitFor("id:launch-cover", { state: "gone" });
  await bulk.press("id:combined-model-selector");
  await bulk.waitFor(SETTINGS);
  await bulk.press("id:agent-controls-model");
  await bulk.waitFor(MODEL_PAGE);
  await bulk.press("id:model-picker-section-provider-bulk");
  await bulk.waitFor("id:model-row-bulk-bulk-model-001");
  await bulk.wait(300);
  expect(box(bulk, "compact-model-list").height).toBe(220);
  await bulk.scroll("id:compact-model-list", 1000);
  await bulk.waitUntil(() => {
    const frame = bulk.layout("id:model-row-bulk-bulk-model-030");
    const frameList = bulk.layout("id:compact-model-list");
    return !!frame && !!frameList && frame.y >= frameList.y && frame.y + frame.height <= frameList.y + frameList.height + 1;
  });
});

test("Android long-press Send queues once; Return is a newline", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: { [ROUTE]: "session:ses_fx_working" } });
  await app.waitFor("id:message-input-stop-button");
  expect(app.shows(SHORT_PLACEHOLDER)).toBe(true);
  await app.type(INPUT, "First");
  await app.keyboard.press("enter");
  await app.type(INPUT, "Second");
  expect(app.value(INPUT)).toBe("First\nSecond");
  expect(promptCalls(app)).toEqual([]);
  await app.longPress("id:message-input-send-button");
  await app.waitFor("id:message-input-stop-button");
  expect(promptCalls(app).length).toBe(1);
  expect(promptCalls(app)[0]?.body).toMatchObject({ text: "First\nSecond", delivery: "queue" });
});
test("Android: tapping Send puts the keyboard down (the editor no longer takes keys)", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: { [ROUTE]: "session:ses_fx_idle" } });
  // The cold launch cover can still sit over the phone; a press under it lands on the cover.
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.waitFor(INPUT);
  await app.type(INPUT, "Hello there");
  await app.press("id:message-input-send-button");
  await app.waitUntil(() => promptCalls(app).length === 1);
  await app.keyboard.press("x");
  expect(app.value(INPUT)).toBe("");
});

test("Split View preserves the editor across fullscreen and a wider viewport", async () => {
  using app = await newSession({ ...IPAD, width: 375 });
  const draft = "One long line that wraps in a compact editor. ".repeat(5);
  await app.type(INPUT, draft);
  expect(box(app, "message-input").height > 30).toBe(true);
  await app.press("id:composer-fullscreen-enter");
  await app.waitFor(EDITOR);
  expect(app.value(INPUT)).toBe(draft);
  expect(app.shows("id:host-picker-trigger")).toBe(false);
  await app.setViewport(834, 1194);
  await app.press("id:composer-fullscreen-exit");
  await app.waitFor("id:new-workspace-title");
  expect(app.value(INPUT)).toBe(draft);
});

test("Android New session keeps a failed Create in the fullscreen editor", async () => {
  using app = await newSession(PHONE, { "@hoorse:dev/composer-fail-create": "session" });
  const draft = "First line\nSecond line\nThird line";
  await app.type(INPUT, draft);
  await app.press("id:composer-fullscreen-enter");
  await app.waitFor(EDITOR);
  await app.press(CREATE);
  await app.waitFor("id:new-workspace-error");
  expect(app.shows(EDITOR)).toBe(true);
  expect(app.value(INPUT)).toBe(draft);
  await app.press(CREATE);
  await app.waitFor("id:dev-session-messages");
  expect(promptCalls(app).map((call) => call.body?.text)).toEqual([draft]);
});

test("Android session: Back leaves fullscreen with the draft and transcript in place", async () => {
  using app = await open(SESSION, { ...PHONE, storage: { "@hoorse:dev/session-route": "ses_fx_idle" } });
  await app.waitFor(INPUT);
  const draft = "First line\nSecond line\nThird line\n".repeat(4);
  // Pasted, not typed: 144 keys are 144 host round trips, the slow wait a loaded sweep timed out on.
  await app.paste(INPUT, { text: draft });
  expect(box(app, "message-input").height).toBe(160);
  const inline = box(app, "session-composer-lane");
  await app.press("id:composer-fullscreen-enter");
  await app.waitFor(EDITOR);
  expect(app.shows("id:message-input-toolbar")).toBe(true);
  expect(box(app, "session-composer-lane").height > inline.height).toBe(true);
  await app.back();
  await app.waitFor(EDITOR, { state: "gone" });
  expect(app.shows("id:session-screen")).toBe(true);
  expect(app.value(INPUT)).toBe(draft);
  expect(box(app, "session-composer-lane").height).toBe(inline.height);
});

test("Android track rail scrolls and opens its tasks sheet", async () => {
  using app = await open(ENTRY, {
    ...PHONE,
    storage: {
      [ROUTE]: "session:ses_fx_timeline",
      "@hoorse:dev/composer-pane-width": "250",
      "@hoorse:dev/composer-shells": JSON.stringify([{ sessionID: "ses_fx_timeline", title: "bun run dev" }]),
    },
  });
  await app.waitFor("id:composer-track-scroll");
  await app.waitFor("id:background-work-pill");
  const first = box(app, "agent-task-list-header");
  await app.scroll("id:composer-track-scroll", 60);
  expect(box(app, "agent-task-list-header").x).toBeLessThan(first.x);
  await app.scroll("id:composer-track-scroll", -60);
  await app.press("id:agent-task-list-header");
  await app.waitFor("id:agent-task-list-header-panel");
  expect(app.texts()).toContain("Tasks");
  await app.back();
  await app.waitFor("id:agent-task-list-header-panel", { state: "gone" });
  // Both pills are mounted in this rail. Closing Tasks must leave Background work able to open.
  await app.scroll("id:composer-track-scroll", 1000);
  await app.press("id:background-work-pill");
  await app.waitFor("id:background-work-pill-panel");
  await app.back();
  await app.waitFor("id:background-work-pill-panel", { state: "gone" });
  expect(app.shows("id:sidebar-frame")).toBe(false);
});

test("Android: a track sheet with more rows than its 80 % cap scrolls to its last row", async () => {
  // Twenty-four shells make Background work's sheet taller than the window allows: a content-sized
  // ComposerMenuSheet (no snap points), whose list must scroll inside the sheet's frame.
  const titles = Array.from({ length: 24 }, (_, i) => `bun run job-${String(i + 1).padStart(2, "0")}`);
  using app = await open(ENTRY, {
    ...PHONE,
    storage: {
      [ROUTE]: "session:ses_fx_idle",
      "@hoorse:dev/composer-shells": JSON.stringify(titles.map((title) => ({ sessionID: "ses_fx_idle", title }))),
    },
  });
  await app.waitFor("id:background-work-pill");
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.press("id:background-work-pill");
  await app.waitFor("id:background-work-pill-panel-scroll");
  await app.waitUntil(() => titles.every((title) => app.layout(`text:${title}`) !== null));
  const sheet = box(app, "background-work-pill-panel")!;
  const list = box(app, "background-work-pill-panel-scroll")!;
  const rows = titles.map((title) => ({ title, frame: app.layout(`text:${title}`)! }));
  const lowest = rows.reduce((a, b) => (b.frame.y > a.frame.y ? b : a));
  // The list is bounded: its rows run past its frame, and the frame sits inside the sheet, which stays under 80 % of the window.
  expect(Math.max(...rows.map((row) => row.frame.y + row.frame.height))).toBeGreaterThan(list.y + list.height);
  expect(list.y + list.height).toBeLessThanOrEqual(sheet.y + sheet.height + 1);
  expect(sheet.height).toBeLessThanOrEqual(PHONE.height * 0.8 + 1);
  // Scrolling reveals the last row.
  await app.scroll("id:background-work-pill-panel-scroll", 1000);
  await app.waitUntil(() => app.shows(`text:${lowest.title}`));
  expect(app.shows(`text:${lowest.title}`)).toBe(true);
});

test("Android file picker enforces the budget left after a previous attachment", async () => {
  using app = await newSession(PHONE);
  const firstSize = 3 * 1024 * 1024;
  app.onPick(() => [{ name: "first.bin", data: new Uint8Array(firstSize) }]);
  await app.press("id:message-input-attach-button");
  await app.press("id:message-input-attach-file");
  await app.waitFor("id:composer-file-attachment-pill");
  app.onPick(() => [{ name: "second.bin", data: new Uint8Array(2 * 1024 * 1024) }]);
  await app.press("id:message-input-attach-button");
  await app.press("id:message-input-attach-file");
  await app.waitFor("id:composer-send-error");
  expect(app.picks()[1]?.maxSize).toBe(1024 * 1024);
  expect(app.count("id:composer-file-attachment-pill")).toBe(1);
  expect(app.texts().join("\n")).toContain("Attachments are limited to 4 MiB per prompt");
});

test("iPad Split View accepts a pasted image and Android requests a compatible photo", async () => {
  {
    using app = await newSession({ ...IPAD, width: 375 });
    await app.paste(INPUT, { files: [PNG_PATH] });
    await app.waitFor("id:composer-image-attachment-pill");
    expect(app.value(INPUT)).toBe("");
    await app.press("id:composer-attachment-remove");
    await app.waitFor("id:composer-image-attachment-pill", { state: "gone" });
  }
  {
    using app = await newSession(PHONE);
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
    app.onPick(() => [{ name: "dot.png", type: "image/png", data: png }]);
    await app.press("id:message-input-attach-button");
    await app.press("id:message-input-attach-image");
    await app.waitFor("id:composer-image-attachment-pill");
    expect(app.picks()[0]).toMatchObject({ kind: "images", multiple: true, maxDimension: 2000, format: "compatible" });
    expect(Math.round(app.picks()[0]!.quality! * 100)).toBe(85);
  }
});

test("Paste image is offered on iOS but hidden on Android where the clipboard reader is unavailable", async () => {
  {
    using app = await newSession(PHONE);
    await app.press("id:message-input-attach-button");
    await app.waitFor("id:message-input-attach-image");
    expect(app.shows("id:message-input-attach-paste-image")).toBe(false);
  }
  {
    using app = await newSession(IPAD);
    await app.press("id:message-input-attach-button");
    await app.waitFor("id:message-input-attach-paste-image");
  }
});

test("Android: Open on a Code Mode script's row shows its code in a bottom sheet; back closes it", async () => {
  using app = await open(ENTRY, {
    ...PHONE,
    storage: { [ROUTE]: "session:ses_fx_idle", "@hoorse:dev/composer-script-job": JSON.stringify({ sessionID: "ses_fx_idle" }) },
  });
  await app.waitFor("id:background-work-pill");
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.press("id:background-work-pill");
  await app.press("id:background-work-open-cm_fx_script");
  await app.waitFor("id:script-job-dialog");
  await app.waitUntil(() => app.texts().some((text) => text.includes("fixture-6")));
  const sheet = box(app, "script-job-dialog");
  // A sheet, not a card: the full width of the screen, leaving its top to the chat (its frame at the 65 % rest, below 90 %).
  expect(sheet.x).toBe(0);
  expect(sheet.width).toBe(PHONE.width);
  expect(sheet.y > PHONE.height * 0.1).toBe(true);
  expect(sheet.height < PHONE.height * 0.9).toBe(true);
  await app.back();
  await app.waitFor("id:script-job-dialog", { state: "gone" });
});

// The device fixture (dev/MobileFixtureApp.tsx, the entry of the phone screens) writes the platform the phone screens
// name their artifacts by; the screens wait for that key, so a headless run of the same entry checks it too.
test("the device fixture entry writes its platform to storage for the phone screens", async () => {
  using app = await open("../../../../dev/MobileFixtureApp.tsx", PHONE);
  await app.waitUntil(() => app.storage()["harness.platform"] !== undefined);
  expect(app.storage()["harness.platform"]).toBe("android");
});

test("weights: the phone agent settings sheet's regular labels are 450 (the book weight, 50 heavier on phones); the toolbar model label too", async () => {
  const app = await newSession(PHONE);
  expect(app.spanStyle("id:combined-model-selector >> text:Claude Sonnet 5.5").fontWeight).toBe(450);
  await app.press("id:combined-model-selector");
  await app.waitFor("id:agent-settings-bottom-sheet");
  expect(app.spanStyle("id:agent-settings-bottom-sheet >> text:Model").fontWeight).toBe(450);
  expect(app.spanStyle("id:agent-settings-bottom-sheet >> text:Low").fontWeight).toBe(450);
  app.dispose();
});
