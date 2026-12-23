// A real finger drags the chat list into the software keyboard of an Android 11+ emulator (the timeline's "interactive"
// keyboardDismissMode, and the flick next to it), in a session and in a side chat's sheet, which is a window of its own.
// The finger is `adb shell input`, which a test cannot run, so scripts/android-keyboard-drag.sh runs this file and drives
// it: a test prints `FINGER <gesture> <y>...` (points from the window's top; for `tap-field`, thousandths of the screen's
// height) when it is ready for the next one and checks what the app made of it. The app's layout places the composer from the keyboard's height, so the composer says where
// the app thinks the keyboard is; the keyboard itself shows only in the script's screenshots.
//   scripts/android-keyboard-drag.sh
// Run without the script it waits for a finger that never comes, and fails.
import { type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { OLDER_PAGES_KEY, ROUTE_KEY } from "./Entry";

const SESSION = "./Entry.tsx";
/** Enough turns that every drag has history to scroll. */
const STORAGE = { [ROUTE_KEY]: fixtureIds.longTimeline, [OLDER_PAGES_KEY]: "40" };
const PATIENCE = { timeout: 10_000 };
/**
 * With the keyboard up the composer's layout is at least this far above rest. A sheet's moves little (39 pt): the
 * sheet grows as it stands on the keyboard, and a resting sheet's layout leaves out how far it sits down.
 */
const RAISED = 25;
/** The script's moves are done within this. */
const MOVED = 6000;

const finger = (gesture: string, ...y: number[]) => console.log(["FINGER", gesture, ...y.map(Math.round)].join(" "));

/** What did not hold. A test goes on after a miss: every gesture still gets its screenshots, before and after a change. */
const missed: string[] = [];
function check(what: string, actual: unknown, wanted: unknown) {
  const ok = actual === wanted;
  console.log(`CHECK ${ok ? "ok" : "MISS"} ${what}: ${String(actual)} (wanted ${String(wanted)})`);
  if (!ok) missed.push(what);
}
async function until(app: App, what: string, holds: () => boolean) {
  try {
    await app.waitUntil(holds, PATIENCE);
  } catch {
    check(what, false, true);
  }
}

/** One chat on screen: where its composer and list are, and what still reaches them. */
function chat(app: App, scope: string, fieldAt: number) {
  const input = `${scope}id:message-input`;
  const lane = `${scope}id:session-composer-lane`;
  const laneY = () => Math.round(app.layout(lane)!.y);
  let rest = laneY();
  return {
    get rest() {
      return rest;
    },
    laneY,
    /** Where the list's first mounted row is: it changes when the list scrolls. */
    reading: () => JSON.stringify(app.layout(`${scope}id:stream-row >> nth=0`)),
    /** The keyboard up under the focused composer, by a real tap on the field; where the composer is then. */
    async typing() {
      if (laneY() >= rest - RAISED) finger("tap-field", fieldAt);
      await until(app, "a tap on the field raises the keyboard", () => laneY() < rest - RAISED);
      await app.wait(1000);
      return laneY();
    },
    /** Takes as rest where Android's own Back leaves the composer: what every release is held to. */
    async settle() {
      const up = await this.typing();
      finger("back-key");
      await until(app, "keyboard gone on Back", () => laneY() > up + RAISED);
      await app.wait(1500);
      rest = laneY();
      console.log(`CHECK composer after Back rests at ${rest}`);
    },
    /** Android's Back, which hides a raised keyboard; with none up it would leave the screen. */
    async back(what: string) {
      const up = laneY() < rest - RAISED;
      check(`${what}: keyboard up before Back`, up, true);
      if (!up) return;
      finger("back-key");
      await until(app, `${what}: composer back at rest`, () => laneY() === rest);
    },
    atRest: (what: string) => until(app, `${what}: composer back at rest`, () => laneY() === rest),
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
  await app.wait(4000);
  return app;
}

/**
 * Into the keyboard and out the bottom, then in and back up, from `above` points over the composer, on the list.
 * `keepsFocus`: whether the field still has the focus once the drag sent the keyboard away.
 */
async function dragIntoKeyboard(app: App, on: ReturnType<typeof chat>, above: number, where: string, keepsFocus = false) {
  let up = await on.typing();
  finger("into", up - above);
  await app.wait(MOVED);
  // The keyboard is under the finger now: the composer has not moved.
  check(`${where} held low: composer y`, on.laneY(), up);
  finger("release-low");
  await on.atRest(`${where} released low`);
  await app.wait(1000);
  check(`${where} released low: composer y`, on.laneY(), on.rest);
  check(`${where} released low: field focused`, await on.focused(), keepsFocus);

  up = await on.typing();
  finger("into", up - above);
  await app.wait(MOVED);
  check(`${where} held low again: composer y`, on.laneY(), up);
  finger("back-up", up - above);
  await app.wait(MOVED);
  check(`${where} released high: composer y`, on.laneY(), up);
  check(`${where} released high: field focused`, await on.focused(), true);
  // NSH held the keyboard's height for the layout during the drag: it must let go, or the composer stays up.
  await on.back(`${where} Back after a drag`);
}

test("android: the keyboard follows a finger dragged into it and the composer stays until the release", async () => {
  missed.length = 0;
  using app = await launch();
  const on = chat(app, "", 885);
  console.log(`CHECK session composer rests at ${on.rest}`);
  await on.settle();

  // A drag that stays above the keyboard scrolls the chat and nothing else.
  const up = await on.typing();
  console.log(`CHECK session composer over the keyboard at ${up}`);
  const read = on.reading();
  finger("above", up - 200, up - 80);
  await until(app, "drag above: the list scrolls", () => on.reading() !== read);
  await app.wait(MOVED);
  check("drag above: composer y", on.laneY(), up);
  check("drag above: field focused", await on.focused(), true);
  await on.back("drag above");

  await dragIntoKeyboard(app, on, 80, "session");

  // The flick above the keyboard still closes it. The emulator's swipe reads 0.6 to 3.3 points a millisecond against the
  // 1.5 it takes, with and without the drag into the keyboard, so it gets a few goes.
  for (let go = 0; go < 4; go++) {
    const flicked = await on.typing();
    finger("flick-above", flicked - 220, flicked - 40);
    await app.wait(3500);
    if (on.laneY() === on.rest) break;
  }
  await on.atRest("flick above");
  await app.wait(1000);
  check("flick above: field focused", await on.focused(), false);

  // A flick into the keyboard closes it once: see the recording for a keyboard that jumps back up.
  const thrown = await on.typing();
  finger("flick-into", thrown - 200);
  await on.atRest("flick into");
  await app.wait(1500);
  check("flick into: composer y", on.laneY(), on.rest);
  check("flick into: field focused", await on.focused(), false);
  expect(missed).toEqual([]);
}, 600_000);

test("android: a side chat's sheet does the same in its own window", async () => {
  missed.length = 0;
  using app = await launch();
  await app.waitFor("id:side-chat-availability");
  await app.waitUntil(() => app.enabled("id:side-chat-availability"));
  await app.press("id:side-chat-availability");
  await app.waitFor("id:side-chat-session >> id:message-input", PATIENCE);
  await app.wait(5000);
  const on = chat(app, "id:side-chat-session >> ", 874);
  console.log(`CHECK sheet composer rests at ${on.rest}, list ${JSON.stringify(app.layout("id:side-chat-session >> id:agent-stream-list"))}`);
  await on.settle();
  // NSH 0.11.0 takes the field's focus by focusing its host view, which is in the activity's window: a field in a
  // dialog window, as the sheet is, keeps it, as after Back. That check fails when NSH changes it.
  // A new side chat is empty and its list short.
  await dragIntoKeyboard(app, on, 40, "sheet", true);
  const thrown = await on.typing();
  finger("flick-into", thrown - 40);
  // The drag takes the keyboard (the field keeps the focus) or the flick rule does (it blurs): the emulator's swipe
  // decides which, so only the close is checked.
  await on.atRest("sheet flick into");
  expect(missed).toEqual([]);
}, 600_000);
