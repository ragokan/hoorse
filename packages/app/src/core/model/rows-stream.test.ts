// Differential fuzz of the incremental chat stream (rows.ts) against a full rebuild (createOracle below): the
// same random message mutations must yield the same rows, items, head, running flag and turn id.
import { describe, expect, test } from "nsh/test";
import type { MessageInfo } from "../types";
import type { StreamItem } from "./chat-types";
import { createChatStream, executionTurns, liveHeadWork, projectChatRows, streamItem, type ChatRow, type MessageRowCache } from "./rows";
import { POOL_RESUME_NAME, POOL_RESUME_PROMPT } from "@hoorse/protocol/pool-resume";

/**
 * The oracle: every changed list is projected whole again with rows.ts's own projectChatRows: no front paging, no
 * turn log, no live-head shortcut. What it keeps matches what the app keeps: an unchanged list returns the last
 * snapshot, each message's rows and each row's item are reused while unchanged (a restarted step's unchanged tool
 * rows keep their first timestamp), and after a turn ends the head stays on the turn that was running.
 */
function createOracle(sessionID: string, forkedAt?: number) {
  let messages: readonly MessageInfo[] = [];
  let rows: ChatRow[] = [];
  let snapshot = { items: [] as StreamItem[], head: [] as StreamItem[], running: false, turnId: null as string | null };
  const messageRows: MessageRowCache = new WeakMap();
  const itemCache = new WeakMap<ChatRow, { turnId: string | undefined; item: StreamItem }>();
  function update(next: readonly MessageInfo[]) {
    if (next.length === messages.length && next.every((message, index) => message === messages[index])) return snapshot;
    messages = next;
    const { turnId, failed, turns, created } = executionTurns(messages, forkedAt, sessionID);
    rows = projectChatRows(messages, messageRows);
    const items = rows.map((row) => {
      const turn = turns.get(row.messageID);
      let cached = itemCache.get(row);
      if (!cached || cached.turnId !== turn) itemCache.set(row, (cached = { turnId: turn, item: streamItem(row, created.get(row.messageID)!, turn) }));
      return cached.item;
    });
    const currentTurn = turnId ?? (snapshot.running ? snapshot.turnId : undefined);
    // The head starts at the turn's first unfinished reply, else its last reply, else the last message.
    const rendered = new Set(rows.map((row) => row.messageID));
    const replies = currentTurn ? messages.filter((m) => m.type === "assistant" && turns.get(m.id) === currentTurn && rendered.has(m.id)) : [];
    const live = replies.find((m) => m.type === "assistant" && m.time.completed === undefined);
    const headMessage = (live ?? replies.at(-1))?.id ?? rows.at(-1)?.messageID;
    const boundary = headMessage ? rows.findIndex((row) => row.messageID === headMessage) : rows.length;
    snapshot = { items: items.slice(0, boundary), head: items.slice(boundary), running: turnId !== undefined && !failed, turnId: failed ? null : (turnId ?? null) };
    return snapshot;
  }
  return { update, rows: () => rows };
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SID = "ses_fuzz";
const MODEL = { providerID: "p", id: "m" };
type M = any;
type Snapshot = ReturnType<ReturnType<typeof createChatStream>["update"]>;

function part(snapshot: Snapshot) {
  return {
    items: JSON.stringify(snapshot.items),
    head: JSON.stringify(snapshot.head),
    running: snapshot.running,
    turnId: snapshot.turnId,
  };
}

interface Failure {
  seed: number;
  step: number;
  op: string;
  what: string;
  trace: string[];
}

function run(seed: number, steps: number, withFork: boolean, allowed?: Set<string>): Failure[] {
  const r = rng(seed);
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)]!;
  let clock = 100;
  let n = 0;
  const id = () => "m" + String(++n).padStart(5, "0");
  const tid = () => "t" + ++n;
  const forkedAt = withFork ? 150 + Math.floor(r() * 100) : undefined;
  let msgs: M[] = [];
  const inc = createChatStream(SID, forkedAt);
  const oracle = createOracle(SID, forkedAt);
  const trace: string[] = [];
  const lastA = (m: M[]) => m.findLastIndex((x) => x.type === "assistant");
  const replace = (m: M[], i: number, v: M) => {
    const copy = m.slice();
    copy[i] = v;
    return copy;
  };
  const user = (): M => ({ id: id(), type: "user", text: "u" + n, time: { created: ++clock } });
  const asst = (): M => ({ id: id(), type: "assistant", agent: "build", model: MODEL, content: [], time: { created: ++clock } });
  const idle = (outcome = "succeeded", error?: M): M => ({ id: id(), type: "idle", outcome, ...(error ? { error } : {}), time: { created: ++clock } });
  const ops: Record<string, (m: M[]) => M[]> = {
    user: (m) => [...m, user()],
    asst: (m) => [...m, asst()],
    textDelta: (m) => {
      const i = m.length - 1;
      const a = m[i];
      if (a?.type !== "assistant") return m;
      const content = a.content.slice();
      const li = content.findLastIndex((p: M) => p.type === "text");
      if (li < 0) content.push({ type: "text", text: "w" });
      else content[li] = { ...content[li], text: content[li].text + "w" };
      return replace(m, i, { ...a, content });
    },
    reasoning: (m) => {
      const i = m.length - 1;
      const a = m[i];
      if (a?.type !== "assistant") return m;
      return replace(m, i, { ...a, content: [...a.content, { type: "reasoning", text: "r", time: { created: ++clock } }] });
    },
    toolLast: (m) => {
      const i = m.length - 1;
      const a = m[i];
      if (a?.type !== "assistant") return m;
      return replace(m, i, {
        ...a,
        content: [...a.content, { type: "tool", id: tid(), name: pick(["shell", "read", "edit"]), time: { created: ++clock }, state: { status: "running", input: {}, metadata: {} } }],
      });
    },
    todoLast: (m) => {
      const i = m.length - 1;
      const a = m[i];
      if (a?.type !== "assistant") return m;
      const todos = [{ content: "x" + n, status: pick(["pending", "in_progress", "completed"]) }];
      return replace(m, i, {
        ...a,
        content: [...a.content, { type: "tool", id: tid(), name: "todowrite", time: { created: ++clock }, state: { status: "completed", input: { todos }, content: [], metadata: {} } }],
      });
    },
    completeToolAny: (m) => {
      const idx = m.map((x, i) => (x.type === "assistant" && x.content.some((p: M) => p.type === "tool" && p.state.status === "running") ? i : -1)).filter((i) => i >= 0);
      if (!idx.length) return m;
      const i = pick(idx);
      const a = m[i];
      const pi = a.content.findIndex((p: M) => p.type === "tool" && p.state.status === "running");
      const content = a.content.slice();
      content[pi] = { ...content[pi], state: { status: "completed", input: {}, content: [{ type: "text", text: "ok" }], metadata: {} } };
      return replace(m, i, { ...a, content });
    },
    deltaAnyAsst: (m) => {
      const idx = m.map((x, i) => (x.type === "assistant" ? i : -1)).filter((i) => i >= 0);
      if (!idx.length) return m;
      const i = pick(idx);
      const a = m[i];
      const content = a.content.slice();
      const li = content.findLastIndex((p: M) => p.type === "text");
      if (li < 0) content.push({ type: "text", text: "w" });
      else content[li] = { ...content[li], text: content[li].text + "w" };
      return replace(m, i, { ...a, content });
    },
    stepEnded: (m) => {
      const i = lastA(m);
      if (i < 0) return m;
      return replace(m, i, { ...m[i], time: { ...m[i].time, completed: ++clock }, finish: "stop" });
    },
    stepFailed: (m) => {
      const i = lastA(m);
      if (i < 0) return m;
      return replace(m, i, { ...m[i], time: { ...m[i].time, completed: ++clock }, finish: "error", error: { type: "provider.unknown", message: "boom" + (r() < 0.5 ? "" : "2") }, retry: undefined });
    },
    retryOn: (m) => {
      const i = lastA(m);
      if (i < 0) return m;
      return replace(m, i, { ...m[i], retry: { attempt: 2, at: clock, error: { type: "rate", message: "slow" } } });
    },
    retryOff: (m) => {
      const i = lastA(m);
      if (i < 0) return m;
      return replace(m, i, { ...m[i], retry: undefined, error: undefined, finish: undefined, time: { created: m[i].time.created } });
    },
    idleOk: (m) => [...m, idle()],
    idleFail: (m) => [...m, idle("failed", { type: "provider.unknown", message: r() < 0.5 ? "boom" : "other" })],
    idleInt: (m) => [...m, idle("interrupted")],
    removeRandom: (m) => (m.length ? m.filter((_, i) => i !== Math.floor(r() * m.length)) : m),
    removeIdle: (m) => {
      const idx = m.map((x, i) => (x.type === "idle" ? i : -1)).filter((i) => i >= 0);
      if (!idx.length) return m;
      const k = pick(idx);
      return m.filter((_, i) => i !== k);
    },
    insertIdleMid: (m) => {
      if (m.length < 2) return m;
      const at = 1 + Math.floor(r() * (m.length - 1));
      const x = { id: id(), type: "idle", outcome: "succeeded", time: { created: m[at - 1].time.created } };
      return [...m.slice(0, at), x, ...m.slice(at)];
    },
    truncate: (m) => m.slice(0, Math.floor(r() * (m.length + 1))),
    prepend: (m) => [user(), { ...asst(), time: { created: ++clock, completed: ++clock }, finish: "stop", content: [{ type: "text", text: "old" }] }, idle(), ...m],
    // Older pages that leave something for the rows after them: a task list to compare with, and a turn still open.
    prependTodo: (m) => [user(), { ...asst(), time: { created: ++clock, completed: ++clock }, finish: "stop", content: [{ type: "tool", id: tid(), name: "todowrite", time: { created: ++clock }, state: { status: "completed", input: { todos: [{ content: "old", status: "completed" }] }, content: [], metadata: {} } }] }, idle(), ...m],
    prependOpenTurn: (m) => [user(), { ...asst(), content: [{ type: "text", text: "old" }] }, ...m],
    dropFront: (m) => m.slice(Math.floor(r() * Math.min(m.length, 6))),
    appendMany: (m) => [...m, user(), asst(), { ...asst(), time: { created: ++clock, completed: ++clock }, finish: "stop", content: [{ type: "text", text: "hi" }] }, idle()],
    swapAdjacent: (m) => {
      if (m.length < 2) return m;
      const i = Math.floor(r() * (m.length - 1));
      const copy = m.slice();
      [copy[i], copy[i + 1]] = [copy[i + 1], copy[i]];
      return copy;
    },
    cloneAll: (m) => JSON.parse(JSON.stringify(m)),
    cloneSome: (m) => m.map((x) => (r() < 0.5 ? JSON.parse(JSON.stringify(x)) : x)),
    subagentDone: (m) => [...m, { id: id(), type: "synthetic", text: "done", description: "sub", metadata: { source: "subagent", childID: "c" + n, hostID: "h", state: "completed" }, time: { created: ++clock } }],
    passive: (m) => [...m, { id: id(), type: "synthetic", text: "p", description: "sub", metadata: { source: "subagent", childID: "c" + n, hostID: "h", state: "permission-required" }, time: { created: ++clock } }],
    plainSynthetic: (m) => [...m, { id: id(), type: "synthetic", text: "s", time: { created: ++clock } }],
    forkNotice: (m) => (m.some((x) => x.id === "msg_fork_notice_" + SID) ? m : [{ id: "msg_fork_notice_" + SID, type: "synthetic", text: "ctx", time: { created: 50 } }, ...m]),
    switched: (m) => [...m, { id: id(), type: "model-switched", model: MODEL, time: { created: ++clock } }],
    compaction: (m) => [...m, { id: id(), type: "compaction", status: "running", reason: "auto", summary: "", time: { created: ++clock } }],
    compactionEnd: (m) => {
      const i = m.findLastIndex((x) => x.type === "compaction" && x.status === "running");
      if (i < 0) return m;
      return replace(m, i, { ...m[i], status: "completed", summary: "s" });
    },
    stepRestart: (m) => {
      const i = lastA(m);
      if (i < 0) return m;
      return replace(m, i, { ...m[i], retry: undefined, error: undefined, finish: undefined, time: { created: ++clock } });
    },
    toolFail: (m) => {
      const i = lastA(m);
      if (i < 0) return m;
      const a = m[i];
      const pi = a.content.findLastIndex((p: M) => p.type === "tool");
      if (pi < 0) return m;
      const content = a.content.slice();
      content[pi] = { ...content[pi], state: { status: "error", input: {}, error: { type: "tool.execution", message: "bad" } } };
      return replace(m, i, { ...a, content });
    },
  };
  const names = Object.keys(ops).filter((k) => !allowed || allowed.has(k));
  const weights: Record<string, number> = { textDelta: 8, asst: 3, user: 2, toolLast: 3, idleOk: 2, completeToolAny: 3, stepEnded: 2 };
  const bag: string[] = [];
  for (const k of names) for (let i = 0; i < (weights[k] ?? 1); i++) bag.push(k);
  const failures: Failure[] = [];
  for (let step = 0; step < steps; step++) {
    const op = pick(bag);
    msgs = ops[op]!(msgs);
    trace.push(op);
    const actual = inc.update(msgs);
    const expected = oracle.update(msgs);
    const pa = part(actual);
    const pb = part(expected);
    const diffs: string[] = [];
    if (pa.items !== pb.items) diffs.push("items");
    if (pa.head !== pb.head) diffs.push("head");
    if (pa.running !== pb.running) diffs.push("running");
    if (pa.turnId !== pb.turnId) diffs.push("turnId");
    if (JSON.stringify(inc.rows()) !== JSON.stringify(oracle.rows())) diffs.push("rows");
    if (!diffs.length) continue;
    const detail: string[] = [];
    for (const key of ["items", "head"] as const) {
      const x: M[] = actual[key];
      const y: M[] = expected[key];
      if (JSON.stringify(x) === JSON.stringify(y)) continue;
      if (x.length !== y.length) detail.push(key + " len inc=" + x.length + " base=" + y.length);
      for (let i = 0; i < Math.min(x.length, y.length); i++) {
        if (JSON.stringify(x[i]) === JSON.stringify(y[i])) continue;
        const fields = Object.keys({ ...x[i], ...y[i] }).filter((k) => JSON.stringify(x[i][k]) !== JSON.stringify(y[i][k]));
        detail.push(key + "[" + i + "] " + x[i].id + " fields=" + fields.join("+") + " inc=" + JSON.stringify(x[i][fields[0]!]) + " base=" + JSON.stringify(y[i][fields[0]!]));
        break;
      }
    }
    failures.push({ seed, step, op, what: "inc[" + diffs.join(",") + "] " + detail.join("; "), trace: trace.slice(-6) });
    break;
  }
  return failures;
}

const STREAM_OPS = new Set([
  "user",
  "asst",
  "textDelta",
  "reasoning",
  "toolLast",
  "todoLast",
  "completeToolAny",
  "deltaAnyAsst",
  "stepEnded",
  "stepFailed",
  "retryOn",
  "retryOff",
  "idleOk",
  "idleFail",
  "idleInt",
  "subagentDone",
  "passive",
  "plainSynthetic",
  "switched",
  "compaction",
  "compactionEnd",
  "stepRestart",
  "toolFail",
]);

function report(label: string, all: Failure[]) {
  const bySig = new Map<string, Failure & { count: number }>();
  for (const failure of all) {
    const key = failure.what.replace(/\bm\d{5}\b/g, "mID").replace(/[0-9]{3,}/g, "N").slice(0, 160);
    const existing = bySig.get(key);
    if (existing) existing.count++;
    else bySig.set(key, { ...failure, count: 1 });
  }
  for (const [key, failure] of [...bySig].sort((a, b) => b[1].count - a[1].count).slice(0, 14)) {
    console.log("FUZZ[" + label + "] x" + failure.count + " " + key + " :: seed " + failure.seed + " step " + failure.step + " trace " + failure.trace.join(">"));
  }
}

describe("chat stream differential", () => {
  for (let chunk = 0; chunk < 15; chunk++) {
    test("streaming-only chunk " + chunk, () => {
      const failures: Failure[] = [];
      for (let seed = chunk * 40 + 1; seed <= chunk * 40 + 40; seed++) failures.push(...run(seed, 60, seed % 3 === 0, STREAM_OPS));
      if (failures.length) report("stream", failures);
      expect(failures).toEqual([]);
    });
  }
  for (let chunk = 0; chunk < 15; chunk++) {
    test("all-ops chunk " + chunk, () => {
      const failures: Failure[] = [];
      for (let seed = chunk * 40 + 1; seed <= chunk * 40 + 40; seed++) failures.push(...run(seed, 60, seed % 3 === 0));
      if (failures.length) report("all", failures);
      expect(failures).toEqual([]);
    });
  }
  // Wider reviewer variants: longer runs over the high seed ranges plus the list-shape ops above.
  for (let chunk = 0; chunk < 4; chunk++) {
    test("wide all-ops chunk " + chunk, () => {
      const failures: Failure[] = [];
      for (let seed = 7000 + chunk * 10; seed < 7000 + chunk * 10 + 10; seed++) failures.push(...run(seed, 160, seed % 3 === 0));
      if (failures.length) report("wide", failures);
      expect(failures).toEqual([]);
    });
  }
  for (let chunk = 0; chunk < 8; chunk++) {
    test("wide streaming-only chunk " + chunk, () => {
      const failures: Failure[] = [];
      for (let seed = 20000 + chunk * 5; seed < 20000 + chunk * 5 + 5; seed++) failures.push(...run(seed, 200, seed % 3 === 0, STREAM_OPS));
      if (failures.length) report("widestream", failures);
      expect(failures).toEqual([]);
    });
  }
});

// A forked chat whose inherited last step restarts after the fork: its own turn changes (the fork reset),
// and the incremental stream must re-resolve that message's rows, whose tool rows are the same objects as before.
test("a restarted last step crossing a fork re-resolves its rows' turn and time", () => {
  const model = { providerID: "p", id: "m" };
  const user: any = { id: "m1", type: "user", text: "go", time: { created: 101 } };
  const tool = { type: "tool", id: "t1", name: "shell", time: { created: 111 }, state: { status: "running", input: {}, metadata: {} } };
  const step: any = { id: "m2", type: "assistant", agent: "build", model, content: [tool], time: { created: 110 } };
  const restarted: any = { ...step, time: { created: 170 } };
  const forkedAt = 150;
  const stream = createChatStream("ses_fork", forkedAt);
  const oracle = createOracle("ses_fork", forkedAt);
  for (const messages of [[user, step], [user, restarted]]) {
    const actual = stream.update(messages);
    const expected = oracle.update(messages);
    expect(JSON.stringify([actual.items, actual.head, actual.running, actual.turnId])).toBe(
      JSON.stringify([expected.items, expected.head, expected.running, expected.turnId]),
    );
  }
});

describe("live head boundary", () => {
  test("reads the rendered rows once per update instead of scanning them for each message", () => {
    const messages: any[] = [{ id: "u", type: "user", text: "go", time: { created: 1 } }];
    messages.push({
      id: "a_live",
      type: "assistant",
      agent: "build",
      model: MODEL,
      content: [{ type: "text", text: "streaming" }],
      time: { created: 2 },
      finish: "stop",
    });
    for (let index = 0; index < 40; index++) {
      messages.push({
        id: "a_empty_" + index,
        type: "assistant",
        agent: "build",
        model: MODEL,
        content: [],
        time: { created: 3 + index },
        finish: "stop",
      });
    }
    const stream = createChatStream("ses_head_boundary");
    const firstSnapshot = stream.update(messages);
    const rowCount = firstSnapshot.items.length + firstSnapshot.head.length;
    expect(rowCount).toBeGreaterThan(1);
    const before = liveHeadWork.rowReads;
    const next = messages.slice();
    next[1] = { ...next[1], content: [{ type: "text", text: "streaming more" }] };
    const snapshot = stream.update(next);
    const nextRows = snapshot.items.length + snapshot.head.length;
    expect(liveHeadWork.rowReads - before).toBeLessThanOrEqual(nextRows);
    expect(liveHeadWork.rowReads - before).toBeGreaterThan(0);
  });
});

// OpenCode 2.6.0 delivers an automation's prompt as a synthetic message (`metadata.source: "automation"`); it must
// render as the user-type automation prompt did before, labeled, and the pool recovery wake as its compact notice.
test("a synthetic automation wake renders as the automation prompt it replaced", () => {
  const render = (type: "user" | "synthetic", name: string, text: string) => {
    const metadata = { source: "automation", automation: { id: "aut_1", name, run: 1 } };
    const wake: any = { id: "msg_aut_1_1", type, text, metadata, time: { created: 101 } };
    const reply: any = { id: "m2", type: "assistant", agent: "build", model: MODEL, content: [{ type: "text", text: "done" }], time: { created: 110 }, finish: "stop" };
    const actual = createChatStream("ses_wake").update([wake, reply]);
    const expected = createOracle("ses_wake").update([wake, reply]);
    expect(JSON.stringify(part(actual))).toBe(JSON.stringify(part(expected)));
    return part(actual);
  };
  const nightly = render("synthetic", "Nightly", "Check the build");
  expect(nightly).toEqual(render("user", "Nightly", "Check the build"));
  expect(nightly.items).toContain('"automationLabel":"Automation: Nightly"');
  const recovery = render("synthetic", POOL_RESUME_NAME, POOL_RESUME_PROMPT);
  expect(recovery).toEqual(render("user", POOL_RESUME_NAME, POOL_RESUME_PROMPT));
  expect(recovery.items).toContain('"message":"Automatic Claude quota recovery"');
});
