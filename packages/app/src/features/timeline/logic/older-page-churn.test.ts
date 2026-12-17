// A page of older history joins the history it is put in front of. What the page costs follows the page, not the history:
// the rows that take a new identity (the ones the stream view reconciles), the messages and rows that are worked out
// again, and every stage's result is the one a fresh pass over the same messages gives.
import { expect, test } from "nsh/test";
import type { MessageInfo } from "../../../core/index";
import { createNativeHistoryStream, nativeHistoryWork } from "../../../core/model/history-placeholders";
import { chatStreamWork } from "../../../core/model/rows";
import { olderPageMessages, type OlderPageShape } from "../../session/dev/older-page-fixture";
import { groupingWork } from "./grouping";
import { createStreamLayout, layoutWork, type StreamLayout } from "./layout";
import { createStreamPresentation } from "./stream-presentation";
import { WEB_STREAM_STRATEGY } from "./stream-strategy";
import { createStreamTurnTiming, turnTimingWork, type TurnTiming } from "./turn-time";

const PAGE = 20;
const PAGES = 5;

/** Presented history rows that are a new object per page of older history, with `loaded` messages already shown. */
function rowsChangedPerPage(loaded: number): number {
  const all = olderPageMessages(Date.UTC(2026, 0, 1), 1200, "runs");
  expect(all.length).toBeGreaterThan(loaded + PAGES * PAGE);
  const chat = createNativeHistoryStream("ses_older_page_churn");
  const present = createStreamPresentation();
  const rows = (count: number) => {
    const snapshot = chat.update(all.slice(all.length - count));
    return present({ tail: snapshot.items, head: snapshot.head, isTurnActive: false }).tail;
  };
  let previous = rows(loaded);
  let changed = 0;
  for (let page = 1; page <= PAGES; page++) {
    const current = rows(loaded + page * PAGE);
    const known = new Map(previous.map((row) => [row.id, row]));
    changed += current.filter((row) => known.get(row.id) !== row).length;
    previous = current;
  }
  return changed / PAGES;
}

test("a page of older history gives about as many rows a new identity at 2000 loaded messages as at 200", () => {
  const shallow = rowsChangedPerPage(200);
  const deep = rowsChangedPerPage(2000);
  expect(shallow).toBeGreaterThan(0);
  expect(deep).toBeLessThanOrEqual(shallow * 2);
});

/** A result by what it says, not by which objects hold it: the rows' fields, and the groups' (a Map is its entries). */
function said(value: unknown): string {
  return JSON.stringify(value, (_key, item) => (item instanceof Map ? [...item] : item));
}

/** Which row a call shows under, for every row and call the presentation holds. */
function hostsOf(presented: ReturnType<ReturnType<typeof createStreamPresentation>>): string {
  const ids = new Set<string>();
  for (const row of [...presented.tail, ...presented.head]) ids.add(row.id);
  for (const group of (presented.groupsByHostId as unknown as Map<string, { run: { calls: { id: string }[] } }>).values())
    for (const call of group.run.calls) ids.add(call.id);
  return said([...ids].map((id) => [id, presented.readingRowReplacements.get(id)]));
}

/** The timing of every row, by id. */
function timingsOf(byItemId: Map<string, TurnTiming>): string {
  return said([...byItemId].map(([id, timing]) => [id, timing.completedAt.getTime()]).sort((left, right) => String(left[0]).localeCompare(String(right[0]))));
}

/** The layout of every row by what it says: its neighbors, its footer's rows, its flags. */
function layoutOf(laid: StreamLayout): string {
  const footer = (host: StreamLayout["auxiliaryTurnFooter"]) => host && { id: host.itemId, at: host.timing?.completedAt.getTime(), items: host.items.map((item) => item.id), start: host.startIndex };
  return said({
    rows: [...laid.history, ...laid.liveHead].map((row) => ({
      id: row.item.id,
      above: row.aboveItem?.id,
      below: row.belowItem?.id,
      gap: row.gapBelow,
      footer: footer(row.completedFooter),
      sequence: row.toolSequence,
      flags: [row.isFirstInUserGroup, row.isLastInUserGroup, row.isLastInToolSequence, row.frameOrder, row.phase],
    })),
    auxiliary: footer(laid.auxiliaryTurnFooter),
  });
}

/** One pass of the stages from messages to laid out rows, with fresh state or the state a stream view keeps. */
function stages() {
  const chat = createNativeHistoryStream("ses_older_page_churn");
  const present = createStreamPresentation();
  const deriveTiming = createStreamTurnTiming();
  const layout = createStreamLayout();
  return (messages: ReturnType<typeof olderPageMessages>) => {
    const snapshot = chat.update(messages);
    const presented = present({ tail: snapshot.items, head: snapshot.head, isTurnActive: snapshot.running });
    const timing = deriveTiming({ isTurnActive: snapshot.running, tail: presented.tail, head: presented.head }).byItemId;
    const laid = layout({ strategy: WEB_STREAM_STRATEGY, isTurnActive: snapshot.running, history: presented.tail, liveHead: presented.head, timingByItemId: timing });
    return { snapshot, presented, timing, laid };
  };
}

for (const shape of ["plain", "runs", "todos"] as OlderPageShape[]) {
  test(`pages of older history (${shape} chat), unevenly cut: every stage says what a fresh pass over the same messages says`, () => {
    const all = olderPageMessages(Date.UTC(2026, 0, 1), 90, shape);
    // Cuts inside turns and groups, a single message, and pages the size the app asks for.
    const sizes = [20, 3, 20, 1, 7, 20, 20, 13, 2, 20, 20];
    let loaded = 30;
    const grown = stages();
    grown(all.slice(all.length - loaded));
    for (const size of sizes) {
      loaded += size;
      const messages = all.slice(all.length - loaded);
      const got = grown(messages);
      const want = stages()(messages);
      expect(said(got.snapshot)).toBe(said(want.snapshot));
      expect(said(got.presented)).toBe(said(want.presented));
      expect(hostsOf(got.presented)).toBe(hostsOf(want.presented));
      expect(timingsOf(got.timing)).toBe(timingsOf(want.timing));
      expect(layoutOf(got.laid)).toBe(layoutOf(want.laid));
    }
  });
}

/** A repeatable random chat: prompts, replies with calls (task lists too), failures, retries, idle records, compactions. */
function randomChat(seed: number, length: number, running: boolean): MessageInfo[] {
  let state = seed;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
  const list: MessageInfo[] = [];
  const failed = { type: "provider.failed", message: "boom" };
  for (let index = 0; index < length; index++) {
    const id = `msg_${String(index).padStart(6, "0")}`;
    const created = 1_000_000 + index * 1000;
    const roll = random();
    if (roll < 0.2) list.push({ id, type: "user", text: `prompt ${index}`, time: { created } } as MessageInfo);
    else if (roll < 0.6) {
      const content: unknown[] = [];
      if (random() < 0.2) content.push({ type: "reasoning", text: random() < 0.5 ? "" : `thinking ${index}` });
      for (let call = Math.floor(random() * 4); call > 0; call--) {
        const name = pick(["grep", "read", "shell", "shell", "todowrite"]);
        const input = name === "todowrite" ? { todos: [{ content: "step", status: pick(["pending", "in_progress", "completed"]) }] } : { command: `${index} ${call}` };
        content.push({
          type: "tool",
          id: `call_${index}_${call}`,
          name,
          state: { status: "completed", input, content: [{ type: "text", text: "ok" }], metadata: {} },
          time: { created, ran: created + 1, completed: created + 2 },
        });
      }
      if (random() < 0.7) content.push({ type: "text", text: `reply ${index}` });
      const wrong = random();
      list.push({
        id,
        type: "assistant",
        agent: "build",
        model: { providerID: "p", id: "m" },
        content,
        time: { created, completed: created + 5 },
        finish: wrong < 0.04 ? "error" : "stop",
        ...(wrong > 0.04 && wrong < 0.1 ? { error: failed } : {}),
        ...(wrong > 0.1 && wrong < 0.13 ? { retry: { attempt: 1, at: created, error: failed } } : {}),
      } as unknown as MessageInfo);
    } else if (roll < 0.85) {
      const outcome = pick(["succeeded", "succeeded", "succeeded", "failed", "interrupted"] as const);
      list.push({ id, type: "idle", outcome, time: { created }, ...(outcome === "failed" && random() < 0.7 ? { error: failed } : {}) } as MessageInfo);
    } else if (roll < 0.93) list.push({ id, type: "synthetic", text: `note ${index}`, time: { created } } as MessageInfo);
    else list.push({ id, type: "compaction", reason: "auto", status: "failed", error: failed, time: { created } } as MessageInfo);
  }
  if (running) {
    // The chat ends in a reply still being written.
    list.push({
      id: `msg_${String(length).padStart(6, "0")}`,
      type: "assistant",
      agent: "build",
      model: { providerID: "p", id: "m" },
      content: [{ type: "text", text: "writing" }],
      time: { created: 1_000_000 + length * 1000 },
    } as unknown as MessageInfo);
  }
  return list;
}

/** Fails with where two results first differ, which `toBe` on two long strings does not say. */
function expectSame(got: string, want: string, at: string) {
  if (got === want) return;
  let index = 0;
  while (index < got.length && got[index] === want[index]) index++;
  throw new Error(`${at}: differ at ${index}: got ...${got.slice(Math.max(0, index - 60), index + 100)} want ...${want.slice(Math.max(0, index - 60), index + 100)}`);
}

/** One pass of the stages, each fed what a stream view feeds it. */
function runStages(chatMessages: MessageInfo[], pass: ReturnType<typeof stages>) {
  return pass(chatMessages as ReturnType<typeof olderPageMessages>);
}

// One test per seed: the engine interrupts a call into JS that runs past 2 s, and all forty seeds in one test took
// 1.8 s on a quiet 12-core host and more on a slower or busier one.
for (let seed = 1; seed <= 40; seed++) {
  test(`pages of older history cut anywhere in random chats (failures, retries, task lists, a reply still running), seed ${seed}: every stage says what a fresh pass says`, () => {
    const running = seed % 4 === 0;
    const all = randomChat(seed, 160, running);
    const grown = stages();
    let loaded = 12 + (seed % 9);
    runStages(all.slice(all.length - loaded), grown);
    let step = 0;
    while (loaded < all.length) {
      loaded = Math.min(all.length, loaded + 1 + ((seed * 7 + step++ * 5) % 23));
      const messages = all.slice(all.length - loaded);
      const got = runStages(messages, grown);
      const want = runStages(messages, stages());
      const at = `seed ${seed}, ${loaded} messages`;
      expectSame(said(got.snapshot), said(want.snapshot), `${at} (chat)`);
      expectSame(said(got.presented), said(want.presented), `${at} (presented)`);
      expectSame(hostsOf(got.presented), hostsOf(want.presented), `${at} (hosts)`);
      expectSame(timingsOf(got.timing), timingsOf(want.timing), `${at} (timing)`);
      expectSame(layoutOf(got.laid), layoutOf(want.laid), `${at} (layout)`);
    }
  });
}

/** The work one page of older history costs with `loaded` messages already shown, per page. */
function workPerPage(loaded: number, shape: OlderPageShape) {
  const all = olderPageMessages(Date.UTC(2026, 0, 1), 1200, shape);
  const run = stages();
  run(all.slice(all.length - loaded));
  const before = { projects: nativeHistoryWork.projects, ...chatStreamWork, grouped: groupingWork.rows, timed: turnTimingWork.rows, laid: layoutWork.rows };
  for (let page = 1; page <= PAGES; page++) run(all.slice(all.length - loaded - page * PAGE));
  return {
    grouped: (groupingWork.rows - before.grouped) / PAGES,
    timed: (turnTimingWork.rows - before.timed) / PAGES,
    laid: (layoutWork.rows - before.laid) / PAGES,
    projects: (nativeHistoryWork.projects - before.projects) / PAGES,
    rebuilds: chatStreamWork.fullRebuilds - before.fullRebuilds,
    messages: (chatStreamWork.messagesProjected - before.messagesProjected) / PAGES,
    items: (chatStreamWork.itemsMade - before.itemsMade) / PAGES,
  };
}

for (const shape of ["plain", "runs"] as const) {
  test(`a page of older history (${shape} chat) projects its own messages and makes its own rows at 2000 loaded messages as at 200`, () => {
    const shallow = workPerPage(200, shape);
    const deep = workPerPage(2000, shape);
    expect(deep.rebuilds).toBe(0);
    expect(deep.projects).toBeLessThanOrEqual(shallow.projects + PAGE);
    expect(deep.messages).toBeLessThanOrEqual(shallow.messages + PAGE);
    expect(deep.items).toBeLessThanOrEqual(shallow.items * 2);
    expect(deep.grouped).toBeLessThanOrEqual(shallow.grouped * 2);
    expect(deep.timed).toBeLessThanOrEqual(shallow.timed * 2);
    expect(deep.laid).toBeLessThanOrEqual(shallow.laid * 2);
  });
}
