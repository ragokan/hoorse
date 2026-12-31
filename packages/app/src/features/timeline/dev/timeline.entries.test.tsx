// Merged from several smaller test files: each former file keeps its tests under its own describe.
// Run: nsh test src/features/timeline/dev/timeline.entries.test.tsx
import { describe, expect, open, test } from "nsh/test";
import { signal } from "nsh";
import { createTurnStats, turnStatsWork } from "../logic/turn-stats";
import type { MessageInfo } from "../../../core";
import type { SessionTimeline } from "../../../core/stores/session-timeline";
import { warmUp } from "../../../testing/warm-up";

await warmUp("./CodePerfEntry.tsx", { platform: "macos", width: 1100, height: 1200 });
await warmUp("./StreamCodeEntry.tsx", { platform: "macos", width: 1100, height: 1200 });
await warmUp("./ParsedStreamCodeEntry.tsx", { platform: "macos", width: 1100, height: 1200 });
await warmUp("./IndentedFenceEntry.tsx", { platform: "macos", width: 1100, height: 1200 });
await warmUp("./StreamWrapEntry.tsx", { platform: "android", width: 384, height: 800 });
await warmUp("./KeyboardDismissEntry.tsx", { width: 400, height: 800, platform: "android" });
await warmUp("./LiveTurnEntry.tsx", { platform: "macos", width: 1200, height: 900 });

describe("timeline.codeperf.test", () => {
  test("thirty code blocks mount and a streaming block grows", async () => {
    const app = await open("./CodePerfEntry.tsx", { platform: "macos", width: 1100, height: 1200 });
    await app.waitFor("id:codeperf-page");
    await app.waitFor("text:/block 29 opens here/");
    await app.waitFor("text:/streaming start/");
    for (let press = 0; press < 5; press++) {
      await app.press("id:codeperf-grow");
      await app.waitFor(`text:/grown${press + 1}_3/`);
    }
    expect(app.shows("Grow the streaming block")).toBe(true);
    // Every block carries the copy action ("Copy code").
    expect(app.count("label:Copy code")).toBeGreaterThan(0);
  });
});

describe("timeline.markdown-stream.test", () => {
  test("a streaming reply with many code blocks does not rebuild per token", async () => {
    const app = await open("./StreamCodeEntry.tsx", { platform: "macos", width: 1100, height: 1200, clock: {} });
    await app.waitFor("id:stream-grow");
    await app.waitFor("text:/block 23 opens here/");
    await app.wait(1500);
    let prev = app.workCounts();
    const deltas: number[] = [];
    for (let press = 0; press < 10; press++) {
      await app.press("id:stream-grow");
      await app.wait(120);
      const now = app.workCounts();
      deltas.push(now.mountItems - prev.mountItems);
      prev = now;
    }
    expect(deltas.every((delta) => delta < 200)).toBe(true);
  });
});

describe("timeline.markdown-parsed-stream.test", () => {
  test("settled paragraphs with linked code and authored links do not rebuild per token", async () => {
    const app = await open("./ParsedStreamCodeEntry.tsx", { platform: "macos", width: 1100, height: 1200, clock: {} });
    await app.waitFor("id:parsed-stream-grow");
    await app.waitFor("text:/block 23 opens here/");
    expect(app.texts().some((text) => text.includes("src/dispatch/step-0.ts"))).toBe(true);
    await app.wait(1500);
    const grownText = () => app.texts().some((text) => text.includes("streamgrownmarker"));
    expect(grownText()).toBe(false);
    let prev = app.workCounts();
    const deltas: number[] = [];
    for (let press = 0; press < 10; press++) {
      await app.press("id:parsed-stream-grow");
      await app.wait(120);
      const now = app.workCounts();
      const mountDelta = now.mountItems - prev.mountItems;
      const opsDelta = now.ops - prev.ops;
      console.log(`PARSED_STREAM press=${press} mountDelta=${mountDelta} opsDelta=${opsDelta} mountItems=${now.mountItems} ops=${now.ops}`);
      deltas.push(mountDelta);
      prev = now;
    }
    await app.waitFor("text:/streamgrownmarker/");
    expect(grownText()).toBe(true);
    expect(deltas.every((delta) => delta < 200)).toBe(true);
    app.dispose();
  });

  // A streaming reply with fences, file and inline-code links, bare URLs, quotes, authored links and the
  // bold-code restyle is drawn by TextView's own incremental parser, so no chunk makes a JS TextView.parse. The
  // completed reply still takes the post-pass (links, quote copy, wrap, Find).
  test("a streaming reply makes no JS TextView.parse per chunk", async () => {
    const app = await open("./ParsedStreamCodeEntry.tsx", { platform: "macos", width: 1100, height: 1200, clock: {} });
    await app.waitFor("id:parsed-stream-grow");
    await app.waitFor("text:/block 23 opens here/");
    await app.wait(1500);
    const parseCount = async () => {
      await app.press("id:parse-count-read");
      await app.wait(120);
      const line = app.texts().find((text) => text.startsWith("parses="));
      return Number(line?.slice("parses=".length));
    };
    const before = await parseCount();
    for (let press = 0; press < 10; press++) {
      await app.press("id:parsed-stream-grow");
      await app.wait(120);
    }
    const after = await parseCount();
    console.log(`N02_PARSES before=${before} after=${after} perChunk=${(after - before) / 10}`);
    expect(after - before).toBe(0);
    app.dispose();
  });
});

describe("timeline.indented-fence.test", () => {
  test("an indented fence's long line wraps in the column and a past-limit block stays plain", async () => {
    const app = await open("./IndentedFenceEntry.tsx", { platform: "macos", width: 1100, height: 1200 });
    await app.waitFor("id:indented-fence-page");
    await app.waitFor("text:/indented fence opens/");
    await app.waitFor("text:/nested fence opens/");
    // Wrapped: the code text is no wider than the 600 pt column (unwrapped it would be thousands of points).
    expect(app.layout("text:/indented fence opens/")!.width).toBeLessThanOrEqual(600);
    expect(app.layout("text:/nested fence opens/")!.width).toBeLessThanOrEqual(600);
    // The nested block is past 2,000 lines: plain, so its exports never take the keyword color. The indented block
    // beside it is highlighted in the same pass: once its keyword has a colour, the nested block's has settled too.
    // With the limit gate off the exports colour by then and this fails.
    const plain = app.spanStyle("text:First item with a fence:").color;
    await app.waitUntil(() => app.spanStyle("text:const longLine").color !== plain);
    expect(app.spanStyle("text:export >> nth=0").color).toBe(plain);
  });
});

describe("timeline.stream-wrap.test", () => {
  for (const [platform, width] of [["android", 384], ["macos", 700]] as const) {
    test(`a streaming reply's code blocks wrap in the column as they do settled, so settling moves nothing (${platform} ${width})`, async () => {
      // The direct path drew a fence's long lines on one row, cut at the block's edge, until the reply settled and re-flowed
      // them wrapped (the document path sets `wrap`): the transcript jumped by the lines the wrap added.
      using app = await open("./StreamWrapEntry.tsx", { platform, width, height: 800 });
      await app.waitFor("text:/dispatchWithBackoff/");
      const codes = ["text:/dispatchWithBackoff/", "text:/curl --fail/"];
      const snapshot = () => ({ reply: app.layout("id:reply")!, codes: codes.map((code) => app.layout(code)!) });
      const streaming = snapshot();
      for (const code of streaming.codes) expect(code.x + code.width).toBeLessThanOrEqual(streaming.reply.x + streaming.reply.width);
      await app.press("id:settle");
      const settled = snapshot();
      expect(settled.reply.height).toBe(streaming.reply.height);
      expect(settled.codes).toEqual(streaming.codes);
    });
  }
});

describe("timeline.keyboard-dismiss.test", () => {
  test("a fast drag toward older messages closes the keyboard; a slow one and one toward newer messages do not", async () => {
    const app = await open("./KeyboardDismissEntry.tsx", { width: 400, height: 800, platform: "android", clock: {} });
    await app.waitFor("id:agent-stream-list");
    // The list opens at the newest message, so a finger moving down moves toward older ones.
    await app.drag("id:agent-stream-list", { y: 300 });
    expect(app.texts()).toContain("dismissals: 0");
    await app.press("id:dev-speed-flick");
    await app.drag("id:agent-stream-list", { y: 300 });
    expect(app.texts()).toContain("dismissals: 1");
    await app.drag("id:agent-stream-list", { y: -300 });
    expect(app.texts()).toContain("dismissals: 1");
  });
});

describe("timeline.live-turn.test", () => {
  const ROW = "id:sidebar-session-row-ses_fx_idle";

  async function openChat() {
    const app = await open("./LiveTurnEntry.tsx", { platform: "macos", width: 1200, height: 900, clock: {} });
    await app.waitFor(ROW);
    await app.press(ROW);
    await app.waitFor("text:Answer 7.");
    await app.wait(500);
    return app;
  }

  async function startTurn(app: Awaited<ReturnType<typeof openChat>>) {
    await app.host.send("start-turn");
    await app.host.send("delta");
    await app.waitFor("text:/word-1/");
    await app.wait(300);
  }

  test("a streamed word rebuilds no finished turn's footer", async () => {
    const app = await openChat();
    await startTurn(app);
    expect(app.count("id:turn-footer-duration")).toBeGreaterThan(3);
    const before = app.workCounts();
    for (let word = 0; word < 10; word++) await app.host.send("delta");
    await app.waitFor("text:/word-11/");
    const items = app.workCounts().mountItems - before.mountItems;
    console.log(`mount items for 10 words: ${items}`);
    // Each word lays out the growing reply only (760 here); rebuilding the finished turns' footers took 4,190.
    expect(items).toBeLessThan(1_500);
  });

  // A lone tool row's item becomes a thought as the agent thinks beside a call that still runs: the two are a group, hosted
  // by the call's row and shaped by its latest item. The tool row read the thought as a call before it went ("cannot
  // read property 'data' of undefined") and the app fell to its error screen.
  for (const [platform, width] of [["macos", 1200], ["ios", 393]] as const) {
    test(`thinking beside a running tool call folds the two into a group (${platform} ${width})`, async () => {
      using app = await open("./LiveTurnEntry.tsx", { platform, width, height: 900, clock: {} });
      await app.waitFor(ROW);
      await app.press(ROW);
      await app.waitFor("text:Answer 7.");
      await startTurn(app);
      await app.host.send("tool");
      await app.waitFor("text:Shell");
      await app.host.send("think");
      await app.wait(300);
      expect(app.texts().filter((text) => /ran into a problem|TypeError/.test(text))).toEqual([]);
      expect(app.count("id:tool-call-group")).toBe(1);
    });
  }

  test("a hidden app holds the transcript and shows what streamed as it comes back", async () => {
    const app = await openChat();
    await startTurn(app);
    await app.setLifecycle("background");
    await app.wait(300);
    const before = app.workCounts();
    for (let word = 0; word < 10; word++) await app.host.send("delta");
    const hidden = app.workCounts();
    console.log(`hidden: ${hidden.mountItems - before.mountItems} mount items, ${hidden.textMeasures - before.textMeasures} text measures`);
    expect(hidden.textMeasures - before.textMeasures).toBe(0);
    expect(hidden.mountItems - before.mountItems).toBeLessThan(50);
    expect(app.shows("text:/word-11/")).toBe(false);
    await app.setLifecycle("active");
    // The first frame back has it: no wait.
    expect(app.shows("text:/word-11/")).toBe(true);
  });

  test("a stream that drops mid-reply and reconnects resumes the reply without duplicates", async () => {
    const app = await openChat();
    await startTurn(app);
    const wordCount = (word: number) => app.texts().join(" ").match(new RegExp(`word-${word}(?!\\d)`, "g"))?.length ?? 0;
    // The stream drops mid-reply; the next words reach the host's state during the outage, not the app.
    await app.host.send("drop");
    await app.waitFor("id:agent-reconnecting-toast");
    await app.host.send("delta");
    await app.host.send("delta");
    expect([wordCount(1), wordCount(2), wordCount(3)]).toEqual([1, 0, 0]);
    await app.host.send("back");
    await app.waitFor("text:/word-3/");
    await app.waitUntil(() => app.count("id:agent-reconnecting-toast") === 0);
    expect([wordCount(1), wordCount(2), wordCount(3)]).toEqual([1, 1, 1]);
    // An accepted resume that names the chat reads it again: the held reply and the page agree, once each.
    await app.host.send("drop");
    await app.waitFor("id:agent-reconnecting-toast");
    await app.host.send("delta");
    expect([wordCount(1), wordCount(2), wordCount(3), wordCount(4)]).toEqual([1, 1, 1, 0]);
    await app.host.send("resume");
    await app.waitFor("text:/word-4/");
    await app.waitUntil(() => app.count("id:agent-reconnecting-toast") === 0);
    expect([wordCount(1), wordCount(2), wordCount(3), wordCount(4)]).toEqual([1, 1, 1, 1]);
    app.dispose();
  });

  test("a chat kept open and shown again doesn't read its prompt index again", async () => {
    const app = await openChat();
    const promptReads = async () => {
      await app.host.send("reads");
      await app.wait(50);
      return Number(app.storage()["test:prompt-reads"] ?? 0);
    };
    let first = 0;
    for (let look = 0; look < 20 && first === 0; look++) {
      await app.wait(200);
      first = await promptReads();
    }
    expect(first).toBe(1);
    await app.press("id:sidebar-session-row-ses_fx_working");
    await app.wait(500);
    await app.press(ROW);
    await app.waitFor("text:Answer 7.");
    await app.wait(1000);
    expect(await promptReads()).toBe(first);
  });
});


describe("timeline.turn-stats", () => {
  test("a streamed word does not rebuild the turn statistics", () => {
    const user = (id: string, created: number): MessageInfo => ({ id, type: "user", text: id, time: { created } }) as MessageInfo;
    const idle = (id: string, created: number): MessageInfo => ({ id, type: "idle", outcome: "succeeded", time: { created } }) as MessageInfo;
    const assistant = (id: string, created: number, text: string, completed?: number): MessageInfo =>
      ({
        id,
        type: "assistant",
        agent: "build",
        model: { providerID: "p", id: "m" },
        content: [{ type: "text", text }],
        tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
        cost: 0.01,
        time: { created, ...(completed !== undefined ? { completed } : {}) },
        finish: "stop",
      }) as unknown as MessageInfo;
    const first = [user("u1", 0), assistant("a1", 1, "done", 2), idle("i1", 3), user("u2", 10)];
    const finished = first[1]!;
    const running = assistant("a2", 11, "streaming ");
    const messages = signal<MessageInfo[]>([...first, running]);
    const info = signal({ id: "ses_turn_stats", location: { directory: "/tmp" }, time: { created: 0, updated: 12 } });
    const timeline = { messages, info, hasOlder: () => false } as unknown as SessionTimeline;
    const stats = createTurnStats(timeline);
    expect(stats.has(finished.id)).toBe(true);
    const before = turnStatsWork.rebuilds;
    const updated = { ...running, content: [{ type: "text", text: "streaming more " }] } as unknown as MessageInfo;
    messages.set([...first, updated]);
    expect(stats.has(finished.id)).toBe(true);
    expect(turnStatsWork.rebuilds).toBe(before);
    // The step ending changes the statistics inputs: rebuilt once.
    const ended = assistant("a2", 11, "streaming more ", 20);
    messages.set([...first, ended]);
    expect(stats.has(finished.id)).toBe(true);
    expect(turnStatsWork.rebuilds).toBe(before + 1);
  });
});
