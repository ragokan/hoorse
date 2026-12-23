// Merged from several former test files: each keeps its tests under its own describe.
// Run: nsh test src/features/session/dev/session.entry-d.test.tsx
import { describe, type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { THEME_OPTIONS } from "../../../ui/tokens";
import { GLOBAL_FORM, LONG_QUESTION, STORED_THUMBS, TIMELINE_FIXTURE_IDS } from "../../timeline/dev/fixture";

await warmUp("./Entry.tsx", { platform: "android", width: 412, height: 915, safeArea: { top: 24, bottom: 24 } });
await warmUp("./SyncStatusEntry.tsx", { platform: "macos", width: 900, height: 400 });

describe("session.questions.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const FIXTURE_KEY = "@hoorse:dev/session-fixture";
  const FORMS_RECORD_KEY = "@hoorse:dev/session-forms-record";
  const ANDROID = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
  const MAC = { platform: "macos" as const, width: 1280, height: 900 };
  const PHONE_384 = { ...ANDROID, width: 384 };
  const IPAD = { platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } };
  /** A question the fixture asks a minute in (`askQuestion`), on a manual clock: after every wait before it. */
  const ASK_AFTER = 60_000;
  const CARD = "id:question-form-card";

  async function session(size: typeof ANDROID | typeof MAC | typeof IPAD, route: string, fixture: object = {}, clock?: object): Promise<App> {
    const app = await open("./Entry.tsx", {
      ...size,
      ...(clock ? { clock } : {}),
      storage: { [ROUTE_KEY]: route, [FIXTURE_KEY]: JSON.stringify(fixture) },
    });
    await app.waitFor("id:session-screen", { timeout: 10_000 });
    await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
    return app;
  }

  const box = (app: App, selector: string) => app.layout(selector)!;
  const bottom = (layout: { y: number; height: number }) => layout.y + layout.height;
  const records = (app: App) => JSON.parse(app.storage()[FORMS_RECORD_KEY] ?? "[]") as { form: string; action: string; answer?: unknown }[];

  test("android: the question's buttons sit at the bottom of its card, side by side under the field; nothing is docked, and answering goes through the card", async () => {
    using app = await session(ANDROID, fixtureIds.needsAnswer);
    await app.waitFor(`id:agent-stream >> ${CARD}`);
    // Nothing is docked above the composer: the card holds the buttons and the session's notices hold none.
    expect(app.count("id:session-requests >> id:question-form-card")).toBe(0);
    expect(app.count("id:composer-dock >> id:question-form-primary-action")).toBe(0);
    expect(app.count(`${CARD} >> id:question-form-dismiss`)).toBe(1);
    expect(app.count(`${CARD} >> id:question-form-primary-action`)).toBe(1);
    // `split`: Dismiss and Next on one row, 8 apart, Next the wider (1.4 shares to 1), under the own-answer field; the reason
    // follows them on its fixed line.
    const input = box(app, "id:question-form-input");
    const dismiss = box(app, `${CARD} >> id:question-form-dismiss`);
    const primary = box(app, `${CARD} >> id:question-form-primary-action`);
    const status = box(app, `${CARD} >> id:question-form-status`);
    expect(dismiss.y).toBeGreaterThanOrEqual(bottom(input));
    expect(primary.y).toBe(dismiss.y);
    expect(primary.x).toBe(dismiss.x + dismiss.width + 8);
    expect(primary.width).toBeGreaterThan(dismiss.width);
    expect(status.y).toBeGreaterThanOrEqual(bottom(primary));
    expect(bottom(box(app, CARD))).toBeGreaterThanOrEqual(bottom(status));
    expect(app.shows(`${CARD} >> text:Choose an option or type your own answer.`)).toBe(true);
    expect(app.enabled(`${CARD} >> id:question-form-primary-action`)).toBe(false);
    // Compact touch buttons are 32 pt with a `compact` (14) label; the reason's own line sits under them.
    expect(Math.round(dismiss.height)).toBe(32);
    expect(app.spanStyle(`${CARD} >> id:question-form-dismiss >> text:Dismiss`).fontSize).toBe(14);

    // Answered end to end through the card: an option, Next; another option, Next; the confirmation, Submit.
    await app.press("label:Redis");
    await app.waitUntil(() => app.enabled(`${CARD} >> id:question-form-primary-action`));
    expect(app.accessibility(`${CARD} >> id:question-form-primary-action`)?.label).toBe("Next");
    // With no reason to show, the buttons sit directly on the card's own bottom inset: equal to its side padding
    // (input x less the card's x, 1 pt ring inside), so no reserved empty line stands under them.
    await app.waitFor("id:question-form-status", { state: "gone" });
    const side = Math.round(input.x - box(app, CARD).x);
    expect(side).toBe(16);
    expect(Math.round(bottom(box(app, CARD)) - bottom(box(app, `${CARD} >> id:question-form-primary-action`)))).toBe(side);
    expect(Math.round(bottom(box(app, CARD)) - bottom(box(app, `${CARD} >> id:question-form-dismiss`)))).toBe(side);
    await app.press(`${CARD} >> id:question-form-primary-action`);
    await app.waitFor("text:Which invalidation signals apply?");
    await app.press("label:TTL");
    await app.waitUntil(() => app.enabled(`${CARD} >> id:question-form-primary-action`));
    await app.press(`${CARD} >> id:question-form-primary-action`);
    await app.waitFor(`${CARD} >> text:Warm the cache on deploy?`);
    expect(app.accessibility(`${CARD} >> id:question-form-primary-action`)?.label).toBe("Submit");
    await app.press("label:Warm the cache on deploy?");
    await app.press(`${CARD} >> id:question-form-primary-action`);
    await app.waitUntil(() => records(app).length === 1);
    expect(records(app)[0]).toEqual({ form: "frm_fx_cache", action: "reply", answer: { q0: "redis", q1: ["ttl"], q2: true } });
    await app.waitFor(CARD, { state: "gone" });
  });

  test("android: the question tabs show each question's title, take a 44 pt press and mark the answered ones", async () => {
    using app = await session(ANDROID, fixtureIds.needsAnswer);
    await app.waitFor(`${CARD} >> id:question-form-question-nav-1`);
    const nav = box(app, "id:question-form-question-nav");
    const card = box(app, CARD);
    const titles = ["Which cache should search results use?", "Which invalidation signals apply?", "Warm the cache on deploy?"];
    // The last question is a boolean that defaults to false, so its tab already carries the check; the first two start unanswered.
    const initiallyAnswered = [false, false, true];
    for (const [index, title] of titles.entries()) {
      const tab = box(app, `${CARD} >> id:question-form-question-nav-${index + 1}`);
      expect(Math.round(tab.height)).toBe(28);
      expect(tab.height + 2 * 8).toBeGreaterThanOrEqual(44);
      expect(tab.width).toBeGreaterThanOrEqual(72);
      expect(tab.width).toBeLessThanOrEqual(nav.width);
      expect(tab.clipped).toBe(false);
      expect(tab.x).toBeGreaterThanOrEqual(nav.x - 0.5);
      expect(tab.x + tab.width).toBeLessThanOrEqual(nav.x + nav.width + 0.5);
      expect(tab.y).toBeGreaterThanOrEqual(nav.y - 0.5);
      expect(tab.y + tab.height).toBeLessThanOrEqual(nav.y + nav.height + 0.5);
      expect(tab.x + tab.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
      expect(app.shows(`${CARD} >> id:question-form-question-nav-${index + 1} >> text:${title}`)).toBe(true);
      expect(app.spanStyle(`${CARD} >> id:question-form-question-nav-${index + 1} >> text:${title}`).fontSize).toBe(14);
      expect(app.shows(`${CARD} >> id:question-form-question-nav-${index + 1}-check`)).toBe(initiallyAnswered[index]);
    }
    // No separate active-question line under the tabs: the chosen tab carries its title already.
    expect(app.count("id:question-form-active-title")).toBe(0);
    // Answer the first question: its tab takes the check; the active tab is the foreground one.
    await app.press("label:Redis");
    await app.waitFor(`${CARD} >> id:question-form-question-nav-1-check`);
    expect(app.spanStyle(`${CARD} >> id:question-form-question-nav-1 >> text:${titles[0]}`).color).toBe("#e7e7e7ff");
    // Moving to the second question reveals it and its own answer state (unanswered: no check yet).
    await app.press(`${CARD} >> id:question-form-question-nav-2`);
    await app.waitUntil(() => app.accessibility(`${CARD} >> id:question-form-question-nav-2`)?.selected === true);
    expect(app.shows(`${CARD} >> id:question-form-question-nav-2-check`)).toBe(false);
    await app.press("label:TTL");
    await app.waitFor(`${CARD} >> id:question-form-question-nav-2-check`);
  });

  test("android: Dismiss in the card dismisses the question", async () => {
    using app = await session(ANDROID, fixtureIds.needsAnswer);
    await app.waitFor(`${CARD} >> id:question-form-dismiss`);
    await app.press(`${CARD} >> id:question-form-dismiss`);
    await app.waitUntil(() => records(app).length === 1);
    expect(records(app)[0]).toEqual({ form: "frm_fx_cache", action: "cancel" });
    await app.waitFor(CARD, { state: "gone" });
  });

  test("android: a second pending question keeps its buttons in its own card, side by side; dismissing the first leaves the second's", async () => {
    using app = await session(ANDROID, fixtureIds.needsAnswer, { askQuestion: { sessionID: fixtureIds.needsAnswer, after: ASK_AFTER } }, {});
    await app.waitFor(CARD);
    await app.wait(ASK_AFTER);
    await app.waitUntil(() => app.count(CARD) === 2);
    const first = `${CARD} >> nth=0`;
    const second = `${CARD} >> nth=1`;
    expect(app.count(`${first} >> id:question-form-dismiss`)).toBe(1);
    expect(app.count(`${second} >> id:question-form-dismiss`)).toBe(1);
    const dismiss = box(app, `${second} >> id:question-form-dismiss`);
    const primary = box(app, `${second} >> id:question-form-primary-action`);
    // `split`: one row, 8 apart, Next the wider.
    expect(primary.y).toBe(dismiss.y);
    expect(primary.x).toBe(dismiss.x + dismiss.width + 8);
    expect(app.accessibility(`${first} >> id:question-form-primary-action`)?.label).toBe("Next");
    await app.press(`${first} >> id:question-form-dismiss`);
    await app.waitUntil(() => app.count(CARD) === 1);
    expect(app.accessibility(`${CARD} >> id:question-form-primary-action`)?.label).toBe("Submit");
    expect(app.count(`${CARD} >> id:question-form-dismiss`)).toBe(1);
    expect(app.shows(`${CARD} >> text:Which option should I take?`)).toBe(true);
  });

  test("android: a typed answer stays in the card, with its buttons", async () => {
    using app = await session(ANDROID, fixtureIds.needsAnswer, {}, {});
    await app.waitFor(`${CARD} >> id:question-form-primary-action`);
    await app.type("id:question-form-input", "Memcached");
    expect(app.value("id:question-form-input")).toBe("Memcached");
    expect(app.count(`${CARD} >> id:question-form-dismiss`)).toBe(1);
    expect(app.count(`${CARD} >> id:question-form-primary-action`)).toBe(1);
  });

  test("the Mac keeps the question's buttons in the card, in a row", async () => {
    using app = await session(MAC, fixtureIds.needsAnswer);
    await app.waitFor(`id:agent-stream >> ${CARD}`);
    await app.wait(300);
    const dismiss = box(app, `${CARD} >> id:question-form-dismiss`);
    const primary = box(app, `${CARD} >> id:question-form-primary-action`);
    expect(primary.y).toBe(dismiss.y);
    expect(primary.x - (dismiss.x + dismiss.width)).toBe(8);
    await app.press("label:Redis");
    await app.waitUntil(() => app.enabled(`${CARD} >> id:question-form-primary-action`));
    await app.press(`${CARD} >> id:question-form-primary-action`);
    await app.waitFor("text:Which invalidation signals apply?");
  });
  test("android: a long question reads at the transcript's width, not in a capped box above the composer", async () => {
    using app = await session(ANDROID, fixtureIds.needsAnswer, { longQuestion: true });
    await app.waitFor("id:agent-stream >> id:question-form-card");
    await app.waitFor(`text:${LONG_QUESTION.last}`);
    expect(app.count("id:session-requests >> id:question-form-card")).toBe(0);
    // The pending cards' inset: 8 on each side (the composer's compact side inset).
    const stream = box(app, "id:agent-stream");
    const card = box(app, "id:question-form-card");
    expect(card.x).toBe(stream.x + 8);
    expect(card.width).toBe(stream.width - 16);
    // Scrolled up to its start, the whole question shows: no box above the composer cuts it.
    await app.scroll("id:agent-stream-list", -600);
    await app.wait(200);
    const question = box(app, "id:question-form-current-question");
    expect(question.clipped).toBe(false);
    expect(question.height).toBeGreaterThan(300);
    expect(question.y).toBeGreaterThanOrEqual(box(app, "id:agent-stream-list").y);
    // The question's Markdown at the question role (15 on the phone; Markdown compact="question") on 21 pt lines.
    const paragraph = app.spanStyle(`text:${LONG_QUESTION.description.split("\n\n")[0]}`);
    expect([paragraph.fontSize, paragraph.lineHeight]).toEqual([15, 21]);
    // The reason at note (13 on the phone, the mockup's `.qhint`); the answers are `Button`s at `sm` (32 pt on
    // touch) with their labels a step down (`compact`, 14).
    expect(app.spanStyle(`${CARD} >> text:Choose an option or type your own answer.`).fontSize).toBe(13);
    expect(app.spanStyle(`${CARD} >> text:Next`).fontSize).toBe(14);
    expect(Math.round(box(app, `${CARD} >> id:question-form-primary-action`).height)).toBe(32);
  });

  test("android: a question that arrives while the reader is at the transcript's end comes into view", async () => {
    using app = await session(ANDROID, fixtureIds.longTimeline, { askQuestion: { sessionID: fixtureIds.longTimeline, after: ASK_AFTER } }, {});
    await app.waitFor("text:Finish the loop conversion and run the whole suite.", { timeout: 10_000 });
    await app.waitFor("id:permission-request-card");
    await app.wait(500);
    await app.wait(ASK_AFTER);
    await app.waitFor("id:question-form-card");
    await app.wait(500);
    const list = box(app, "id:agent-stream-list");
    const card = box(app, "id:question-form-card");
    expect(card.y).toBeGreaterThanOrEqual(list.y);
    expect(bottom(card)).toBeLessThanOrEqual(bottom(list));
    expect(app.shows("id:question-form-card >> text:Which option should I take?")).toBe(true);
  });

  test("android: a question that arrives while the reader is scrolled up leaves the reading place alone", async () => {
    using app = await session(ANDROID, fixtureIds.longTimeline, { askQuestion: { sessionID: fixtureIds.longTimeline, after: ASK_AFTER } }, {});
    await app.waitFor("text:Finish the loop conversion and run the whole suite.", { timeout: 10_000 });
    await app.waitFor("id:permission-request-card");
    await app.wait(500);
    await app.scroll("id:agent-stream-list", -900);
    await app.wait(500);
    const anchor = "text:Jitter trades a little average latency for far fewer thundering herds.";
    const before = box(app, anchor);
    await app.wait(ASK_AFTER);
    await app.waitUntil(() => app.count("id:question-form-card") === 1);
    await app.wait(500);
    expect(box(app, anchor).y).toBe(before.y);
    expect(app.shows("id:scroll-to-bottom-button")).toBe(true);
    // The jump button is 40 pt with 2 pt of hit slop all round = the 44 pt touch target.
    const jump = box(app, "id:scroll-to-bottom-button");
    expect([Math.round(jump.width), Math.round(jump.height)]).toEqual([40, 40]);
    expect(jump.height + 2 * 2).toBeGreaterThanOrEqual(44);
  });

  /** A reader scrolled up a little, the question and the permission card docked at the transcript's end below. */
  async function scrolledUpAboveCards(size: typeof ANDROID | typeof MAC, fixture: object = { askQuestion: { sessionID: fixtureIds.longTimeline, after: ASK_AFTER } }) {
    const app = await session(size, fixtureIds.longTimeline, fixture, {});
    await app.waitFor("text:Finish the loop conversion and run the whole suite.", { timeout: 10_000 });
    await app.waitFor("id:permission-request-card");
    await app.wait(500);
    await app.wait(ASK_AFTER);
    await app.waitFor("id:question-form-card");
    await app.wait(500);
    await app.scroll("id:agent-stream-list", -200);
    await app.waitUntil(() => app.shows("id:scroll-to-bottom-button"));
    return app;
  }

  /** How far above the list's bottom the Scroll to bottom control sits. */
  const controlOffset = (app: App) => bottom(box(app, "id:agent-stream-list")) - bottom(box(app, "id:scroll-to-bottom-container"));

  test("android: Scroll to bottom sits the dock gap above the pending cards that end the transcript, not over them", async () => {
    using app = await scrolledUpAboveCards(ANDROID);
    const cards = box(app, "id:agent-stream-pending-requests");
    // Scrolled up a little, the cards have ridden up and the control rides with their current top:
    // clear of the cards by the dock gap, neither over them nor left floating where their top was.
    const buttonBottom = bottom(box(app, "id:scroll-to-bottom-button"));
    expect(buttonBottom).toBeLessThanOrEqual(cards.y);
    expect(cards.y - buttonBottom).toBeLessThanOrEqual(12);
  });

  test("android: scrolled past the docked cards, Scroll to bottom rests by the composer, not mid-list", async () => {
    using app = await scrolledUpAboveCards(ANDROID);
    await app.scroll("id:agent-stream-list", -5000);
    await app.wait(500);
    const cards = box(app, "id:agent-stream-pending-requests");
    const list = box(app, "id:agent-stream-list");
    // The cards are below the viewport now: the lift they needed is gone.
    expect(cards.y).toBeGreaterThan(bottom(list));
    expect(controlOffset(app)).toBeLessThanOrEqual(80);
  });

  test("mac: scrolled past the docked cards, the disc rests by the composer", async () => {
    using app = await scrolledUpAboveCards(MAC);
    await app.scroll("id:agent-stream-list", -5000);
    await app.wait(500);
    const cards = box(app, "id:agent-stream-pending-requests");
    const list = box(app, "id:agent-stream-list");
    expect(cards.y).toBeGreaterThan(bottom(list));
    expect(controlOffset(app)).toBeLessThanOrEqual(80);
  });

  test("android: cards taller than the list leave Scroll to bottom inside it", async () => {
    using app = await scrolledUpAboveCards({ ...ANDROID, height: 520 });
    const list = box(app, "id:agent-stream-list");
    expect(box(app, "id:agent-stream-pending-requests").height).toBeGreaterThan(list.height);
    expect(box(app, "id:scroll-to-bottom-button").y).toBeGreaterThanOrEqual(list.y);
  });

  /** The top of `selector`'s layout once it stops moving (a smooth wheel notch glides for a few frames). */
  async function settledTop(app: App, selector: string): Promise<number> {
    let last = Number.NaN;
    let top = Number.NaN;
    await app.waitUntil(() => {
      top = app.layout(selector)?.y ?? Number.NaN;
      const settled = top === last;
      last = top;
      return settled;
    });
    return top;
  }

  test("mac: wheel notches over the list's centre keep scrolling past a docked permission card (the disc does not swallow them)", async () => {
    // The reviewer's case (a session waiting on an edit permission), at 1200x800 with the sidebar docked and the wider chat.
    using app = await open("./Entry.tsx", {
      platform: "macos",
      width: 1200,
      height: 800,
      storage: { [ROUTE_KEY]: fixtureIds.longTimeline, "@hoorse:dev/session-sidebar": "1", "@hoorse:app-settings": JSON.stringify({ chatWidth: "wider" }) },
    });
    await app.waitFor("id:session-screen", { timeout: 10_000 });
    await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
    await app.waitFor("id:permission-request-card");
    const anchor = "text:Finish the loop conversion and run the whole suite. >> nth=0";
    const tops = [await settledTop(app, anchor)];
    for (let notch = 0; notch < 3; notch++) {
      await app.wheel("id:agent-stream-list", { y: -200 });
      tops.push(await settledTop(app, anchor));
    }
    // Every notch slides the transcript down the viewport.
    for (let i = 1; i < tops.length; i++) expect(tops[i]! - tops[i - 1]!).toBeGreaterThan(100);
  });

  test("mac: while a docked question and permission ride past the list's centre, the disc does not sit over it", async () => {
    using app = await open("./Entry.tsx", {
      platform: "macos",
      width: 1200,
      height: 800,
      clock: {},
      storage: {
        [ROUTE_KEY]: fixtureIds.longTimeline,
        [FIXTURE_KEY]: JSON.stringify({ askQuestion: { sessionID: fixtureIds.longTimeline, after: ASK_AFTER } }),
        "@hoorse:dev/session-sidebar": "1",
        "@hoorse:app-settings": JSON.stringify({ chatWidth: "wider" }),
      },
    });
    await app.waitFor("id:session-screen", { timeout: 10_000 });
    await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
    await app.waitFor("id:permission-request-card");
    await app.wait(ASK_AFTER);
    await app.waitFor(CARD);
    await app.wait(500);
    const anchor = "text:Finish the loop conversion and run the whole suite. >> nth=0";
    const list = box(app, "id:agent-stream-list");
    const centre = list.y + list.height / 2;
    const tops = [await settledTop(app, anchor)];
    let overCentre = 0;
    for (let notch = 0; notch < 3; notch++) {
      await app.wheel("id:agent-stream-list", { y: -200 });
      tops.push(await settledTop(app, anchor));
      const disc = box(app, "id:scroll-to-bottom-button");
      if (disc.y <= centre && bottom(disc) >= centre) overCentre++;
    }
    expect(overCentre).toBe(0);
    for (let i = 1; i < tops.length; i++) expect(tops[i]! - tops[i - 1]!).toBeGreaterThan(100);
  });

  test("android: a question's choices are plain text in the text colour, chosen or not, file names too", async () => {
    const files = [
      { value: "view", label: "agent-stream-view.tsx" },
      { value: "card", label: "question-form-card.tsx" },
    ];
    const fixture = { askQuestion: { sessionID: fixtureIds.longTimeline, after: ASK_AFTER, title: "Which file should we look at next?", options: files } };
    using app = await scrolledUpAboveCards(ANDROID, fixture);
    await app.press("id:scroll-to-bottom-button");
    await app.waitFor("text:agent-stream-view.tsx");
    // theme.json: foreground for every label (not accent-bright, the colour a file link takes); the chosen state is the radio and fill.
    expect(app.spanStyle("text:agent-stream-view.tsx").color).toBe("#e7e7e7ff");
    expect(app.spanStyle("text:question-form-card.tsx").color).toBe("#e7e7e7ff");
    await app.press("label:agent-stream-view.tsx");
    await app.waitUntil(() => app.enabled(`${CARD} >> id:question-form-primary-action`));
    expect(app.spanStyle("text:question-form-card.tsx").color).toBe("#e7e7e7ff");
  });

  test("android: a tap on a choice's label selects it, a file name's too", async () => {
    const files = [
      { value: "view", label: "agent-stream-view.tsx" },
      { value: "card", label: "question-form-card.tsx" },
    ];
    const fixture = { askQuestion: { sessionID: fixtureIds.longTimeline, after: ASK_AFTER, title: "Which file should we look at next?", options: files } };
    using app = await scrolledUpAboveCards(ANDROID, fixture);
    await app.press("id:scroll-to-bottom-button");
    await app.waitFor("text:question-form-card.tsx");
    expect(app.enabled(`${CARD} >> id:question-form-primary-action`)).toBe(false);
    // The label's own text, not the radio: a file name there is not a link that opens the file.
    await app.press("text:question-form-card.tsx");
    await app.waitUntil(() => app.enabled(`${CARD} >> id:question-form-primary-action`));
    expect(app.spanStyle("text:question-form-card.tsx").color).toBe("#e7e7e7ff");
    expect(app.spanStyle("text:agent-stream-view.tsx").color).toBe("#e7e7e7ff");
  });

  test("mac at 834 with the sidebar docked: the question tabs are 28 tall and stay inside the nav", async () => {
    const app = await open("./Entry.tsx", {
      ...MAC,
      width: 834,
      storage: { [ROUTE_KEY]: fixtureIds.needsAnswer, [FIXTURE_KEY]: "{}", "@hoorse:dev/session-sidebar": "1" },
    });
    await app.waitFor("id:session-screen", { timeout: 10_000 });
    await app.waitFor(`id:agent-stream >> ${CARD}`);
    await app.wait(500);
    const tabs = [1, 2, 3].map((n) => box(app, `id:question-form-question-nav-${n}`));
    const nav = box(app, "id:question-form-question-nav");
    for (const tab of tabs) {
      expect(tab.height).toBe(28);
      // A tab stays inside the nav and wraps rather than shrinking the row; only a title wider than the card truncates.
      expect(tab.width).toBeLessThanOrEqual(nav.width);
      expect(tab.x).toBeGreaterThanOrEqual(nav.x);
      expect(tab.x + tab.width).toBeLessThanOrEqual(nav.x + nav.width);
    }
    // Tabs read at 15; a label may sit 2 under that, no further: the `compact` step, 14.5.
    expect(app.spanStyle("id:question-form-question-nav-1 >> text:/Which cache/").fontSize).toBe(14.5);
    app.dispose();
  });

  // Titled tabs wrap on every layout: no tab narrower than 72 or wider than the nav, rows a press-target pitch apart
  // (the Mac's 28 + 6 gap; a touch iPad's 28 + 16, so the 44 pt press areas of two rows meet but do not overlap).
  for (const [name, size, rowPitch] of [
    ["macos 1280", MAC, 34],
    ["ios iPad 834", IPAD, 44],
  ] as const) {
    test(`${name}: fifteen questions' titled tabs wrap onto further rows and stay pressable`, async () => {
      using app = await session(size, fixtureIds.needsAnswer, { manyQuestions: 15 });
      const tab = (n: number) => `${CARD} >> id:question-form-question-nav-${n}`;
      await app.waitFor(tab(15));
      const card = box(app, CARD);
      const nav = box(app, "id:question-form-question-nav");
      const tabs = Array.from({ length: 15 }, (_, index) => box(app, tab(index + 1)));
      for (const layout of tabs) {
        expect(Math.round(layout.height)).toBe(28);
        expect(layout.width).toBeGreaterThanOrEqual(72);
        expect(layout.width).toBeLessThanOrEqual(nav.width);
        expect(layout.x).toBeGreaterThanOrEqual(card.x);
        expect(layout.x + layout.width).toBeLessThanOrEqual(card.x + card.width);
      }
      const rows = [...new Set(tabs.map((layout) => Math.round(layout.y)))].sort((p, q) => p - q);
      expect(rows.length).toBeGreaterThan(1);
      expect(rows[1]! - rows[0]!).toBe(rowPitch);
      for (const n of [15, 8, 1]) {
        await app.press(tab(n));
        await app.waitUntil(() => app.accessibility(tab(n))?.selected === true);
      }
    });
  }

  // Touch card buttons are 32 pt (`sm`) with the Button's own 6 pt vertical hit slop (44 pressed) and a `compact`
  // label (14); only a pointer takes the 30 pt `xs` (its label 14.5). Both labels and glyphs are a step down.
  for (const [name, size, height, label] of [
    ["ios iPad 834", IPAD, 32, 14],
    ["android 384", PHONE_384, 32, 14],
    ["macos 1280", MAC, 30, 14.5],
  ] as const) {
    test(`${name}: the question card's and the permission card's buttons are ${height} tall`, async () => {
      using ask = await session(size, fixtureIds.needsAnswer);
      await ask.waitFor(`${CARD} >> id:question-form-primary-action`);
      for (const id of ["question-form-dismiss", "question-form-primary-action"]) {
        const button = box(ask, `${CARD} >> id:${id}`);
        expect(Math.round(button.height)).toBe(height);
        if (height === 32) expect(button.height + 2 * 6).toBeGreaterThanOrEqual(44);
      }
      expect(ask.spanStyle(`${CARD} >> id:question-form-primary-action >> text:Next`).fontSize).toBe(label);
      expect(ask.spanStyle(`${CARD} >> id:question-form-dismiss >> text:Dismiss`).fontSize).toBe(label);
      using permit = await session(size, fixtureIds.needsPermission);
      await permit.waitFor("id:permission-request-card");
      for (const id of ["permission-request-deny", "permission-request-action-always", "permission-request-accept"]) {
        const button = box(permit, `id:${id}`);
        expect(Math.round(button.height)).toBe(height);
        if (height === 32) expect(button.height + 2 * 6).toBeGreaterThanOrEqual(44);
      }
      expect(permit.spanStyle("id:permission-request-accept >> text:Accept").fontSize).toBe(label);
    });
  }

  test("android 384: ten questions' titled tabs wrap onto further rows, mark each answer and stay in view", async () => {
    using app = await session(PHONE_384, fixtureIds.needsAnswer, { manyQuestions: 10 });
    const tab = (n: number) => `${CARD} >> id:question-form-question-nav-${n}`;
    const title = (n: number) => `Is step ${n} done?`;
    const current = `${CARD} >> id:question-form-current-question`;
    const primary = `${CARD} >> id:question-form-primary-action`;
    await app.waitFor(tab(10));
    const card = box(app, CARD);
    const nav = box(app, "id:question-form-question-nav");
    expect(app.count("id:question-form-question-nav-scroll")).toBe(0);
    expect(nav.width).toBeLessThanOrEqual(card.width);
    let width = 0;
    for (let n = 1; n <= 10; n++) {
      expect(app.shows(`${tab(n)} >> text:${title(n)}`)).toBe(true);
      const layout = box(app, tab(n));
      expect(Math.round(layout.height)).toBe(28);
      expect(layout.width).toBeGreaterThanOrEqual(72);
      expect(layout.width).toBeLessThanOrEqual(nav.width);
      expect(layout.clipped).toBe(false);
      expect(layout.x).toBeGreaterThanOrEqual(nav.x - 0.5);
      expect(layout.x + layout.width).toBeLessThanOrEqual(nav.x + nav.width + 0.5);
      expect(layout.x + layout.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
      expect(layout.y).toBeGreaterThanOrEqual(nav.y - 0.5);
      expect(layout.y + layout.height).toBeLessThanOrEqual(nav.y + nav.height + 0.5);
      if (n === 1) width = layout.width;
      // Seven tabs are the same width, and each keeps it once its check shows (the check sits in the tab's gap before its label).
      if (n <= 7) expect(layout.width).toBe(width);
    }
    const rows = [...new Set(Array.from({ length: 10 }, (_, index) => Math.round(box(app, tab(index + 1)).y)))].sort((p, q) => p - q);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows[1]! - rows[0]!).toBe(44);
    // Answer seven questions through Next: each answered tab takes its check.
    for (let n = 1; n <= 7; n++) {
      await app.waitFor(`${current} >> text:${title(n)}`);
      await app.press(`${CARD} >> label:Yes`);
      await app.waitUntil(() => app.enabled(primary));
      if (n < 7) await app.press(primary);
    }
    for (let n = 1; n <= 10; n++) expect(app.shows(`${tab(n)}-check`)).toBe(n <= 7);
    // Move to the last question: its wrapped tab is selected and stays inside the card.
    await app.press(primary);
    await app.waitUntil(() => app.accessibility(tab(8))?.selected === true);
    await app.waitFor(`${current} >> text:${title(8)}`);
    await app.press(`${CARD} >> label:Yes`);
    await app.waitUntil(() => app.enabled(primary));
    await app.press(primary);
    await app.waitUntil(() => app.accessibility(tab(9))?.selected === true);
    await app.waitFor(`${current} >> text:${title(9)}`);
    await app.press(`${CARD} >> label:Yes`);
    await app.waitUntil(() => app.enabled(primary));
    await app.press(primary);
    await app.waitUntil(() => app.accessibility(tab(10))?.selected === true);
    await app.waitFor(`${current} >> text:${title(10)}`);
    const shown = box(app, tab(10));
    expect(shown.clipped).toBe(false);
    expect(shown.x).toBeGreaterThanOrEqual(nav.x - 0.5);
    expect(shown.x + shown.width).toBeLessThanOrEqual(nav.x + nav.width + 0.5);
    expect(shown.y).toBeGreaterThanOrEqual(card.y);
    expect(shown.y + shown.height).toBeLessThanOrEqual(card.y + card.height);
  });

  test("android 384: six long question titles wrap inside the card with no sideways scroll", async () => {
    const titles = [
      "Which cache should search results use?",
      "Which invalidation signals apply?",
      "Warm the cache on deploy?",
      "Should the rollout pause on Friday?",
      "Who owns the Monday morning release?",
      "What should we watch after launch?",
    ];
    using app = await session(PHONE_384, fixtureIds.needsAnswer, { questionTitles: titles });
    const tab = (n: number) => `${CARD} >> id:question-form-question-nav-${n}`;
    await app.waitFor(tab(6));
    expect(app.count("id:question-form-question-nav-scroll")).toBe(0);
    const card = box(app, CARD);
    const nav = box(app, "id:question-form-question-nav");
    expect(nav.width).toBeLessThanOrEqual(card.width);
    expect(nav.height).toBeGreaterThan(28);
    const rows: number[] = [];
    for (let n = 1; n <= 6; n++) {
      expect(app.shows(`${tab(n)} >> text:${titles[n - 1]}`)).toBe(true);
      const layout = box(app, tab(n));
      expect(Math.round(layout.height)).toBe(28);
      expect(layout.clipped).toBe(false);
      expect(layout.x).toBeGreaterThanOrEqual(nav.x - 0.5);
      expect(layout.x + layout.width).toBeLessThanOrEqual(nav.x + nav.width + 0.5);
      expect(layout.x + layout.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
      expect(layout.y).toBeGreaterThanOrEqual(nav.y - 0.5);
      expect(layout.y + layout.height).toBeLessThanOrEqual(nav.y + nav.height + 0.5);
      if (!rows.includes(Math.round(layout.y))) rows.push(Math.round(layout.y));
    }
    rows.sort((p, q) => p - q);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows[1]! - rows[0]!).toBe(44);
    // The roles stay tablist/tab, and a wrapped tab selects when pressed.
    expect(app.accessibility("id:question-form-question-nav")?.role).toBe("tablist");
    expect(app.accessibility(tab(1))).toMatchObject({ role: "tab", selected: true, label: "Question 1 of 6" });
    await app.press(tab(6));
    await app.waitUntil(() => app.accessibility(tab(6))?.selected === true);
    expect(app.accessibility(tab(6))).toMatchObject({ role: "tab", selected: true, label: "Question 6 of 6" });
    expect(app.accessibility(tab(1))?.selected).toBe(false);
    const selected = box(app, tab(6));
    expect(selected.clipped).toBe(false);
    expect(selected.x + selected.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
  });

  test("android 384: two short question titles stay on one 28 pt row, 6 apart", async () => {
    using app = await session(PHONE_384, fixtureIds.needsAnswer, { questionTitles: ["Morning stable", "Board in stable?"] });
    const tab = (n: number) => `${CARD} >> id:question-form-question-nav-${n}`;
    await app.waitFor(tab(2));
    const nav = box(app, "id:question-form-question-nav");
    const first = box(app, tab(1));
    const second = box(app, tab(2));
    expect(app.count("id:question-form-question-nav-scroll")).toBe(0);
    expect(Math.round(nav.height)).toBe(28);
    expect(Math.round(second.y)).toBe(Math.round(first.y));
    expect(second.x - (first.x + first.width)).toBe(6);
    expect(second.x + second.width).toBeLessThanOrEqual(nav.x + nav.width + 0.5);
  });

  test("macos: a long title narrower than the card keeps its full width; one wider than the card fits the nav", async () => {
    const fits = "Which cache strategy should the search service use in production?";
    const wider =
      "This question title is deliberately much longer than the entire question card so that it has to be truncated with an ellipsis at the card edge";
    using app = await session(MAC, fixtureIds.needsAnswer, { questionTitles: [fits, wider, "Morning stable"] });
    const tab = (n: number) => `${CARD} >> id:question-form-question-nav-${n}`;
    await app.waitFor(tab(3));
    const nav = box(app, "id:question-form-question-nav");
    const full = box(app, tab(1));
    expect(full.width).toBeGreaterThan(320);
    expect(full.width).toBeLessThanOrEqual(nav.width);
    expect(full.clipped).toBe(false);
    expect(app.shows(`${tab(1)} >> text:${fits}`)).toBe(true);
    const label = box(app, `${tab(1)} >> text:${fits}`);
    expect(label.x + label.width).toBeLessThanOrEqual(full.x + full.width + 0.5);
    const clamped = box(app, tab(2));
    expect(clamped.width).toBeLessThanOrEqual(nav.width + 0.5);
    expect(clamped.x).toBeGreaterThanOrEqual(nav.x - 0.5);
    expect(clamped.x + clamped.width).toBeLessThanOrEqual(nav.x + nav.width + 0.5);
    expect(clamped.clipped).toBe(false);
    const clippedLabel = box(app, `${tab(2)} >> text:${wider}`);
    expect(clippedLabel.x + clippedLabel.width).toBeLessThanOrEqual(clamped.x + clamped.width + 0.5);
  });

  test("macos: the question tabs keep their tablist roles, and the arrow keys move between them", async () => {
    using app = await session(MAC, fixtureIds.needsAnswer);
    const tab = (n: number) => `${CARD} >> id:question-form-question-nav-${n}`;
    await app.waitFor(tab(3));
    expect(app.accessibility("id:question-form-question-nav")?.role).toBe("tablist");
    for (let n = 1; n <= 3; n++) expect(app.accessibility(tab(n))).toMatchObject({ role: "tab", label: `Question ${n} of 3` });
    expect(app.accessibility(tab(1))?.selected).toBe(true);
    // From the input, Shift+Tab goes back through the radio group to the tab list, one stop at the selected tab;
    // Right moves the focus to the next tab and selects it.
    await app.type("id:question-form-input", "x");
    await app.keyboard.press("shift+tab");
    await app.keyboard.press("shift+tab");
    await app.keyboard.press("right");
    await app.waitUntil(() => app.accessibility(tab(2))?.selected === true);
    await app.keyboard.press("right");
    await app.waitUntil(() => app.accessibility(tab(3))?.selected === true);
    await app.waitFor("label:Warm the cache on deploy?");
    expect(app.accessibility(tab(1))?.selected).toBe(false);
    expect(app.accessibility(tab(2))?.selected).toBe(false);
  });

  test("mac: a long Allow always pattern list is one truncated line, its full text the accessibility label", async () => {
    using app = await session(MAC, fixtureIds.needsPermission, { longSave: true });
    const scope = "id:permission-request-card >> id:permission-request-saved-scope";
    await app.waitFor(scope);
    const line = box(app, scope);
    const card = box(app, "id:permission-request-card");
    // One base line: 21 at the Mac's 15 (the base step's line height).
    expect(Math.round(line.height)).toBe(21);
    expect(line.x + line.width).toBeLessThanOrEqual(card.x + card.width);
    const label = app.accessibility(scope)?.label ?? "";
    expect(label).toContain("Allow always remembers this action for these patterns in this OpenCode project, across sessions:");
    expect(label).toContain("pg_dump --schema=billing_v2 --file=backups/pre-billing-v2.dump *");
    expect(label).toContain("psql -c 'vacuum analyze billing.*' *");
  });

  /** The WCAG contrast of `text` (`#rrggbb[aa]`) over `fill` (`#rrggbbaa`, translucent) painted on the opaque `surface`. */
  function contrastOnFill(text: string, fill: string, surface: string): number {
    const channels = (hex: string) => [1, 3, 5, 7].map((offset) => (offset < hex.length ? parseInt(hex.slice(offset, offset + 2), 16) : 255));
    const [fillRed, fillGreen, fillBlue, fillAlpha] = channels(fill);
    const under = channels(surface);
    const painted = [fillRed!, fillGreen!, fillBlue!].map((value, index) => under[index]! + (value - under[index]!) * (fillAlpha! / 255));
    const luminance = (rgb: number[]) =>
      rgb
        .map((value) => value / 255)
        .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
        .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
    const [light, dark] = [luminance(channels(text).slice(0, 3)), luminance(painted)].sort((a, b) => b - a);
    return (light! + 0.05) / (dark! + 0.05);
  }

  test("mac: choice labels read in the normal colour and descriptions at AA on both fills in every theme", async () => {
    const ratios: Record<string, Record<string, number>> = { unchosen: {}, chosen: {} };
    for (const { name, colors } of THEME_OPTIONS) {
      using app = await open("./Entry.tsx", {
        ...MAC,
        storage: { [ROUTE_KEY]: fixtureIds.needsAnswer, [FIXTURE_KEY]: "{}", "@hoorse:app-settings": JSON.stringify({ theme: name }) },
      });
      await app.waitFor("id:session-screen", { timeout: 10_000 });
      await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
      const palette = colors as unknown as Record<string, string>;
      const foreground = `${palette.foreground!.toLowerCase()}ff`;
      const description = "text:Shared across instances, needs ops work";
      await app.waitFor(`${CARD} >> ${description}`);
      // The label reads in the normal foreground whether chosen or not; only the description is muted, stepped up on the chosen fill.
      expect(app.spanStyle("text:Redis")!.color).toBe(foreground);
      expect(app.spanStyle(description)!.color).toBe(`${palette.foregroundMuted!.toLowerCase()}ff`);
      ratios.unchosen[name] = contrastOnFill(app.spanStyle(description)!.color!, app.viewStyle("label:Redis")!.backgroundColor ?? "#00000000", app.viewStyle(CARD)!.backgroundColor!);
      await app.press("label:Redis");
      // The chosen row paints its accent fill (a translucent `#rrggbbaa`).
      await app.waitUntil(() => parseInt(app.viewStyle("label:Redis")!.backgroundColor!.slice(7, 9), 16) > 0);
      expect(app.spanStyle("text:Redis")!.color).toBe(foreground);
      expect(app.spanStyle(description)!.color).toBe(`${palette.foregroundSecondary!.toLowerCase()}ff`);
      ratios.chosen[name] = contrastOnFill(app.spanStyle(description)!.color!, app.viewStyle("label:Redis")!.backgroundColor!, app.viewStyle(CARD)!.backgroundColor!);
    }
    for (const fill of Object.keys(ratios)) expect(Object.keys(ratios[fill]!).length).toBe(THEME_OPTIONS.length);
    expect(Object.entries(ratios.unchosen).filter(([, ratio]) => ratio < 4.5)).toEqual([]);
    expect(Object.entries(ratios.chosen).filter(([, ratio]) => ratio < 4.5)).toEqual([]);
  });

  test("android 384: a titled tab takes a press in its slop, above and below it and sideways into the 6 pt gap", async () => {
    using app = await session(PHONE_384, fixtureIds.needsAnswer, { questionTitles: ["One", "Two", "Three"] });
    const tab = (n: number) => `${CARD} >> id:question-form-question-nav-${n}`;
    await app.waitFor(tab(3));
    const second = box(app, tab(2));
    expect(box(app, tab(3)).x - (second.x + second.width)).toBe(6);
    const selected = (n: number) => app.accessibility(tab(n))?.selected === true;
    // A press just outside tab 2's box selects it (tab 1 is selected before each press). Sideways the press area takes
    // half the gap (3 pt: `rowIconHitSlop`), so two tabs' areas never meet; above and below it takes 8 (44 pressed).
    for (const [x, y] of [
      [-2, second.height / 2],
      [second.width + 2, second.height / 2],
      [second.width / 2, -7],
      [second.width / 2, second.height + 7],
    ] as const) {
      await app.press(tab(1));
      await app.waitUntil(() => selected(1));
      await app.press(tab(2), { position: { x, y } });
      await app.waitUntil(() => selected(2));
    }
  });

  test("android: the Other field reads as selected once it holds text (it adds to the option still chosen), and not before", async () => {
    using app = await session(ANDROID, fixtureIds.needsAnswer);
    await app.waitFor(`id:agent-stream >> ${CARD}`);
    const other = "id:question-form-input";
    expect(app.accessibility(other)?.selected).toBe(false);
    await app.press("label:Redis");
    await app.type(other, "Valkey");
    await app.waitUntil(() => app.accessibility(other)?.selected === true);
    // The chosen option keeps its own state: the answer is both, as the model sends it (evaluateForm).
    expect(app.spanStyle("text:Redis").color).toBe("#e7e7e7ff");
  });

  test("the route's chat answers a folder-wide form; a side chat does not show it", async () => {
    using app = await session({ ...MAC, width: 1440 }, fixtureIds.longTimeline, { globalForm: { after: 300 } });
    await app.waitFor("text:Finish the loop conversion and run the whole suite.", { timeout: 10_000 });
    await app.waitFor(`id:session-screen >> id:agent-stream >> text:${GLOBAL_FORM.question}`);
    await app.waitUntil(() => app.enabled("id:side-chat-availability"));
    await app.press("id:side-chat-availability");
    await app.waitFor("id:side-chat-session >> id:session-composer");
    await app.wait(300);
    expect(app.count(`id:side-chat-session >> text:${GLOBAL_FORM.question}`)).toBe(0);
    expect(app.count("id:side-chat-session >> id:pending-inputs-global-forms")).toBe(0);
  });

  test("android: a side panel's chat says where folder-wide forms are answered", async () => {
    using app = await session(ANDROID, fixtureIds.parent, { globalForm: { after: 300 } });
    await app.waitFor("id:subagents-track-header", { timeout: 10_000 });
    await app.press("id:subagents-track-header");
    await app.waitFor(`id:subagents-track-row-${fixtureIds.childRunning}`);
    await app.press(`id:subagents-track-row-${fixtureIds.childRunning}`);
    await app.waitFor("id:side-chat-session");
    await app.waitFor("id:side-chat-session >> id:pending-inputs-global-forms");
    expect(app.shows("text:Close the side panel to answer folder input in the main conversation.")).toBe(true);
    expect(app.count(`id:side-chat-session >> text:${GLOBAL_FORM.question}`)).toBe(0);
  });
});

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
    // Four tabs are wider than the panel and the strip keeps its place, so the new tab's close control starts under "+".
    await app.scroll("id:side-panel-tab-row", 100);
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

describe("sync-status.test", () => {
  async function toast(): Promise<App> {
    const app = await open("./SyncStatusEntry.tsx", { platform: "macos", width: 900, height: 400, clock: {} });
    await app.waitFor("id:set-none");
    return app;
  }

  const shown = (app: App, state: "loading" | "reconnecting" | "updating") => app.count(`id:agent-${state}-toast`) > 0;

  test("Updating messages shows after the delay, and never for a check that finishes inside it", async () => {
    const app = await toast();
    await app.press("id:set-updating");
    expect(shown(app, "updating")).toBe(false);
    await app.clock!.runFor(300);
    expect(shown(app, "updating")).toBe(false);
    await app.clock!.runFor(400);
    expect(shown(app, "updating")).toBe(true);
    expect(app.shows("Updating messages")).toBe(true);
    await app.press("id:set-none");
    expect(shown(app, "updating")).toBe(false);
    await app.press("id:set-updating");
    await app.clock!.runFor(300);
    await app.press("id:set-none");
    await app.clock!.runFor(500);
    expect(shown(app, "updating")).toBe(false);
  });

  // A resume, a created chat and a repair are quiet: the chat is not known to be behind. A check that
  // outlasts the ceiling still shows, so a stuck sync cannot hide.
  test("a quiet catch-up shows only once it outlasts the ceiling, and never inside it", async () => {
    const app = await toast();
    await app.press("id:set-quiet-updating");
    await app.clock!.runFor(1_000);
    expect(shown(app, "updating")).toBe(false);
    await app.clock!.runFor(2_200);
    expect(shown(app, "updating")).toBe(true);
    await app.press("id:set-none");
    expect(shown(app, "updating")).toBe(false);
    await app.press("id:set-quiet-updating");
    await app.clock!.runFor(1_500);
    await app.press("id:set-none");
    await app.clock!.runFor(2_500);
    expect(shown(app, "updating")).toBe(false);
  });

  test("keeps a returning window's reattach quiet, then reports it if it stalls", async () => {
    const app = await toast();
    await app.press("id:set-quiet-reconnecting");
    await app.clock!.runFor(1_000);
    expect(shown(app, "reconnecting")).toBe(false);
    await app.clock!.runFor(2_200);
    expect(shown(app, "reconnecting")).toBe(true);
  });

  test("keeps the blank-chat and connection states immediate, without naming the host", async () => {
    const app = await toast();
    await app.press("id:set-loading");
    expect(shown(app, "loading")).toBe(true);
    expect(app.shows("Loading conversation")).toBe(true);
    await app.press("id:set-reconnecting");
    expect(shown(app, "reconnecting")).toBe(true);
    expect(shown(app, "loading")).toBe(false);
    expect(app.shows("Reconnecting")).toBe(true);
  });
});

describe("session.permission-diff.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const FIXTURE_KEY = "@hoorse:dev/session-fixture";
  const ANDROID = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
  const MAC = { platform: "macos" as const, width: 1280, height: 900 };
  const PHONE_384 = { ...ANDROID, width: 384 };
  const VIEWER = "id:permission-request-card >> id:diff-viewer";
  const DETAILS = "id:permission-request-card >> id:tool-call-details";

  /** The session with its edit permission docked: `fixture` as the fixture's options, `ready` a line of the diff to wait for. */
  async function edit(size: typeof ANDROID | typeof MAC, fixture: object, ready: string): Promise<App> {
    const app = await open("./Entry.tsx", { ...size, storage: { [ROUTE_KEY]: fixtureIds.longTimeline, [FIXTURE_KEY]: JSON.stringify(fixture) } });
    await app.waitFor("id:session-screen", { timeout: 10_000 });
    await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
    await app.waitFor(VIEWER);
    await app.waitFor(`${VIEWER} >> ${ready}`);
    await app.wait(500);
    return app;
  }
  const longEdit = (size: typeof ANDROID | typeof MAC) => edit(size, { longEdit: true }, "text:/const url/ >> nth=0");

  // On a compact phone the card's details are capped at 40 % of the window, not 200 pt: 13 pt code wrapped under 384 pt of
  // width runs a six-line edit to about 230 pt, which 200 cut in the middle of its last line.
  for (const [name, fixture, ready] of [
    ["a six-line edit", {}, "text:/Math.round/ >> nth=0"],
    ["a long edit", { longEdit: true }, "text:/const url/ >> nth=0"],
  ] as const) {
    test(`android 384: the docked edit permission shows ${name} whole`, async () => {
      using app = await edit(PHONE_384, fixture, ready);
      expect(app.layout(DETAILS)!.height).toBeGreaterThanOrEqual(app.layout(VIEWER)!.height);
    });
  }

  test("android: a window's 40 % is the cap the docked edit permission's details scroll past", async () => {
    using app = await edit({ ...PHONE_384, height: 400 }, {}, "text:/Math.round/ >> nth=0");
    expect(Math.round(app.layout(DETAILS)!.height)).toBe(160);
  });

  test("android 384: the tool call sheet wraps the edit's long line as the permission card does", async () => {
    using app = await longEdit(PHONE_384);
    const rows = "id:tool-call-badge-header";
    await app.press(`${rows} >> nth=${app.count(rows) - 1}`);
    await app.waitFor("id:tool-call-sheet");
    const sheet = "id:tool-call-sheet >> id:diff-viewer";
    await app.waitFor(`${sheet} >> text:/const url/ >> nth=0`);
    const view = app.layout(sheet)!;
    const segments = app.count(`${sheet} >> text:/\\S/`);
    for (let i = 0; i < segments; i++) {
      const at = app.layout(`${sheet} >> text:/\\S/ >> nth=${i}`)!;
      expect(at.x + at.width).toBeLessThanOrEqual(view.x + view.width);
    }
  });

  test("android: the docked edit permission's long line wraps inside its card, the sign at the line's first row", async () => {
    using app = await longEdit(ANDROID);
    const view = app.layout(VIEWER)!;
    // The row height is a context line's; unwrapped, the diff is 4 rows and its insets, wrapped the two long lines take several each.
    const row = app.layout(`${VIEWER} >> text:/return attempt/`)!.height;
    expect(view.height).toBeGreaterThan(8 * row);
    const segments = app.count(`${VIEWER} >> text:/\\S/`);
    for (let i = 0; i < segments; i++) {
      const at = app.layout(`${VIEWER} >> text:/\\S/ >> nth=${i}`)!;
      expect(at.x + at.width).toBeLessThanOrEqual(view.x + view.width);
    }
    expect(app.count(`${VIEWER} >> text:\u2212`)).toBe(1);
    expect(app.count(`${VIEWER} >> text:+`)).toBe(1);
    const minus = app.layout(`${VIEWER} >> text:\u2212`)!;
    const first = app.layout(`${VIEWER} >> text:/const url/ >> nth=0`)!;
    expect(minus.y).toBe(first.y);
    expect(first.x).toBeGreaterThan(minus.x + minus.width);
  });

  test("macos: the same card's long line stays one row and scrolls sideways", async () => {
    using app = await longEdit(MAC);
    const view = app.layout(VIEWER)!;
    const row = app.layout(`${VIEWER} >> text:/return attempt/`)!.height;
    expect(view.height).toBeLessThan(8 * row);
    expect(app.layout(DETAILS)!.height).toBeLessThanOrEqual(200);
    const line = app.layout(`${VIEWER} >> text:/const url/ >> nth=0`)!;
    expect(line.height).toBe(row);
    expect(line.width).toBeGreaterThan(view.width);
  });
});

describe("session.stored-media.test", () => {
  const MAC = { platform: "macos" as const, width: 1280, height: 900 };
  const READS_KEY = "@hoorse:dev/session-media-reads";
  const reads = (app: App) => JSON.parse(app.storage()[READS_KEY] ?? "[]") as string[];
  const tile = (name: "wide" | "tall", state: string) => `label:Open ${name}.png >> id:tool-image-thumbnail${state}`;

  async function thumbs(fixture: object): Promise<App> {
    const app = await open("./Entry.tsx", {
      ...MAC,
      storage: {
        "@hoorse:dev/session-route": TIMELINE_FIXTURE_IDS.thumbs,
        "@hoorse:dev/session-fixture": JSON.stringify({ thumbs: true, storedThumbs: true, ...fixture }),
        "@hoorse:dev/session-sync": "0",
      },
    });
    await app.waitFor("id:user-message-image", { timeout: 15_000 });
    await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
    return app;
  }

  test("a prompt's stored screenshots are read once; a failed one keeps its place and is read again when pressed", async () => {
    using app = await thumbs({ flakyMedia: STORED_THUMBS.wide });
    await app.waitFor(tile("tall", ""));
    await app.waitFor(tile("wide", "-failed"));
    const failed = app.layout("label:Open wide.png")!;
    expect(reads(app)).toEqual([STORED_THUMBS.wide, STORED_THUMBS.tall]);
    // No timer reads it again.
    await app.wait(1500);
    expect(reads(app)).toHaveLength(2);
    await app.press("label:Open wide.png");
    await app.waitFor("id:attachment-lightbox-image");
    await app.keyboard.press("escape");
    await app.waitFor(tile("wide", ""));
    expect(reads(app)).toEqual([STORED_THUMBS.wide, STORED_THUMBS.tall, STORED_THUMBS.wide]);
    expect(app.layout("label:Open wide.png")).toEqual(failed);
    // Kept in memory: offline they still show and open.
    await app.press("id:dev-host-offline");
    await app.waitFor(tile("tall", ""));
    await app.press("label:Open tall.png");
    await app.waitFor("id:attachment-lightbox-image");
    expect(reads(app)).toHaveLength(3);
  });

  test("offline, a stored screenshot that was never read holds its place, and is read once the host is back", async () => {
    using app = await thumbs({ flakyMedia: STORED_THUMBS.wide });
    await app.waitFor(tile("wide", "-failed"));
    await app.press("id:dev-host-offline");
    await app.waitFor(tile("wide", "-offline"));
    expect(app.count(tile("tall", ""))).toBe(1);
    await app.press("id:dev-host-online");
    await app.waitFor(tile("wide", ""));
    expect(reads(app)).toHaveLength(3);
  });
});
