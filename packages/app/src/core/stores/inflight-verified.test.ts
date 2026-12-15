// The verified-length shortcut for a whole in-flight part: a routed delta leaves the part showing
// all of the held text, so the next delta of an unbroken stream compares lengths only instead of
// re-scanning the whole part. Whatever else writes the part - a page read, a page's application,
// a revert, a resume's re-read, the older-page prepend - resets that, and the next delta compares
// in full once. The diverged case: a part that does not start with the held text takes each delta
// as it came (timeline-page-deltas.test.ts pins that); each scenario below keeps the
// delta-as-came form.
import { readyFixtureCore, until } from "../fixtures/test-helpers";
import { expect, test } from "nsh/test";
import { fixtureIds, fixtureTransport, type FakeTransport } from "../fixtures";
import type { AssistantContent, AssistantMessage, MessageInfo } from "../types";
import type { SessionTimeline } from "./session-timeline";
import { inflightScan } from "./inflight-text";

async function ready() {
  const { core, host } = await readyFixtureCore({ offlineHost: false });
  return { core, host, fake: fixtureTransport(core) };
}

const ASSISTANT = "msg_zz_streaming";
const at = { sessionID: fixtureIds.idle, assistantMessageID: ASSISTANT };
const isPage = (path: string) => /\/session\/[^/]+\/message$/.test(path);

function step(fake: FakeTransport) {
  fake.emit("session.step.started", { ...at, agent: "build", model: { providerID: "anthropic", id: "claude" }, started: Date.now() });
}

function assistantMsg(timeline: SessionTimeline): AssistantMessage | undefined {
  return timeline.messages().find((item) => item.id === ASSISTANT) as AssistantMessage | undefined;
}
const shownKind = (timeline: SessionTimeline, kind: "text" | "reasoning") =>
  assistantMsg(timeline)?.content.filter((part) => part.type === kind).map((part) => (part.type === "text" || part.type === "reasoning" ? part.text : ""));

/** Answers page reads with the assistant message as `edit` makes it. Returns the removal. */
function pageShows(fake: FakeTransport, edit: (message: AssistantMessage) => AssistantMessage) {
  return fake.addRoute(async (call, next) => {
    if (call.method !== "GET" || !isPage(call.path)) return undefined;
    const answer = await next();
    const body = answer.body as { encoding: "json"; data: { data: MessageInfo[] } };
    const data = body.data.data.map((item) => (item.id === ASSISTANT ? edit(item as AssistantMessage) : item));
    return { ...answer, body: { ...body, data: { ...body.data, data } } };
  });
}

/**
 * Streams `kind` from its start for `chunks` deltas of `chunk` after `opening`, like Default's
 * `grown`. `persist` is what the daemon's page then reads for the part.
 */
async function grown(kind: "text" | "reasoning", chunks: number, chunk = "w1234 ") {
  const { core, host, fake } = await ready();
  const timeline = host.openSession(fixtureIds.idle);
  await until(() => timeline.state() === "ready", "the timeline");
  let text = "Slow stream 1: ";
  step(fake);
  fake.emit(`session.${kind}.started`, { ...at, ordinal: 0 });
  const delta = (value: string) => fake.emit(`session.${kind}.delta`, { ...at, ordinal: 0, delta: value });
  // The first delta carries the opening, as a stream that ran before this read began would.
  for (let index = 0; index < chunks; index++) {
    const piece = index === 0 ? text + chunk : chunk;
    text += chunk;
    delta(piece);
  }
  expect(shownKind(timeline, kind)).toEqual([text]);
  const persist = (value: string) => {
    const message = fake.timelines.get(fixtureIds.idle)!.messages.find((item) => item.id === ASSISTANT) as AssistantMessage | undefined;
    if (message) message.content = [{ type: kind, text: value } as AssistantContent];
  };
  return { core, host, fake, timeline, delta, text, persist };
}

// Compared characters are read from the inflight-text hook (QuickJS string methods are
// read-only, so startsWith cannot be spied on): each whole-part `lacking` comparison adds the
// shown length it compared.
const scans = () => inflightScan.compared;
/** After a reset, the next delta compares the whole part once; the one after it only lengths. */
function expectComparedOnce(timeline: SessionTimeline, delta: (value: string) => void, base: string) {
  const before = scans();
  delta("one ");
  expect(shownKind(timeline, "text")).toEqual([base + "one "]);
  expect(scans() - before).toBeGreaterThan(0);
  const mid = scans();
  delta("two");
  expect(shownKind(timeline, "text")).toEqual([base + "one two"]);
  expect(scans() - mid).toBe(0);
}

for (const kind of ["text", "reasoning"] as const) {
  test(`does not scan the shown ${kind} of a grown part on each delta`, async () => {
    const { core, timeline, delta, text, persist } = await grown(kind, 500, "word ".repeat(10));
    const before = scans();
    try {
      expect(text.length).toBeGreaterThan(20_000);
      let expected = text;
      for (let index = 0; index < 100; index++) {
        delta("word ");
        expected += "word ";
      }
      expect(shownKind(timeline, kind)).toEqual([expected]);
      expect(scans() - before).toBeLessThan(text.length);
      // A page that lands over the part makes the next delta compare once, and the ones after
      // it do not.
      persist(expected);
      await timeline.load();
      const afterPage = scans();
      for (let index = 0; index < 100; index++) {
        delta("word ");
        expected += "word ";
      }
      expect(shownKind(timeline, kind)).toEqual([expected]);
      expect(scans() - afterPage).toBeGreaterThan(0);
      expect(scans() - afterPage).toBeLessThanOrEqual(text.length * 1.1);
    } finally {
      core.dispose();
    }
  });

  test(`adds a delta of a grown part only once the stream passes a page that overtook it: ${kind}`, async () => {
    const { core, timeline, fake, delta, text } = await grown(kind, 40);
    try {
      const ahead = `${text}one two `;
      const show = pageShows(fake, (message) => ({
        ...message,
        content: message.content.map((part) => (part.type === kind ? ({ ...part, text: ahead } as AssistantContent) : part)),
      }));
      await timeline.load();
      show();
      expect(shownKind(timeline, kind)).toEqual([ahead]);
      delta("one ");
      expect(shownKind(timeline, kind)).toEqual([ahead]);
      delta("two ");
      expect(shownKind(timeline, kind)).toEqual([ahead]);
      delta("three ");
      expect(shownKind(timeline, kind)).toEqual([`${ahead}three `]);
      // The stream has passed the page: each later delta applies once.
      delta("four");
      expect(shownKind(timeline, kind)).toEqual([`${ahead}three four`]);
    } finally {
      core.dispose();
    }
  });

  test(`keeps a page's text that does not begin with the text held for a grown part, deltas as they came: ${kind} after refresh`, async () => {
    const { core, timeline, fake, delta, text } = await grown(kind, 40);
    try {
      const replaced = `Fast${text.slice(4)}`;
      expect(replaced.length).toBe(text.length);
      const show = pageShows(fake, (message) => ({
        ...message,
        content: message.content.map((part) => (part.type === kind ? ({ ...part, text: replaced } as AssistantContent) : part)),
      }));
      await timeline.load();
      show();
      expect(shownKind(timeline, kind)).toEqual([replaced]);
      // nsh's diverged case (timeline-page-deltas.test.ts): a part that differs from the held
      // text takes each delta as it came; Hoorse drops them until the part's end. The end then
      // brings the whole text, as in Default's test.
      delta("one ");
      delta("two");
      expect(shownKind(timeline, kind)).toEqual([`${replaced}one two`]);
      fake.emit(`session.${kind}.ended`, { ...at, ordinal: 0, text: `${text}one two` });
      expect(shownKind(timeline, kind)).toEqual([`${text}one two`]);
    } finally {
      core.dispose();
    }
  });
}

// Default's replacement shapes via the other two page-landing routes nsh has: a resumed
// added-session re-read, and a revert's scheduled re-read.
test("keeps a page's replacement text after a resumed read names the chat, deltas as they came", async () => {
  const { core, timeline, fake, delta, text } = await grown("text", 40);
  try {
    const replaced = `Fast${text.slice(4)}`;
    const show = pageShows(fake, (message) => ({
      ...message,
      content: message.content.map((part) => (part.type === "text" ? ({ ...part, text: replaced } as AssistantContent) : part)),
    }));
    fake.frame({ type: "resumed", added: { discovery: false, folders: [], sessions: [fixtureIds.idle] } });
    await until(() => timeline.messages().some((m) => m.id === ASSISTANT) && shownKind(timeline, "text")?.[0] === replaced, "the resumed read");
    show();
    delta("one ");
    expect(shownKind(timeline, "text")).toEqual([`${replaced}one `]);
    fake.emit("session.text.ended", { ...at, ordinal: 0, text: `${text}one ` });
    expect(shownKind(timeline, "text")).toEqual([`${text}one `]);
  } finally {
    core.dispose();
  }
});

test("a stale page's cut is restored by the held text, the delta during the read added once, then each delta once", async () => {
  const { core, timeline, fake, delta, text } = await grown("text", 40);
  try {
    const opening = "Slow stream 1: ";
    const stale = `${opening}w1234 w1234 `;
    // The page was built before `during` landed; the delta lands while the read is held.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const remove = fake.addRoute(async (call, next) => {
      if (call.method !== "GET" || !isPage(call.path)) return undefined;
      const answer = await next();
      const body = answer.body as { encoding: "json"; data: { data: MessageInfo[] } };
      const data = body.data.data.map((item) =>
        item.id === ASSISTANT ? { ...(item as AssistantMessage), content: [{ type: "text", text: stale } as AssistantContent] } : item,
      );
      await held;
      return { ...answer, body: { ...body, data: { ...body.data, data } } };
    });
    const before = fake.calls.filter((call) => isPage(call.path)).length;
    const load = timeline.load();
    await until(() => fake.calls.filter((call) => isPage(call.path)).length > before, "the page read");
    delta("during ");
    release();
    remove();
    await load;
    expect(shownKind(timeline, "text")).toEqual([`${text}during `]);
    delta("after ");
    expect(shownKind(timeline, "text")).toEqual([`${text}during after `]);
    delta("again");
    expect(shownKind(timeline, "text")).toEqual([`${text}during after again`]);
  } finally {
    core.dispose();
  }
});

// The 2.5.1 revert path (7c18058): session.revert.committed schedules a re-read, and that
// re-read lands through load() - whose page replaces the grown part's text. The landing must
// reset what the part is known to show (the post-replay reset in load), so the next delta
// compares in full once. Also pins the stage hold: stagedRevert stays true until the landing.
test("a committed revert's re-read resets the known length and holds the stage until it lands", async () => {
  const { core, timeline, fake, delta, text } = await grown("text", 40);
  try {
    const boundary = [...timeline.messages()].reverse().find((m) => m.type === "user" && m.id < ASSISTANT) ?? timeline.messages().find((m) => m.type === "user");
    expect(boundary).toBeDefined();
    fake.emit("session.revert.staged", { sessionID: fixtureIds.idle, revert: { messageID: boundary!.id } });
    await until(() => timeline.stagedRevert(), "the staged revert");
    fake.emit("session.revert.committed", { sessionID: fixtureIds.idle, to: boundary!.id });
    // Held until the re-read lands; the landing clears it in the same update as the messages.
    // The page reads the grown part back unchanged, so only the landing reset (load's
    // post-replay unverifyHeld) makes the next delta compare in full.
    await until(() => !timeline.stagedRevert() && shownKind(timeline, "text")?.[0] === text, "the revert re-read landing");
    expectComparedOnce(timeline, delta, text);
  } finally {
    core.dispose();
  }
});

test("the page load's resets: the next delta compares in full once, then not again", async () => {
  const { core, timeline, fake, delta, text } = await grown("text", 40);
  try {
    await timeline.load();
    expect(shownKind(timeline, "text")).toEqual([text]);
    expectComparedOnce(timeline, delta, text);
  } finally {
    core.dispose();
  }
});

test("a text ended that replaces the held text: the next delta compares in full once", async () => {
  const { core, timeline, fake, delta, text } = await grown("text", 40);
  try {
    // The end replaces the held text wholesale. Without the reset in hold, the verified length
    // from the last routed delta would still be trusted: the next delta would skip the scan
    // and stitch onto the replaced text.
    // Same length as the grown text, different start: a stale verified length would equal
    // the shown length and skip the comparison entirely.
    const endedText = "Fast" + text.slice(4);
    expect(endedText.length).toBe(text.length);
    fake.emit("session.text.ended", { ...at, ordinal: 0, text: endedText });
    expect(shownKind(timeline, "text")).toEqual([endedText]);
    const before = scans();
    delta("more ");
    expect(scans() - before).toBeGreaterThan(0);
    expect(shownKind(timeline, "text")).toEqual([endedText + "more "]);
    const mid = scans();
    delta("still");
    expect(shownKind(timeline, "text")).toEqual([endedText + "more still"]);
    expect(scans() - mid).toBe(0);
  } finally {
    core.dispose();
  }
});

// A delta lands between the older-page read's await and its write, verifying the grown part; the
// write must reset it after, or later deltas stitch onto the page's text. The prepend never
// overwrites the loaded part, so the page carries the same text - without the post-write reset
// the next delta would skip the comparison (scans flat) instead of comparing in full once.
test("a delta landing during loadOlder's read: the post-write reset makes the next delta compare in full", async () => {
  const { core, timeline, fake, delta, text } = await grown("text", 40);
  try {
    const tl = fake.timelines.get(fixtureIds.idle)!;
    // A full older page before the loaded ones, so the first page has a cursor to page back
    // with (the fixture chat alone is shorter than one page).
    const olderPage = Array.from({ length: 20 }, (_, i) => ({
      type: "assistant", id: `msg_older_${String(i).padStart(2, "0")}`, agent: "build", model: { providerID: "anthropic", id: "claude" }, time: { created: i + 1 }, content: [{ type: "text", text: "Older" }],
    }) as unknown as AssistantMessage);
    (tl as unknown as { messages: MessageInfo[] }).messages = [...olderPage, ...tl.messages];
    await timeline.load();
    expect(timeline.hasOlder()).toBe(true);
    // Hold the older read open; a delta lands during it (verifying the part), then release.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const remove = fake.addRoute(async (call, next) => {
      if (call.method !== "GET" || !isPage(call.path)) return undefined;
      const answer = await next();
      await held;
      return answer;
    });
    const before = fake.calls.filter((call) => isPage(call.path)).length;
    const loading = timeline.loadOlder();
    await until(() => fake.calls.filter((call) => isPage(call.path)).length > before, "the older read");
    delta("during ");
    release();
    remove();
    await loading;
    // The delta during the read applied once; the prepend left the part untouched.
    expect(shownKind(timeline, "text")).toEqual([text + "during "]);
    expectComparedOnce(timeline, delta, text + "during ");
  } finally {
    core.dispose();
  }
});
