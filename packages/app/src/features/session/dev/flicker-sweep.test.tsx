// P5 flicker sweep, the session screen: the sidebar's rows, the transcript while it streams, startup, and the model picker.
// Frame by frame on a manual clock (src/testing/frame-sweep.ts). A host event or an animation is a steady phase: nothing
// stable may change in it. A user gesture may change a view once but nothing may bounce back in it; the phase after it
// is steady, so a change that keeps happening after the gesture is still caught. Each scenario prints a SWEEP line.
//   nsh test src/features/session/dev/flicker-sweep.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { findFlickers, type Frame, recorder, type SweepProbe } from "../../../testing/frame-sweep";
import { warmUp } from "../../../testing/warm-up";
import { TIMELINE_FIXTURE_IDS } from "../../timeline/dev/fixture";
import { OLDER_PAGES_KEY } from "./Entry";
import { olderPageMarker } from "./older-page-fixture";

const ENTRY = "./Entry.tsx";
const MAC = { platform: "macos" as const, width: 1280, height: 900 };
const ROUTE_KEY = "@hoorse:dev/session-route";
const FIXTURE_KEY = "@hoorse:dev/session-fixture";
const SIDEBAR_KEY = "@hoorse:dev/session-sidebar";
const STREAMED_KEY = "@hoorse:dev/session-streamed";
const LAST_MESSAGE = "Finish the loop conversion and run the whole suite.";
const SIDEBAR_ROWS = [fixtureIds.idle, fixtureIds.needsPermission, fixtureIds.working];
const BIG_KEY = "@hoorse:dev/session-big";
const OLDER_TURNS = 80;
const PICKER_RAIL = ["openai", "anthropic", "opendesign"].map((p) => "id:model-picker-rail-provider-" + p);
const REPLY = Array.from({ length: 40 }, (_, i) => "Paragraph " + (i + 1) + ": the dispatcher now applies full jitter to each retry, so deliveries that failed together no longer wake at the same instant.\n\n").join("") + "```ts\nexport function backoff(attempt: number): number {\n  return attempt;\n}\n```\n";

await warmUp(ENTRY, MAC);

function storage(route: string): Record<string, string> {
  return { [ROUTE_KEY]: route, [FIXTURE_KEY]: "{}", [SIDEBAR_KEY]: "1" };
}

async function openSwept(route = fixtureIds.longTimeline): Promise<App> {
  const app = await open(ENTRY, { ...MAC, clock: {}, storage: storage(route) });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.waitFor("id:sidebar-session-row-" + fixtureIds.idle, { timeout: 20_000 });
  await app.wait(400);
  return app;
}

/** The sidebar rows, the idle row, two stable views of the session screen, and the last message. */
function probeOf(app: App): SweepProbe {
  return {
    counts: { sidebarRows: () => SIDEBAR_ROWS.filter((id) => app.count("id:sidebar-session-row-" + id) > 0).length },
    anchors: {
      sidebarHeader: "id:sidebar-sessions-header",
      idleRow: "id:sidebar-session-row-" + fixtureIds.idle,
      header: "id:session-header",
      composer: "id:session-composer",
    },
    texts: [LAST_MESSAGE],
  };
}

/** One line per scenario: the verdict, and the idle row's y on every frame (the trail of a move). */
function report(scenario: string, frames: Frame[], flickers: unknown[]) {
  const trail = frames.map((f) => f.layouts.idleRow?.y ?? null);
  console.log("SWEEP " + JSON.stringify({ scenario, frames: frames.length, flickers, idleRowY: trail }));
}

// Was red (the idle row overshot at the idle event, 704 -> 1024 -> 508, and moved in two steps at the busy event): the
// execution event flipped the busy flag, and the row's time and outcome landed a frame later with the re-read.
test("sidebar: a session turns busy and idle; the session screen holds, its row moves into its group and then settles", async () => {
  const app = await openSwept();
  const probe = probeOf(app);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("turns busy", false);
  await app.host.send("dev.session-work", { sessionID: fixtureIds.idle, op: "begin" });
  await rec.run(30);
  rec.phase("busy settled", true);
  await rec.run(20);
  rec.phase("turns idle", false);
  await app.host.send("dev.session-work", { sessionID: fixtureIds.idle, op: "end" });
  await rec.run(30);
  rec.phase("idle settled", true);
  await rec.run(20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("sidebar busy and idle", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

test("sidebar: a session is archived; the rows above and the session screen hold, and nothing moves after", async () => {
  const app = await openSwept();
  const probe = probeOf(app);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("archived", false);
  await app.host.send("dev.session-emit", { type: "session.archived", data: { sessionID: fixtureIds.idle } });
  await rec.run(30);
  rec.phase("archived settled", true);
  await rec.run(20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("sidebar archive", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

test("sidebar: a rename changes one title in place; the other rows and the session screen hold", async () => {
  const app = await openSwept();
  const probe = probeOf(app);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("renamed", true);
  await app.host.send("dev.session-emit", { type: "session.renamed", data: { sessionID: fixtureIds.idle, title: "Explain the event bus, again" } });
  await rec.run(30);
  const flickers = findFlickers(rec.frames, { ...probe, texts: [] }, rec.phases);
  report("sidebar rename", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

test("startup: the long chat with the sidebar opens without a blank, a gap or a jump", async () => {
  const app = await open(ENTRY, { ...MAC, clock: {}, storage: storage(fixtureIds.longTimeline) });
  const probe = probeOf(app);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("startup", false);
  await rec.run(90);
  rec.phase("started settled", true);
  await rec.run(20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("startup long chat", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

test("startup: a session that needs permission shows its card without moving the composer or the header", async () => {
  const app = await open(ENTRY, { ...MAC, clock: {}, storage: storage(fixtureIds.needsPermission) });
  const probe: SweepProbe = { ...probeOf(app), anchors: { header: "id:session-header", composer: "id:session-composer", card: "id:permission-request-card" } };
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("startup", false);
  await rec.run(90);
  rec.phase("started settled", true);
  await rec.run(20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("startup permission card", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

test("transcript: a reply streams reasoning, a tool group and text; the composer, header and the last message hold", async () => {
  const app = await openSwept();
  const probe = probeOf(app);
  const rec = recorder(app, probe);
  const sid = fixtureIds.longTimeline;
  const event = async (name: string, payload: Record<string, unknown>, frames: number) => {
    rec.phase(name, true);
    await app.host.send("dev.session-work", { sessionID: sid, ...payload });
    await rec.run(frames);
  };
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  await event("begin", { op: "begin" }, 5);
  await event("reasoning", { op: "think", text: "Check the loop bounds before I touch the code.", stream: true }, 40);
  await event("tool group", { op: "tools", texts: ["ls src", "cat README.md"] }, 20);
  await event("tool running", { op: "toolrun", text: "npm test" }, 20);
  await event("tool done", { op: "toolok" }, 20);
  await event("end", { op: "end" }, 20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("transcript reasoning, tools, end", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 240_000);

test("transcript: a long reply past the render cap streams in; the composer, header and the last message hold", async () => {
  const app = await openSwept();
  const probe = probeOf(app);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("stream", true);
  await app.host.send("dev.session-stream", { sessionID: fixtureIds.longTimeline, turns: 1, reply: REPLY });
  // Frame by frame until the stream ends (a waitUntil would move the clock without recording the frames).
  for (let i = 0; i < 4000 && app.storage()[STREAMED_KEY] === undefined; i++) await rec.step();
  await rec.run(20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("transcript long reply", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 240_000);

test("composer: the model picker opens, its search is typed and cleared; the rail never blanks and the composer holds", async () => {
  const app = await openSwept();
  const probe: SweepProbe = {
    counts: { railProviders: () => PICKER_RAIL.filter((id) => app.count(id) > 0).length },
    anchors: { composer: "id:session-composer", header: "id:session-header", picker: "id:model-picker" },
  };
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("open picker", false);
  await app.press("id:combined-model-selector");
  await rec.run(30);
  rec.phase("picker settled", true);
  await rec.run(10);
  rec.phase("type claude", false);
  await app.type("id:model-search-input", "claude");
  await rec.run(30);
  rec.phase("clear search", false);
  await app.clear("id:model-search-input");
  await rec.run(30);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("composer model picker", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 240_000);

test("side panel: opened and closed; the transcript's last message and the composer hold", async () => {
  const app = await openSwept();
  const probe: SweepProbe = {
    anchors: { header: "id:session-header", composer: "id:session-composer", transcript: "id:agent-stream-list" },
    texts: [LAST_MESSAGE],
  };
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("open side panel", false);
  await app.press("id:side-panel-toggle");
  await rec.run(40);
  rec.phase("panel settled", true);
  await rec.run(20);
  rec.phase("close side panel", false);
  await app.press("id:side-panel-toggle");
  await rec.run(40);
  rec.phase("closed settled", true);
  await rec.run(20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("side panel open and close", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

// The chat is the unique-marker one (older-page-fixture.ts): the inflated one (BIG_KEY) repeats the base messages' text in
// every clone, so a clone entering the overscan as the real tail leaves it showed the tail's text coming back (a text-gap
// that no row went blank for). Here a text is on one row only, so a text that returns is a row that blanked and came back.
test("transcript: scrolling up to an older page loads it; what is on screen does not blank, bounce or move the composer", async () => {
  const app = await open(ENTRY, { ...MAC, clock: {}, storage: { ...storage(fixtureIds.longTimeline), [OLDER_PAGES_KEY]: String(OLDER_TURNS) } });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.waitFor("id:agent-stream-list", { timeout: 20_000 });
  await app.wait(400);
  const probe: SweepProbe = {
    anchors: { header: "id:session-header", composer: "id:session-composer" },
    texts: [olderPageMarker(OLDER_TURNS - 1, "U") + " Check the retry paths."],
  };
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("scroll up to the older page", false);
  for (let i = 0; i < 30; i++) {
    try {
      await app.scroll("id:agent-stream-list", -700);
    } catch {
      // at the top of what is loaded: the next older page is on its way
    }
    await rec.run(3);
  }
  rec.phase("older page settled", true);
  await rec.run(30);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("transcript older page on scroll", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 240_000);

test("composer: the slash completions typed, refined and cleared; the option rows do not blank while the list narrows", async () => {
  const app = await openSwept();
  const options = ["review", "frontend-design", "init", "btw"].map((o) => "id:composer-autocomplete-option-" + o);
  const probe: SweepProbe = {
    counts: { options: () => options.filter((id) => app.count(id) > 0).length },
    anchors: { composer: "id:session-composer", list: "id:composer-autocomplete-list" },
  };
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("type /", false);
  await app.type("id:message-input", "/");
  await rec.run(60);
  rec.phase("refine /re", false);
  await app.type("id:message-input", "re");
  await rec.run(60);
  rec.phase("clear", false);
  await app.clear("id:message-input");
  await rec.run(60);
  rec.phase("settled", true);
  await rec.run(10);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  console.log("SWEEP " + JSON.stringify({ scenario: "composer slash completions", frames: rec.frames.length, flickers, optionsPerFrame: rec.frames.map((f) => f.counts.options).join("") }));
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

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
