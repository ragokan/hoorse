// A transcript at its end stays there while a turn streams in and after a prompt is sent. The rows the stream view
// hands its List keep their keys across a delta, a turn footer and a row moving from the live head into history, so
// the List keeps its measured sizes and its end pin instead of replacing every row.
//   nsh test src/features/timeline/dev/stream-follow.test.tsx
import { type App, expect, open, test } from "nsh/test";

const LIST = "id:agent-stream-list";
const FOOTER = "id:turn-footer";
const INDICATOR = "id:turn-working-indicator";
const ROUTE = "@hoorse:app/last-route";
const SESSION = JSON.stringify({ kind: "session", sessionId: "ses_stream_follow", hostId: "local" });
const PROMPT = "Check the transcript ends at this prompt.";

const last = (app: App, selector: string) => `${selector} >> nth=${app.count(selector) - 1}`;

function openTranscript(): Promise<App> {
  return open("./StreamFollowEntry.tsx", { platform: "macos", width: 1470, height: 900, clock: {}, storage: { [ROUTE]: SESSION } });
}

/** How far the last view `selector` names ends above (positive) or below (negative) the list's bottom edge. */
function gapToBottom(app: App, selector: string): number | null {
  const list = app.layout(LIST);
  const box = app.count(selector) > 0 ? app.layout(last(app, selector)) : null;
  return list && box ? Math.round(list.y + list.height - (box.y + box.height)) : null;
}

async function settle(app: App) {
  let before: number | null = null;
  for (let looks = 0; looks < 50; looks++) {
    const now = gapToBottom(app, FOOTER);
    if (now !== null && now === before) return;
    before = now;
    await app.wait(200);
  }
}

test("a turn streaming at the end of a long transcript keeps the end in view", async () => {
  using app = await openTranscript();
  await app.waitFor(LIST, { timeout: 60_000 });
  await app.wait(800);
  const strays: number[] = [];
  const frame = (i: number) => {
    const gap = gapToBottom(app, INDICATOR);
    if (gap === null || gap < 0) strays.push(i);
  };
  await app.host.send("stream-start");
  for (let i = 0; i < 26; i++) {
    await app.host.send("stream-text", { delta: "chunk of streamed text that wraps in the column. " });
    frame(i);
    await app.wait(20);
  }
  await app.host.send("stream-tool");
  frame(26);
  for (let i = 27; i < 67; i++) {
    await app.host.send("stream-text", { delta: "more streamed words arriving after the tool row. " });
    frame(i);
    await app.wait(20);
  }
  await app.host.send("stream-end");
  // The working indicator stayed inside the list on every frame of the turn.
  expect(strays).toEqual([]);
}, 180_000);

/** Sends a prompt after scrolling `by`, then checks the transcript ends at its very bottom: no room to scroll on. */
async function sendEndsAtBottom(by: number) {
  using app = await openTranscript();
  await app.waitFor(LIST, { timeout: 60_000 });
  await app.wait(1500);
  if (by) {
    await app.scroll(LIST, by);
    await app.wait(600);
  }
  await app.type("id:message-input", PROMPT);
  await app.waitUntil(() => app.enabled("id:message-input-send-button"));
  await app.press("id:message-input-send-button");
  await app.waitFor(`${LIST} >> text:${PROMPT}`, { timeout: 20_000 });
  await app.wait(4000);
  await settle(app);
  const gap = gapToBottom(app, FOOTER);
  expect(gap).not.toBeNull();
  expect(gap!).toBeGreaterThanOrEqual(0);
  // Scrolling on toward the end moves nothing.
  await app.scroll(LIST, 300).catch(() => undefined);
  await app.wait(800);
  await settle(app);
  // Within a point or two: native settles on sub-point positions.
  expect(Math.abs(gapToBottom(app, FOOTER)! - gap!)).toBeLessThanOrEqual(2);
}

test("a prompt sent from the end of a long transcript ends at its very bottom", () => sendEndsAtBottom(0), 180_000);
test("a prompt sent from the middle of a long transcript ends at its very bottom", () => sendEndsAtBottom(-3000), 180_000);
