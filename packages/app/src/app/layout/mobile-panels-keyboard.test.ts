// Settling the compact panels off the agent dismisses the keyboard: the composer keeps its focus
// when Android Back hides the keyboard, so settling on the session list (the drawer) over the
// session must unfocus it, or Android re-shows the IME over the drawer when the window regains
// focus. nsh/test has no focus/keyboard readout, so the test counts Keyboard.dismiss() calls
// through open's modules stand-in (the runtime's KeyboardModule.dismiss unfocuses the focused
// input).
//   nsh test -j 1 src/app/layout/mobile-panels-keyboard.test.ts
import { expect, open, test } from "nsh/test";
import { fixtureIds } from "../../core/fixtures";

const ENTRY = "../../features/session/dev/Entry.tsx";
const ROUTE_KEY = "@hoorse:dev/session-route";
const DRAWER_PROBE_KEY = "@hoorse:dev/session-drawer-probe";
const ANDROID = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const MACOS_COMPACT = { platform: "macos" as const, width: 500, height: 800 };
const INPUT = "id:message-input";

/** A session with the composer focused (typed in) and a counter on Keyboard.dismiss(). */
async function launchFocusedComposer(windowSize: typeof ANDROID | typeof MACOS_COMPACT, clock = false) {
  let dismissals = 0;
  const app = await open(ENTRY, {
    ...windowSize,
    ...(clock ? { clock: {} } : {}),
    storage: { [ROUTE_KEY]: fixtureIds.idle, [DRAWER_PROBE_KEY]: "1" },
    modules: { nsh: { "Keyboard.dismiss": () => { dismissals += 1; } } },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  await app.waitFor(INPUT, { timeout: 10_000 });
  // Typing focuses the composer, as tapping it does on the phone.
  await app.type(INPUT, "draft");
  expect(app.value(INPUT)).toBe("draft");
  const drawer = () => (app.texts().find((text) => text.startsWith("drawer:")) ?? "").slice("drawer:".length);
  expect(drawer()).toBe("agent");
  return { app, drawer, before: dismissals, dismissals: () => dismissals };
}

test("settling back on the agent dismisses nothing", async () => {
  const { app, drawer, before, dismissals } = await launchFocusedComposer(ANDROID);
  await app.drag("id:mobile-panel-agent", { x: 260, y: 0 });
  await app.waitUntil(() => drawer() === "agent-list");
  await app.wait(400);
  expect(dismissals() - before).toBe(1);
  // A swipe left on the drawer settles back on the agent: no further dismissal.
  await app.drag("id:mobile-panel-agent-list", { x: -260, y: 0 });
  await app.waitUntil(() => drawer() === "agent");
  await app.wait(400);
  expect(dismissals() - before).toBe(1);
  app.dispose();
});

test("on the Mac in a compact window the drawer still settles on the list, and dismisses nothing", async () => {
  const { app, drawer, before, dismissals } = await launchFocusedComposer(MACOS_COMPACT);
  // Below 600 pt the Mac window takes the compact layout too, so its drawer settles on
  // "agent-list" here; the dismissal is native-only, so a desktop rest dismisses nothing.
  await app.drag("id:mobile-panel-agent", { x: 260, y: 0 });
  await app.waitUntil(() => drawer() === "agent-list");
  await app.wait(400);
  expect(dismissals() - before).toBe(0);
  app.dispose();
});

test("a drawer dragged partway back and released rests on the list again, with no second dismissal", async () => {
  const { app, drawer, before, dismissals } = await launchFocusedComposer(ANDROID);
  await app.drag("id:mobile-panel-agent", { x: 260, y: 0 });
  await app.waitUntil(() => drawer() === "agent-list");
  await app.wait(400);
  expect(dismissals() - before).toBe(1);
  // Held partway back (60 pt, short of the third-of-the-width threshold), then lifted at rest:
  // the drag springs back and rests on the list again, which republishes without a settle change.
  await app.dragAndHold("id:mobile-panel-agent-list", { x: -60, y: 0 });
  expect(drawer()).toBe("agent-list");
  expect(dismissals() - before).toBe(1);
  await app.drop();
  await app.wait(400);
  expect(drawer()).toBe("agent-list");
  expect(dismissals() - before).toBe(1);
  app.dispose();
});

test("the keyboard is dismissed at rest, not at the start of the motion", async () => {
  const { app, drawer, before, dismissals } = await launchFocusedComposer(ANDROID, true);
  // A paused clock holds the drawer's 220 ms settle where it stands until the test moves it,
  // so the motion's start and its rest are told apart here.
  app.clock!.pause();
  await app.dragAndHold("id:mobile-panel-agent", { x: 260, y: 0 });
  // Mid-drag: the drawer is moving, the settled panel is still the agent, nothing dismissed.
  expect(drawer()).toBe("agent");
  expect(dismissals() - before).toBe(0);
  // Released past the threshold: the settle motion runs, but the clock is still paused.
  await app.drop();
  expect(drawer()).toBe("agent");
  expect(dismissals() - before).toBe(0);
  // 100 ms into the 220 ms motion: still moving, still nothing.
  await app.clock!.runFor(100);
  expect(drawer()).toBe("agent");
  expect(dismissals() - before).toBe(0);
  // Past the motion: at rest on the list, exactly one dismissal.
  await app.clock!.runFor(200);
  app.clock!.resume();
  await app.waitUntil(() => drawer() === "agent-list");
  expect(dismissals() - before).toBe(1);
  app.dispose();
});
