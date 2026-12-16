// P5 flicker sweep, the session screen: the sidebar's rows, the transcript while it streams, startup, and the model picker.
// Frame by frame on a manual clock (src/testing/frame-sweep.ts). A host event or an animation is a steady phase: nothing
// stable may change in it. A user gesture may change a view once but nothing may bounce back in it; the phase after it
// is steady, so a change that keeps happening after the gesture is still caught. Each scenario prints a SWEEP line.
//   nsh test src/features/session/dev/flicker-sweep.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { findFlickers, type Frame, recorder, type SweepProbe } from "../../../testing/frame-sweep";
import { warmUp } from "../../../testing/warm-up";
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
