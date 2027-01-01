// Pending cards at the transcript's end: a question arriving, Scroll to bottom and the wheel past them, choices, folder-wide forms.
//   nsh test src/features/session/dev/session.questions-scroll.test.tsx
import { describe, type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { GLOBAL_FORM } from "../../timeline/dev/fixture";
import { ROUTE_KEY, FIXTURE_KEY, ANDROID, MAC, ASK_AFTER, CARD, session, box, bottom } from "./session.questions-kit";

await warmUp("./Entry.tsx", { platform: "android", width: 412, height: 915, safeArea: { top: 24, bottom: 24 } });

describe("session.questions.test", () => {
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
