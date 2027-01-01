// P5 flicker sweep, the session screen: disclosures hold their trigger header on open and close.
// Frame by frame on a manual clock (flicker-sweep-kit.ts, src/testing/frame-sweep.ts).
//   nsh test src/features/session/dev/flicker-sweep.disclosures.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { findFlickers, recorder, type SweepProbe } from "../../../testing/frame-sweep";
import { warmUp } from "../../../testing/warm-up";
import { TIMELINE_FIXTURE_IDS } from "../../timeline/dev/fixture";
import { ENTRY, MAC, FIXTURE_KEY, storage, openSwept } from "./flicker-sweep-kit";

await warmUp(ENTRY, MAC);

/** A mounted tool-call badge header whose label starts with `prefix` and sits fully inside the stream. */
function visibleHeader(app: App, prefix: string): string | undefined {
  const list = app.layout("id:agent-stream-list");
  if (!list) return undefined;
  const base = "id:tool-call-badge-header";
  for (let i = 0; i < app.count(base); i++) {
    const selector = base + " >> nth=" + i;
    const layout = app.layout(selector);
    if (!layout || layout.clipped || layout.hidden || layout.y <= list.y + 2 || layout.y + layout.height >= list.y + list.height - 2) continue;
    if ((app.accessibility(selector)?.name ?? "").startsWith(prefix)) return selector;
  }
  return undefined;
}

/** Whether `selector` is mounted and fully inside the stream's viewport. */
function insideList(app: App, selector: string): boolean {
  const list = app.layout("id:agent-stream-list");
  const layout = app.layout(selector);
  return Boolean(list && layout && !layout.clipped && !layout.hidden && layout.height > 0 && layout.y > list.y + 2 && layout.y + layout.height < list.y + list.height - 2);
}

/** Scrolls the stream until the header whose label starts with `prefix` is fully in view. */
async function scrollToHeader(app: App, prefix: string): Promise<string | undefined> {
  for (let i = 0; i < 80; i++) {
    const found = visibleHeader(app, prefix);
    if (found) return found;
    const list = app.layout("id:agent-stream-list")!;
    let direction = -600;
    for (let j = 0; j < app.count("id:tool-call-badge-header"); j++) {
      const selector = "id:tool-call-badge-header >> nth=" + j;
      const layout = app.layout(selector);
      if (layout && (app.accessibility(selector)?.name ?? "").startsWith(prefix)) {
        direction = layout.y < list.y ? -300 : 300;
        break;
      }
    }
    try {
      await app.scroll("id:agent-stream-list", direction);
    } catch {
      // At an end of the list: let a page arrive before trying again.
    }
    await app.clock!.runFor(16);
  }
  return undefined;
}

/** Scrolls the stream until `selector` is fully inside it. */
async function scrollTo(app: App, selector: string): Promise<boolean> {
  for (let i = 0; i < 80; i++) {
    if (insideList(app, selector)) return true;
    const list = app.layout("id:agent-stream-list")!;
    const layout = app.layout(selector);
    const direction = layout ? (layout.y < list.y ? -300 : 300) : -600;
    try {
      await app.scroll("id:agent-stream-list", direction);
    } catch {
      // At an end of the list: let a page arrive before trying again.
    }
    await app.clock!.runFor(16);
  }
  return false;
}

/**
 * Presses a disclosure trigger on a paused clock: marks the frame before the press, the commit frame the press
 * paints, then steps display frames. Its trigger must keep its screen y in every frame.
 */
type Failures = { scenario: string; flickers: unknown[] }[];

async function pressHeld(app: App, failures: Failures, scenario: string, selector: string, changedAfterPress: () => boolean) {
  const probe: SweepProbe = { anchors: { trigger: selector }, heldY: ["trigger"] };
  const rec = recorder(app, probe);
  app.clock!.pause();
  rec.mark();
  rec.phase(scenario, false);
  await app.press(selector);
  rec.mark();
  const changed = changedAfterPress();
  await rec.run(8);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  console.log("SWEEP " + JSON.stringify({ scenario, frames: rec.frames.length, flickers, triggerY: rec.frames.map((f) => f.layouts.trigger?.y ?? null) }));
  app.clock!.resume();
  expect(changed).toBe(true);
  if (flickers.length > 0) failures.push({ scenario, flickers });
}

test("disclosures: thought, tool, group, task and inner cards hold their trigger header on open and close", async () => {
  const app = await openSwept();
  const failures: Failures = [];
  const details = "id:tool-call-badge-details";
  const trigger = (prefix: string) => {
    const selector = visibleHeader(app, prefix);
    expect(selector).toBeTruthy();
    return selector!;
  };

  let count = app.count(details);
  await pressHeld(app, failures, "tool group open", trigger("Thought 1 time"), () => app.count(details) === count + 1);
  count = app.count(details);
  await pressHeld(app, failures, "tool group close", trigger("Thought 1 time"), () => app.count(details) === count - 1);

  count = app.count(details);
  await pressHeld(app, failures, "thought row open", trigger("Thinking"), () => app.count(details) === count + 1);
  count = app.count(details);
  await pressHeld(app, failures, "thought row close", trigger("Thinking"), () => app.count(details) === count - 1);

  count = app.count(details);
  await pressHeld(app, failures, "tool card open", trigger("Edit src/dispatch/backoff.ts"), () => app.count(details) === count + 1);
  count = app.count(details);
  await pressHeld(app, failures, "tool card close", trigger("Edit src/dispatch/backoff.ts"), () => app.count(details) === count - 1);

  // Open a group, then toggle a thought and a tool card inside its revealed calls.
  count = app.count(details);
  await pressHeld(app, failures, "tool group open for inner cards", trigger("Thought 1 time"), () => app.count(details) === count + 1);
  count = app.count(details);
  await pressHeld(app, failures, "thought row inside group open", trigger("Thinking"), () => app.count(details) === count + 1);
  count = app.count(details);
  await pressHeld(app, failures, "thought row inside group close", trigger("Thinking"), () => app.count(details) === count - 1);
  count = app.count(details);
  await pressHeld(app, failures, "tool card inside group open", trigger("Shell bun test"), () => app.count(details) === count + 1);
  count = app.count(details);
  await pressHeld(app, failures, "tool card inside group close", trigger("Shell bun test"), () => app.count(details) === count - 1);
  count = app.count(details);
  await pressHeld(app, failures, "tool group close after inner cards", trigger("Thought 1 time"), () => app.count(details) === count - 1);

  const task = await scrollToHeader(app, "Created 3 tasks");
  expect(task).toBeTruthy();
  count = app.count(details);
  await pressHeld(app, failures, "task card open", task!, () => app.count(details) === count + 1);
  const taskClose = visibleHeader(app, "Created 3 tasks");
  expect(taskClose).toBeTruthy();
  await pressHeld(app, failures, "task card close", taskClose!, () => app.count(details) === count);
  app.dispose();
  expect(failures).toEqual([]);
}, 240_000);

test("disclosures: Show more and a sub-agent notice hold their trigger on open and close", async () => {
  const app = await open(ENTRY, { ...MAC, clock: {}, storage: storage(TIMELINE_FIXTURE_IDS.media) });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.waitFor("text:Write the changelog entry.", { timeout: 20_000 });
  await app.wait(400);
  const failures: Failures = [];

  const toggle = "id:user-message-preview-toggle";
  expect(await scrollTo(app, toggle)).toBe(true);
  await pressHeld(app, failures, "Show more open", toggle, () => app.shows("text:Show less"));
  await pressHeld(app, failures, "Show more close", toggle, () => app.shows("text:Show more"));

  const notice = "id:agent-message-toggle";
  expect(await scrollTo(app, notice)).toBe(true);
  let bodies = app.count("id:agent-message-body");
  await pressHeld(app, failures, "sub-agent notice open", notice, () => app.count("id:agent-message-body") === bodies + 1);
  bodies = app.count("id:agent-message-body");
  await pressHeld(app, failures, "sub-agent notice close", notice, () => app.count("id:agent-message-body") === bodies - 1);
  app.dispose();
  expect(failures).toEqual([]);
}, 240_000);

test("disclosures: a call inside a virtualized group holds its header on open and close", async () => {
  const app = await open(ENTRY, {
    ...MAC,
    clock: {},
    storage: { ...storage(TIMELINE_FIXTURE_IDS.toolGroup), [FIXTURE_KEY]: JSON.stringify({ toolGroup: true }) },
  });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.waitFor("text:Run the 500 checks.", { timeout: 20_000 });
  await app.wait(400);
  const failures: Failures = [];

  const group = "id:tool-call-group >> id:tool-call-badge-header >> nth=0";
  // The collapsed page is shorter than the viewport, so opening the group rests at the bottom (the contract
  // lets the trigger move when no scroll room holds it); the calls inside it have room.
  await app.press(group);
  await app.waitFor("id:tool-call-group-details");
  await app.wait(400);
  const inner = "id:tool-call-group-details >> id:tool-call-badge-header";
  const view = app.layout("id:tool-call-group-details")!;
  let newest = "";
  for (let i = 0; i < app.count(inner); i++) {
    const selector = inner + " >> nth=" + i;
    const layout = app.layout(selector);
    if (layout && !layout.clipped && layout.y > view.y + view.height * 0.5 && layout.y + layout.height < view.y + view.height) newest = selector;
  }
  expect(newest).toBeTruthy();
  const details = "id:tool-call-badge-details";
  let count = app.count(details);
  await pressHeld(app, failures, "virtual group call open", newest, () => app.count(details) === count + 1);
  count = app.count(details);
  await pressHeld(app, failures, "virtual group call close", newest, () => app.count(details) === count - 1);
  app.dispose();
  expect(failures).toEqual([]);
}, 240_000);
