// A real finger drags the chat list into the software keyboard of an Android 11+ emulator (the timeline's "interactive"
// keyboardDismissMode, and the flick next to it), in a session and in a side chat's sheet, which is a window of its own.
// The finger is `adb shell input`, which a test cannot run, so scripts/android-keyboard-drag.sh runs this file and drives
// it: a test prints `FINGER <gesture> <y>...` (points from the window's top) when it is ready for the next one and checks
// what the app made of it. The app's layout places the composer from the keyboard's height, so the composer says where
// the app thinks the keyboard is; the keyboard itself shows only in the script's screenshots.
//   scripts/android-keyboard-drag.sh
// Run without the script it waits for a finger that never comes, and fails.
import { type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { OLDER_PAGES_KEY, ROUTE_KEY } from "./Entry";

const SESSION = "./Entry.tsx";
/** A long chat with nothing pending: the long fixture's own permission card sits where the drags start. */
const STORAGE = { [ROUTE_KEY]: fixtureIds.longTimeline, [OLDER_PAGES_KEY]: "40" };
const PATIENCE = { timeout: 60_000 };
/** The script's moves are done within this. */
const MOVED = 6000;

const finger = (gesture: string, ...y: number[]) => console.log(["FINGER", gesture, ...y.map(Math.round)].join(" "));

/** One chat on screen: where its composer and list are, and what still reaches them. */
function chat(app: App, scope: string) {
  const input = `${scope}id:message-input`;
  const lane = `${scope}id:session-composer-lane`;
  const laneY = () => Math.round(app.layout(lane)!.y);
  const rest = laneY();
  return {
    rest,
    laneY,
    /** Where the list's first mounted row is: it changes when the list scrolls. */
    reading: () => JSON.stringify(app.layout(`${scope}id:stream-row`)),
    /** The keyboard up under the focused composer; where the composer is then. */
    async typing() {
      // Focuses the field, so the software keyboard comes up.
      await app.type(input, "a");
      await app.waitUntil(() => laneY() < rest - 100, PATIENCE);
      await app.wait(1000);
      return laneY();
    },
    atRest: () => app.waitUntil(() => laneY() === rest, PATIENCE),
    /** Whether a key still reaches the composer. */
    async focused() {
      const before = app.value(input);
      await app.keyboard.press("shift+t");
      return app.value(input) !== before;
    },
  };
}

async function launch(): Promise<App> {
  const app = await open(SESSION, { storage: STORAGE, colorScheme: "dark" });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 30_000 });
  await app.waitFor("id:session-screen");
  await app.waitFor("id:message-input");
  await app.wait(1500);
  return app;
}

/** Into the keyboard and out the bottom, then in and back up, from `above` points over the composer, on the list. */
async function dragIntoKeyboard(app: App, on: ReturnType<typeof chat>, above: number) {
  let up = await on.typing();
  finger("into", up - above);
  await app.wait(MOVED);
  // The keyboard is under the finger now: the composer has not moved.
  expect(on.laneY()).toBe(up);
  finger("release-low");
  await on.atRest();
  await app.wait(1000);
  expect(on.laneY()).toBe(on.rest);
  expect(await on.focused()).toBe(false);

  up = await on.typing();
  finger("into", up - above);
  await app.wait(MOVED);
  expect(on.laneY()).toBe(up);
  finger("back-up", up - above);
  await app.wait(MOVED);
  expect(on.laneY()).toBe(up);
  expect(await on.focused()).toBe(true);
  // NSH held the keyboard's height for the layout during the drag: it must let go, or the composer stays up.
  finger("back-key");
  await on.atRest();
}

test("android: the keyboard follows a finger dragged into it and the composer stays until the release", async () => {
  using app = await launch();
  const on = chat(app, "");

  // A drag that stays above the keyboard scrolls the chat and nothing else.
  const up = await on.typing();
  const read = on.reading();
  finger("above", up - 200, up - 80);
  await app.waitUntil(() => on.reading() !== read, PATIENCE);
  await app.wait(MOVED);
  expect(on.laneY()).toBe(up);
  expect(await on.focused()).toBe(true);
  finger("back-key");
  await on.atRest();

  await dragIntoKeyboard(app, on, 80);

  // The flick above the keyboard still closes it.
  const flicked = await on.typing();
  finger("flick-above", flicked - 220, flicked - 40);
  await on.atRest();
  await app.wait(1000);
  expect(await on.focused()).toBe(false);

  // A flick into the keyboard closes it once: see the recording for a keyboard that jumps back up.
  const thrown = await on.typing();
  finger("flick-into", thrown - 200);
  await on.atRest();
  await app.wait(1500);
  expect(on.laneY()).toBe(on.rest);
  expect(await on.focused()).toBe(false);
}, 600_000);

test("android: a side chat's sheet does the same in its own window", async () => {
  using app = await launch();
  await app.waitFor("id:side-chat-availability");
  await app.waitUntil(() => app.enabled("id:side-chat-availability"));
  await app.press("id:side-chat-availability");
  await app.waitFor("id:side-chat-session >> id:message-input", PATIENCE);
  await app.wait(1500);
  // A new side chat is empty and its list short.
  await dragIntoKeyboard(app, chat(app, "id:side-chat-session >> "), 40);
}, 600_000);
