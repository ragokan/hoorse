// Phone check on the Android emulator (scripts/device-test.sh android) for the b11 regression in
// qa-b11/phone.md item 1: after leaving the fullscreen composer with the keyboard up and a docked
// permission card ending the transcript, the card must stay fully above the composer lane (its
// Deny/Accept actions visible and pressable), not sink behind the lane.
//   scripts/device-test.sh android src/features/session/dev/session.fullscreen-card.device.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { FIXTURE_KEY, ROUTE_KEY } from "./Entry";

const CARD = "id:permission-request-card";
const ACTIONS = "id:permission-request-actions";
const LANE = "id:session-composer-lane";
const LIST = "id:agent-stream-list";
const bottom = (box: { y: number; height: number }) => box.y + box.height;

/** Waits until the card's layout reads the same on two checks in a row, so the list has stopped moving. */
async function waitForSettledCard(app: App) {
  let last = "";
  await app.waitUntil(() => {
    const now = JSON.stringify(app.layout(CARD));
    const settled = now === last;
    last = now;
    return settled;
  });
}

const dump = (app: App, tag: string) =>
  console.log(tag, "list", JSON.stringify(app.layout(LIST)), "card", JSON.stringify(app.layout(CARD)), "actions", JSON.stringify(app.layout(ACTIONS)), "lane", JSON.stringify(app.layout(LANE)));

test("android: a docked permission card stays above the composer after leaving fullscreen with the keyboard up", async () => {
  using app = await open("./Entry.tsx", {
    platform: "android",
    storage: { [ROUTE_KEY]: fixtureIds.longTimeline, [FIXTURE_KEY]: JSON.stringify({ longEdit: true }) },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 30_000 });
  await app.waitFor(CARD, { timeout: 20_000 });
  await waitForSettledCard(app);
  const drawer = "id:mobile-panel-agent-list";
  if (app.count(drawer) > 0 && (app.viewStyle(drawer)?.effectiveOpacity ?? 0) > 0.5) {
    await app.press("id:sidebar-close").catch(() => undefined);
    await app.wait(800);
    await waitForSettledCard(app);
  }
  dump(app, "start");
  await app.type("id:message-input", "a draft that raises the keyboard\nsecond line\nthird line\nfourth line\nfifth line");
  await app.wait(1000);
  await waitForSettledCard(app);
  dump(app, "five-lines");
  await app.press("id:composer-fullscreen-enter");
  await app.wait(1000);
  await waitForSettledCard(app);
  dump(app, "fullscreen");
  await app.press("id:composer-fullscreen-exit");
  for (let i = 0; i < 15; i++) {
    await app.wait(100);
    dump(app, "exit+" + (i + 1) * 100 + "ms");
  }
  await app.screenshot("artifacts/mobile/android/fullscreen-card-after-exit.png");
  await waitForSettledCard(app);
  dump(app, "settled");
  const lane = app.layout(LANE)!;
  const card = app.layout(CARD)!;
  const actions = app.layout(ACTIONS)!;
  expect(bottom(actions)).toBeLessThanOrEqual(lane.y + 1);
  expect(bottom(card)).toBeLessThanOrEqual(lane.y + 1);
}, 300_000);
test("android 384: the scroll-to-bottom disc clears a visible docked card, then rests by the composer once it scrolls away", async () => {
  using app = await open("./Entry.tsx", {
    platform: "android",
    storage: { [ROUTE_KEY]: fixtureIds.longTimeline, [FIXTURE_KEY]: JSON.stringify({ longEdit: true }) },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 30_000 });
  await app.waitFor(CARD, { timeout: 20_000 });
  await waitForSettledCard(app);
  const drawer = "id:mobile-panel-agent-list";
  if (app.count(drawer) > 0 && (app.viewStyle(drawer)?.effectiveOpacity ?? 0) > 0.5) {
    await app.press("id:sidebar-close").catch(() => undefined);
    await app.wait(800);
    await waitForSettledCard(app);
  }
  const DISC = "id:scroll-to-bottom-button";
  const cardBox = () => app.layout(CARD)!;
  const discBox = () => app.layout(DISC)!;
  // Scrolled up a little: the card is still on screen and the disc clears its current top.
  await app.scroll("id:agent-stream-list", -200);
  await app.wait(700);
  await app.waitFor(DISC, { timeout: 10_000 });
  expect(bottom(discBox())).toBeLessThanOrEqual(cardBox().y + 1);
  // Far up: the card is off screen below; the disc rests by the composer lane, not mid-list.
  await app.scroll("id:agent-stream-list", -4000);
  await app.wait(700);
  const lane = app.layout(LANE)!;
  expect(cardBox().y).toBeGreaterThan(lane.y);
  expect(lane.y - bottom(discBox())).toBeLessThanOrEqual(80);
}, 300_000);
