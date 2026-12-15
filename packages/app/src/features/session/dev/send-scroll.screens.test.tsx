// Sending a prompt from a transcript scrolled up ends at the transcript's very bottom: the prompt's row, then the
// reply under it, with no room left to scroll down. The send scrolls to the end, animated; the prompt's row comes
// back from the host while that scroll is still moving (the fixture answers in 40 ms, the platforms animate for
// 250–300 ms), and a List drops an animated scroll's end target when its rows change (NSH core/list.rs `splice`),
// so the scroll used to land on the old end, short of the new rows. Saved to artifacts/mobile/<platform>/send-scroll-<width>-*.png.
//   scripts/device-test.sh android src/features/session/dev/send-scroll.screens.test.tsx   (at 411 and 384 dp)
//   nsh test --target web src/features/session/dev/send-scroll.screens.test.tsx            (the desktop layout)
// Headless runs apply a scroll at once, so the row never arrives mid-scroll there; they walk the same steps.
import { type App, expect, open, test } from "nsh/test";
import { TIMELINE_FIXTURE_IDS } from "../../timeline/dev/fixture";
import { ROUTE_KEY } from "./Entry";

const LIST = "id:agent-stream-list";
const FOOTER = "id:turn-footer";
const PROMPT = "Check the transcript ends at this prompt.";
const REPLY = "text:Done. I updated the retry loop and ran the suite:";

const ANCHOR = "text:Write the changelog entry.";

const last = (app: App, selector: string) => `${selector} >> nth=${app.count(selector) - 1}`;

async function start(): Promise<App> {
  const options = { storage: { [ROUTE_KEY]: TIMELINE_FIXTURE_IDS.media }, colorScheme: "dark" as const };
  let app = await open("./Entry.tsx", options);
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]), { timeout: 30_000 });
  // A phone fills its screen; the web page takes the Mac window's size, the desktop layout.
  if (app.storage()["harness.platform"] === "web") {
    app.dispose();
    app = await open("./Entry.tsx", { ...options, width: 1280, height: 900 });
  }
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 30_000 });
  await app.waitFor("id:message-input", { timeout: 20_000 });
  const drawer = "id:mobile-panel-agent-list";
  if (app.count(drawer) > 0 && (app.viewStyle(drawer)?.effectiveOpacity ?? 0) > 0.5) {
    await app.press("id:sidebar-close");
    await app.waitUntil(() => (app.viewStyle(drawer)?.effectiveOpacity ?? 0) === 0);
  }
  await settled(app, FOOTER);
  return app;
}

/** Waits until the last view `selector` names reads the same place on two looks 200 ms apart. */
async function settled(app: App, selector: string) {
  let before = "";
  for (let looks = 0; looks < 75; looks++) {
    const now = JSON.stringify(app.layout(last(app, selector)));
    if (now === before && now !== "null") return;
    before = now;
    await app.wait(200);
  }
  throw new Error(`${selector} kept moving: ${before}`);
}

async function shot(app: App, name: string) {
  const width = Math.round(app.layout(LIST)!.width);
  try {
    await app.screenshot(`artifacts/mobile/${app.storage()["harness.platform"] ?? "headless"}/send-scroll-${width}-${name}.png`);
  } catch (error) {
    // A headless run draws nothing.
    if (!/real platform|draws nothing|headless/i.test(String(error))) throw error;
  }
}

test("a prompt sent from a transcript scrolled up ends at its very bottom, under the reply", async () => {
  using app = await start();
  await app.scroll(LIST, -1500);
  await app.wait(500);
  await shot(app, "1-scrolled-up");
  const footers = app.count(FOOTER);
  await app.type("id:message-input", PROMPT);
  await app.waitUntil(() => app.enabled("id:message-input-send-button"));
  await app.press("id:message-input-send-button");
  await app.waitFor(`${LIST} >> text:${PROMPT}`, { timeout: 10_000 });
  await app.waitFor(REPLY, { timeout: 10_000 });
  await app.waitUntil(() => app.count(FOOTER) > footers, { timeout: 10_000 });
  await settled(app, FOOTER);
  await shot(app, "2-after-send");
  const list = app.layout(LIST)!;
  const footer = app.layout(last(app, FOOTER))!;
  // The reply's footer is the transcript's last row, inside the list.
  expect(footer.y + footer.height).toBeLessThanOrEqual(list.y + list.height);
  // The very bottom: scrolling on toward the end moves nothing.
  await app.scroll(LIST, 300).catch(() => undefined);
  await app.wait(600);
  await settled(app, FOOTER);
  expect(Math.round(app.layout(last(app, FOOTER))!.y)).toBe(Math.round(footer.y));
});
test("a scroll the reader makes after sending keeps its place as more rows arrive", async () => {
  using app = await start();
  await app.scroll(LIST, -1500);
  await app.type("id:message-input", PROMPT);
  await app.waitUntil(() => app.enabled("id:message-input-send-button"));
  await app.press("id:message-input-send-button");
  await app.waitFor(`${LIST} >> text:${PROMPT}`, { timeout: 10_000 });
  // The reader scrolls back up while the reply comes in, and stays there.
  await app.scroll(LIST, -500);
  await app.waitFor(REPLY, { timeout: 10_000 });
  await settled(app, ANCHOR);
  const before = app.layout(ANCHOR)!;
  const work = (op: string) => app.host.send("dev.session-work", { sessionID: TIMELINE_FIXTURE_IDS.media, op });
  await work("begin");
  await work("tool");
  await work("end");
  await app.wait(800);
  await settled(app, ANCHOR);
  await shot(app, "3-scrolled-after-send");
  expect(Math.round(app.layout(ANCHOR)!.y)).toBe(Math.round(before.y));
  expect(app.viewStyle("id:scroll-to-bottom-container")?.opacity).toBe(1);
});
