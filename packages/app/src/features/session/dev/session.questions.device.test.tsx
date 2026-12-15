// Phone checks on the Android emulator (scripts/device-test.sh android): what the software keyboard does to the
// transcript when a question's own field types. A headless run has no keyboard and no native focus scroll, so the
// layout of the lifted transcript shows only here. Session questions headless: session.questions.test.tsx.
//   scripts/device-test.sh android src/features/session/dev/session.questions.device.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

const ROUTE_KEY = "@hoorse:dev/session-route";
const FIXTURE_KEY = "@hoorse:dev/session-fixture";
const CARD = "id:question-form-card";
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

test("android: typing an own answer keeps the field and the card's buttons above the composer, with no blank tail", async () => {
  using app = await open("./Entry.tsx", { storage: { [ROUTE_KEY]: fixtureIds.needsAnswer, [FIXTURE_KEY]: "{}" } });
  await app.waitFor("id:session-screen", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.waitFor(`${CARD} >> id:question-form-primary-action`, { timeout: 20_000 });
  await waitForSettledCard(app);
  // Nothing is docked above the composer: the buttons are in the card.
  expect(app.count("id:composer-dock >> id:question-form-primary-action")).toBe(0);
  // At rest the card ends this far above the composer lane: the blank tail the typed state may not exceed.
  const restGap = app.layout("id:session-composer-lane")!.y - bottom(app.layout(CARD)!);
  await app.type("id:question-form-input", "Memcached");
  await waitForSettledCard(app);
  await app.screenshot("artifacts/mobile/android/question-other-typed.png");
  const lane = app.layout("id:session-composer-lane")!;
  const card = app.layout(CARD)!;
  const input = app.layout("id:question-form-input")!;
  const option = app.layout(`${CARD} >> text:No cache`)!;
  const dismiss = app.layout(`${CARD} >> id:question-form-dismiss`)!;
  const primary = app.layout(`${CARD} >> id:question-form-primary-action`)!;
  // The field, the option and both buttons sit above the lane, which the keyboard's top meets.
  expect(bottom(input)).toBeLessThanOrEqual(lane.y);
  expect(bottom(option)).toBeLessThanOrEqual(lane.y);
  expect(bottom(dismiss)).toBeLessThanOrEqual(lane.y);
  expect(bottom(primary)).toBeLessThanOrEqual(lane.y);
  expect(option.y).toBeGreaterThanOrEqual(0);
  // The card still ends where it ends at rest, at the transcript's end: no more blank tail than at rest.
  expect(lane.y - bottom(card)).toBeLessThanOrEqual(restGap + 8);
});
test("android: a long question's own field types with the card taller than the room: the field and the buttons stay above the composer", async () => {
  using app = await open("./Entry.tsx", { storage: { [ROUTE_KEY]: fixtureIds.needsAnswer, [FIXTURE_KEY]: JSON.stringify({ longQuestion: true }) } });
  await app.waitFor("id:session-screen", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.waitFor(`${CARD} >> id:question-form-primary-action`, { timeout: 20_000 });
  await waitForSettledCard(app);
  await app.type("id:question-form-input", "Memcached");
  await waitForSettledCard(app);
  await app.screenshot("artifacts/mobile/android/question-other-long-typed.png");
  const lane = app.layout("id:session-composer-lane")!;
  const list = app.layout("id:agent-stream-list")!;
  const card = app.layout(CARD)!;
  const input = app.layout("id:question-form-input")!;
  const dismiss = app.layout(`${CARD} >> id:question-form-dismiss`)!;
  const primary = app.layout(`${CARD} >> id:question-form-primary-action`)!;
  // The card is taller than the room: its top, with the question's text, is scrolled off the top of the transcript.
  expect(card.y).toBeLessThan(list.y);
  // The field and both buttons are in the transcript and above the lane.
  expect(input.y).toBeGreaterThanOrEqual(list.y);
  expect(bottom(input)).toBeLessThanOrEqual(lane.y);
  expect(bottom(dismiss)).toBeLessThanOrEqual(lane.y);
  expect(bottom(primary)).toBeLessThanOrEqual(lane.y);
});
