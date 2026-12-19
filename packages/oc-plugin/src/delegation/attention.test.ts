import { beforeEach, expect, mock, test } from "bun:test";
import type { SessionInboxInfo, SessionInfo, FormInfo } from "@opencode/client";
import { memoryContext } from "../runtime/fixtures/storage.js";
import { makeClient } from "../runtime/own-service.js";
import { isRecord, recordOrEmpty, string } from "./values.js";
import type { Edge } from "./state.js";
import { testEdge } from "./fixture-state.js";

// A bare `subagent_status(` calls nothing: the tool is a Code Mode tool, so a notice must name
// `tools.delegation.subagent_status` or the direct fallback `delegation_subagent_status`.
const bareStatusCall = /(?<![._\w])subagent_status\(/;
const data = new Map<string, unknown>();
const scans: string[] = [];
const writes: string[] = [];
const inbox: {
  id: string;
  type: "synthetic";
  payload: { text?: string; metadata: Record<string, unknown> };
}[] = [];
const admissions: {
  id: string;
  indexed: boolean;
  receipt: unknown;
  resume?: boolean;
  state: unknown;
}[] = [];
const steers: string[] = [];
const consumedSynthetic = new Set<string>();
function testSession(id: string, title: string, parentID?: string): SessionInfo {
  return {
    id,
    title,
    parentID,
    projectID: "project",
    location: { directory: "/attention" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 1 },
  };
}
const sessions = new Map<string, SessionInfo>();
const forms = new Map<string, Omit<FormInfo, "sessionID">[]>();
const faults = {
  synthetic: false,
  syntheticAck: false,
  inboxList: false,
  remove: false,
  failSet: "",
  permissionList: false,
  permissionError: undefined as unknown,
  edgeScan: false,
};
let formHook: ((sessionID: string) => Promise<void>) | undefined;
let latency = 0;

/** A slow native list that honors cancellation, as the real client's fetch does. */
function listLatency(signal?: AbortSignal) {
  if (latency === 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, latency);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}
let setHook: ((key: string, value: unknown) => Promise<void>) | undefined;

const base = memoryContext(data);
const storage = {
  get: base.storage.get,
  set: async (key: string, value: unknown) => {
    if (key === faults.failSet) {
      faults.failSet = "";
      throw new Error("Injected set failure");
    }
    const status = recordOrEmpty(value).status;
    writes.push(`set ${key}${typeof status === "string" ? ` ${status}` : ""}`);
    data.set(key, structuredClone(value));
    await setHook?.(key, value);
  },
  remove: async (key: string) => {
    writes.push(`remove ${key}`);
    data.delete(key);
  },
  scan: async ({
    prefix,
    after,
    limit = 100,
  }: {
    prefix: string;
    after?: string;
    limit?: number;
  }) => {
    scans.push(prefix);
    if (prefix === "delegation/edge/" && faults.edgeScan)
      throw new Error("Injected edge scan failure");
    return base.storage.scan({ prefix, after, limit });
  },
};
const ctx = { ...base, storage };

const client = {
  permission: {
    list: async () => {
      if (faults.permissionList)
        throw faults.permissionError ?? new Error("Injected permission list failure");
      return [];
    },
  },
  session: {
    get: async ({ sessionID }: { sessionID: string }) =>
      sessions.get(sessionID) ?? testSession(sessionID, "Session"),
    // Without a parent the native catalog lists every session: the live walk reads it flat.
    list: async (
      { parentID, archived }: { parentID?: string | null; archived?: boolean } = {},
      options?: { signal?: AbortSignal },
    ) => {
      await listLatency(options?.signal);
      return {
        data: archived
          ? []
          : [...sessions.values()].filter(
              (session) => parentID === undefined || session.parentID === parentID,
            ),
        cursor: { next: null },
      };
    },
    form: {
      list: async ({ sessionID }: { sessionID: string }) => {
        const snapshot = (forms.get(sessionID) ?? []).map(({ id, title, metadata, fields }) => ({
          id,
          title,
          metadata,
          fields,
          sessionID,
        }));
        await formHook?.(sessionID);
        return snapshot;
      },
    },
    synthetic: async (input: {
      id: string;
      metadata: Record<string, unknown>;
      text?: string;
      resume?: boolean;
    }) => {
      admissions.push({
        id: input.id,
        indexed: data.has(`delegation/input-outstanding/parent/peer/child/${input.id}`),
        receipt: recordOrEmpty(data.get(`delegation/input-notice/parent/peer/child/${input.id}`))
          .status,
        state: input.metadata.state,
        resume: input.resume,
      });
      if (faults.synthetic) {
        faults.synthetic = false;
        throw new Error("Injected synthetic failure");
      }
      inbox.push({
        id: input.id,
        type: "synthetic",
        payload: { text: input.text, metadata: input.metadata },
      });
      if (faults.syntheticAck) {
        faults.syntheticAck = false;
        throw new Error("Injected uncertain native acknowledgment");
      }
    },
    inbox: {
      list: async () => {
        if (faults.inboxList) {
          faults.inboxList = false;
          throw new Error("Injected inbox list failure");
        }
        return [...inbox];
      },
      cancel: async ({ inboxID }: { inboxID: string }) => {
        if (faults.remove) {
          faults.remove = false;
          throw new Error("Injected DELETE failure");
        }
        const index = inbox.findIndex((item) => item.id === inboxID);
        if (index !== -1) inbox.splice(index, 1);
      },
      // The inbox is only read and cancelled: any steer is a regression.
      update: async ({ inboxID }: { inboxID: string }) => void steers.push(inboxID),
    },
    message: {
      get: async ({ messageID }: { messageID: string }) => {
        if (consumedSynthetic.has(messageID)) return { type: "synthetic" };
        throw Object.assign(new Error("missing"), { _tag: "MessageNotFoundError" });
      },
    },
  },
};
await mock.module("./service.js", () => ({
  ownService: async () => client,
  meetsMinimum: () => true,
}));
const { attentionText, deliverAttention, isAttentionNotice, observeAttention } =
  await import("./attention.js");
const { attentionOverflow } = await import("./attention-overflow.js");
const { enqueueAnswerCleanup, retireAnsweredQuestion, retireAttention, retryPendingAnswerCleanup } =
  await import("./attention-notices.js");
const { pendingAttention, questionIdentity } = await import("./attention-wire.js");
const { observedQuestionTarget } = await import("./question-targets.js");

beforeEach(() => {
  data.clear();
  data.set("delegation/host-id", "peer");
  scans.length = 0;
  writes.length = 0;
  inbox.length = 0;
  admissions.length = 0;
  steers.length = 0;
  consumedSynthetic.clear();
  sessions.clear();
  forms.clear();
  faults.synthetic = false;
  faults.syntheticAck = false;
  faults.inboxList = false;
  faults.remove = false;
  faults.failSet = "";
  faults.permissionList = false;
  faults.permissionError = undefined;
  faults.edgeScan = false;
  formHook = undefined;
  latency = 0;
  setHook = undefined;
});

const request = {
  kind: "question" as const,
  hostID: "host",
  sessionID: "ses",
  requestID: "frm",
  title: "Choose a region",
  sessionTitle: "Deployment worker",
  humanOnly: false,
  fields: [
    {
      key: "q0",
      type: "multiselect",
      title: "Which region?",
      options: [{ value: "north", label: "North", description: "Northern region" }],
    },
  ],
};

test("question detail preserves reply keys and options within a per-request bound", () => {
  expect(pendingAttention([request])).toEqual([request]);
  const malformed = pendingAttention([
    {
      ...request,
      fields: [null, [], "bad", { key: "q0", type: "string", options: [null, "bad"] }],
    },
  ])[0];
  expect(malformed?.fields).toEqual([{ key: "q0", type: "string", options: [] }]);
  expect(malformed?.detailsTruncated).toBe(true);
  const oversized = pendingAttention([
    {
      ...request,
      fields: Array.from({ length: 100 }, (_, index) => ({
        key: `q${index}`,
        type: "string",
        title: "t".repeat(5_000),
        description: "d".repeat(5_000),
        options: Array.from({ length: 100 }, () => ({
          value: "v".repeat(200),
          label: "l".repeat(5_000),
          description: "d".repeat(5_000),
        })),
      })),
    },
  ]);
  expect(Buffer.byteLength(JSON.stringify(oversized[0]?.fields))).toBeLessThanOrEqual(8_192);
  expect(oversized[0]?.fields?.[0]?.key).toBe("q0");
  expect(oversized[0]?.detailsTruncated).toBe(true);
});

test("the detail budget is UTF-8 JSON bytes, not UTF-16 length", () => {
  const wide = pendingAttention([
    {
      ...request,
      fields: Array.from({ length: 6 }, (_, index) => ({
        key: `q${index}`,
        type: "string",
        title: "界".repeat(1_024),
      })),
    },
  ])[0];
  expect(Buffer.byteLength(JSON.stringify(wide?.fields))).toBeLessThanOrEqual(8_192);
  expect(wide?.fields?.length).toBeLessThan(6);
  expect(wide?.detailsTruncated).toBe(true);
});

const field = { key: "q0", type: "string", options: [{ value: "a", label: "A" }] };
const flagged = (fields: unknown[]) => pendingAttention([{ ...request, fields }])[0];

test("reply identities are omitted rather than shortened, and every omission is flagged", () => {
  const longKey = flagged([
    { ...field, key: "k".repeat(200) },
    { ...field, key: "q1" },
  ]);
  expect(longKey?.fields?.map((item) => item.key)).toEqual(["q1"]);
  expect(longKey?.detailsTruncated).toBe(true);

  const longType = flagged([{ ...field, type: "t".repeat(64) }]);
  expect(longType?.fields).toEqual([]);
  expect(longType?.detailsTruncated).toBe(true);

  const longValue = flagged([
    {
      ...field,
      options: [
        { value: "v".repeat(300), label: "Long" },
        { value: "b", label: "B" },
      ],
    },
  ]);
  expect(longValue?.fields?.[0]?.options).toEqual([{ value: "b", label: "B" }]);
  expect(longValue?.detailsTruncated).toBe(true);
});

test("field and option counts are bounded and flagged", () => {
  const manyFields = flagged(Array.from({ length: 17 }, (_, i) => ({ ...field, key: `q${i}` })));
  expect(manyFields?.fields).toHaveLength(16);
  expect(manyFields?.detailsTruncated).toBe(true);

  const manyOptions = flagged([
    { ...field, options: Array.from({ length: 25 }, (_, i) => ({ value: `o${i}`, label: "L" })) },
  ]);
  expect(manyOptions?.fields?.[0]?.options).toHaveLength(24);
  expect(manyOptions?.detailsTruncated).toBe(true);
});

test("display text is clipped without splitting a character, and the bytes stay bounded", () => {
  const longLabel = flagged([
    { ...field, options: [{ value: "a", label: `a${"😀".repeat(200)}` }] },
  ]);
  const label = longLabel?.fields?.[0]?.options?.[0]?.label ?? "";
  expect(label.length).toBeLessThanOrEqual(256);
  // A lone surrogate is the only code point in the surrogate category.
  expect(/\p{Cs}/u.test(label)).toBe(false);
  expect(longLabel?.detailsTruncated).toBe(true);

  const byteBound = flagged(
    Array.from({ length: 4 }, (_item, i) => ({
      key: `q${i}`,
      type: "multiselect",
      options: Array.from({ length: 24 }, (_option, o) => ({
        value: `o${o}`,
        label: "l".repeat(256),
        description: "d".repeat(512),
      })),
    })),
  );
  expect(byteBound?.detailsTruncated).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(byteBound?.fields))).toBeLessThanOrEqual(8_192);
});

test("the truncation claim survives re-bounding and a peer's own claim", () => {
  const once = pendingAttention([
    {
      ...request,
      fields: Array.from({ length: 20 }, (_, i) => ({ key: `q${i}`, type: "string" })),
    },
  ]);
  expect(once[0]?.detailsTruncated).toBe(true);
  expect(pendingAttention(once)).toEqual(once);
  expect(pendingAttention([{ ...request, detailsTruncated: true }])[0]?.detailsTruncated).toBe(
    true,
  );
  expect(pendingAttention([{ ...request, detailsTruncated: "yes" }])[0]).toEqual(request);
});

function synthetic(metadata: Record<string, string>): SessionInboxInfo {
  return {
    id: "msg_notice",
    sessionID: "parent",
    time: { created: 1 },
    delivery: "queue",
    type: "synthetic",
    payload: { text: "Open this subagent", metadata },
  };
}

test("only delegated input notices are recognized, so mirrored inbox rows never hold settlement", () => {
  const notice = { source: "subagent", hostID: "peer", state: "question-required" };
  expect(isAttentionNotice(synthetic(notice))).toBe(true);
  expect(isAttentionNotice(synthetic({ ...notice, state: "input-overflow" }))).toBe(true);
  expect(isAttentionNotice(synthetic({ ...notice, state: "completed" }))).toBe(false);
  expect(isAttentionNotice(synthetic({ ...notice, source: "shell" }))).toBe(false);
  const { hostID: _hostID, ...local } = notice;
  expect(isAttentionNotice(synthetic(local))).toBe(false);
  expect(
    isAttentionNotice({
      id: "msg_user",
      sessionID: "parent",
      time: { created: 1 },
      delivery: "queue",
      type: "user",
      payload: { text: "" },
    }),
  ).toBe(false);
});

test("nested reply guidance addresses the delegated root and keeps human-only decisions separate", () => {
  const edge = testEdge({ sessionID: "ses_root" });
  const question = {
    kind: "question" as const,
    hostID: "host_leaf",
    sessionID: "ses_leaf",
    requestID: "frm_choice",
    title: "Which region?",
    sessionTitle: "Deploy worker",
    humanOnly: false,
    fields: [{ key: "q0", type: "multiselect", options: [{ value: "north", label: "North" }] }],
  };
  const text = attentionText(edge, question);
  for (const expected of [
    "ses_leaf",
    "Deploy worker",
    "frm_choice",
    "Which region?",
    "North",
    '"sessionID":"ses_root"',
    '"requestSessionID":"ses_leaf"',
    '"q0":[',
  ])
    expect(text).toContain(expected);
  expect(attentionText(edge, { ...question, humanOnly: true })).toContain("Escalate");
  expect(attentionText(edge, { ...question, humanOnly: true })).not.toContain("subagent_send(");
});

test("an unknown authority escalates, and truncated detail offers no partial answer template", () => {
  const local = testEdge({ sessionID: "ses_root" });
  const question = {
    kind: "question" as const,
    hostID: "host_leaf",
    sessionID: "ses_leaf",
    requestID: "frm_choice",
    title: "Which region?",
    fields: [{ key: "q0", type: "string" }],
  };
  const unknown = attentionText(local, question);
  expect(unknown).toContain("human-only");
  expect(unknown).not.toContain("subagent_send(");
  expect(attentionText(local, { ...question, humanOnly: false })).toContain("subagent_send(");

  const truncated = attentionText(local, {
    ...question,
    humanOnly: false,
    detailsTruncated: true,
  });
  expect(truncated).toContain(
    'tools.delegation.subagent_status({"sessionID":"ses_root","formID":"frm_choice","requestSessionID":"ses_leaf"}) inside execute, or delegation_subagent_status as a direct tool when execute is unavailable',
  );
  expect(truncated).not.toMatch(bareStatusCall);
  expect(truncated).toContain("truncated");
  expect(truncated).not.toContain("subagent_send(");
  expect(truncated).not.toContain('"answer"');
  expect(truncated).toContain("Retain requestSessionID from the complete form");
  const localTruncated = attentionText(local, {
    ...question,
    humanOnly: false,
    detailsTruncated: true,
  });
  expect(localTruncated).toContain(
    'tools.delegation.subagent_status({"sessionID":"ses_root","formID":"frm_choice","requestSessionID":"ses_leaf"}) inside execute',
  );
  expect(localTruncated).not.toMatch(bareStatusCall);
  const { fields: _fields, ...bare } = question;
  expect(attentionText(local, { ...bare, humanOnly: false })).not.toContain("subagent_send(");

  const human = attentionText(local, { ...question, humanOnly: true, detailsTruncated: true });
  expect(human).toContain("tools.delegation.subagent_status(");
  expect(human).toContain("delegation_subagent_status as a direct tool");
  expect(human).not.toMatch(bareStatusCall);
  expect(human).not.toContain("subagent_send(");
  expect(
    attentionText(local, {
      kind: "permission",
      hostID: "host_leaf",
      sessionID: "ses_leaf",
      requestID: "per_1",
      title: "Run",
      detailsTruncated: true,
    }),
  ).toContain("truncated");
});

const ROOT = "ses_root";
const control = new AbortController();

function form(id: string): Omit<FormInfo, "sessionID"> {
  return {
    id,
    title: "Pick",
    fields: [{ key: "q0", type: "string" }],
    metadata: { kind: "question" },
  };
}

function incomplete(on: boolean) {
  if (!on) {
    sessions.delete("unreadable");
    formHook = undefined;
    return;
  }
  sessions.set(ROOT, testSession(ROOT, "Root"));
  sessions.set("unreadable", testSession("unreadable", "Child", ROOT));
  formHook = async (sessionID) => {
    if (sessionID === "unreadable") throw new Error("Form list unavailable");
  };
}

const service = makeClient({ url: "http://127.0.0.1:1" });
const observer = {
  ...service,
  permission: { ...service.permission, list: client.permission.list },
  session: {
    ...service.session,
    get: client.session.get,
    list: client.session.list,
    form: { ...service.session.form, list: client.session.form.list },
  },
};

function observe() {
  return observeAttention(ctx, observer, ROOT, control.signal);
}

const targetKeys = () => [...data.keys()].filter((key) => key.startsWith("delegation/question-t"));

test("question routes are one bounded record per root, replaced atomically", async () => {
  forms.set(
    ROOT,
    Array.from({ length: 300 }, (_, index) => form(`frm_${index}`)),
  );
  const first = await observe();
  expect(first.pendingInput).toHaveLength(128);
  expect(first.attentionComplete).toBe(false);
  expect(targetKeys()).toHaveLength(1);
  const peer = string(data.get("delegation/host-id"), "hostID");
  expect(await observedQuestionTarget(ctx, ROOT, "frm_0")).toEqual({
    hostID: peer,
    sessionID: ROOT,
  });
  expect(await observedQuestionTarget(ctx, ROOT, "frm_200")).toBeUndefined();

  incomplete(true);
  forms.set(
    ROOT,
    Array.from({ length: 100 }, (_, index) => form(`new_${index}`)),
  );
  expect((await observe()).attentionComplete).toBe(false);
  expect(targetKeys()).toHaveLength(1);
  const record = recordOrEmpty(data.get(targetKeys()[0]));
  if (!Array.isArray(record.targets)) throw new Error("Expected question targets");
  expect(record.targets.length).toBeLessThanOrEqual(128);
  expect(await observedQuestionTarget(ctx, ROOT, "new_99")).toBeDefined();
  expect(await observedQuestionTarget(ctx, ROOT, "frm_127")).toBeDefined();
  expect(await observedQuestionTarget(ctx, ROOT, "frm_0")).toBeUndefined();
});

test("an incomplete observation keeps prior routes and a complete one prunes settled forms", async () => {
  forms.set(ROOT, [form("F1")]);
  expect((await observe()).attentionComplete).toBe(true);
  expect(await observedQuestionTarget(ctx, ROOT, "F1")).toBeDefined();

  incomplete(true);
  forms.set(ROOT, [form("F2")]);
  expect((await observe()).attentionComplete).toBe(false);
  expect(await observedQuestionTarget(ctx, ROOT, "F1")).toBeDefined();
  expect(await observedQuestionTarget(ctx, ROOT, "F2")).toBeDefined();

  incomplete(false);
  expect((await observe()).attentionComplete).toBe(true);
  expect(await observedQuestionTarget(ctx, ROOT, "F1")).toBeUndefined();
  expect(await observedQuestionTarget(ctx, ROOT, "F2")).toBeDefined();
  forms.set(ROOT, []);
  await observe();
  expect(targetKeys()).toEqual([`delegation/question-targets/${ROOT}`]);
  expect(data.get(targetKeys()[0])).toEqual({ generation: expect.any(Number), targets: [] });
});

test("an ambiguous route stays ambiguous until a complete observation resolves it", async () => {
  sessions.set(ROOT, testSession(ROOT, "Root"));
  sessions.set("ses_child", testSession("ses_child", "Child", ROOT));
  forms.set(ROOT, [form("F")]);
  forms.set("ses_child", [form("F")]);
  await observe();
  await expect(observedQuestionTarget(ctx, ROOT, "F")).rejects.toThrow("ambiguous");

  incomplete(true);
  sessions.delete("ses_child");
  await observe();
  await expect(observedQuestionTarget(ctx, ROOT, "F")).rejects.toThrow("ambiguous");

  incomplete(false);
  await observe();
  expect(await observedQuestionTarget(ctx, ROOT, "F")).toMatchObject({ sessionID: ROOT });
});

/** Blocks the next observation of ROOT inside its form read, so a newer one can overtake it. */
function holdNextObservation() {
  const reached = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  let armed = true;
  formHook = async (sessionID) => {
    if (!armed || sessionID !== ROOT) return;
    armed = false;
    reached.resolve();
    await gate.promise;
  };
  return { reached: reached.promise, release: () => gate.resolve() };
}

/** More roots than any bounded in-memory bookkeeping could keep. */
async function observeOtherRoots(count: number) {
  for (let index = 0; index < count; index++)
    await observeAttention(ctx, observer, `ses_other_${index}`, control.signal);
}

test("an older overlapping observation cannot overwrite a newer one", async () => {
  forms.set(ROOT, [form("frm_old")]);
  const hold = holdNextObservation();
  const older = observe();
  await hold.reached;
  forms.set(ROOT, [form("frm_new")]);
  expect((await observe()).attentionComplete).toBe(true);
  hold.release();
  expect((await older).pendingInput.map((item) => item.requestID)).toEqual(["frm_old"]);
  expect(await observedQuestionTarget(ctx, ROOT, "frm_new")).toBeDefined();
  expect(await observedQuestionTarget(ctx, ROOT, "frm_old")).toBeUndefined();
});

for (const newer of ["empty", "unchanged"] as const) {
  test(`the ordering outlives a newer ${newer} observation and any amount of other activity`, async () => {
    forms.set(ROOT, newer === "empty" ? [form("frm_prior")] : [form("frm_same")]);
    await observe();
    forms.set(ROOT, [form("frm_stale")]);
    const hold = holdNextObservation();
    const older = observe();
    await hold.reached;
    forms.set(ROOT, newer === "empty" ? [] : [form("frm_same")]);
    expect((await observe()).attentionComplete).toBe(true);
    await observeOtherRoots(1_100);
    hold.release();
    await older;
    expect(await observedQuestionTarget(ctx, ROOT, "frm_stale")).toBeUndefined();
    expect(Boolean(await observedQuestionTarget(ctx, ROOT, "frm_same"))).toBe(
      newer === "unchanged",
    );
  });
}

function edgeFixture(overrides: Partial<Edge> = {}): Edge {
  const edge = testEdge(overrides);
  data.set(`delegation/edge/${edge.operationID}`, edge);
  data.set(
    `delegation/current/${edge.parentSessionID}/${string(data.get("delegation/host-id"), "hostID")}/${edge.sessionID}`,
    edge.operationID,
  );
  return edge;
}

const pending = {
  kind: "question" as const,
  hostID: "peer",
  sessionID: "child",
  requestID: "frm_1",
  title: "Pick",
  humanOnly: false,
  fields: [{ key: "q0", type: "string" }],
};
const snapshot = (pendingInput: unknown[], attentionComplete = true) => ({
  terminal: false,
  pendingInput,
  attentionComplete,
  session: { title: "Worker" },
});
const historical = () => {
  for (let index = 0; index < 300; index++)
    data.set(`delegation/input-notice/parent/peer/child/msg_old${index}`, {
      parentSessionID: "parent",
      noticeID: `msg_old${index}`,
      requestID: `old_${index}`,
      status: "resolved",
    });
};
const receipts = () => scans.filter((prefix) => prefix.startsWith("delegation/input-notice/"));

async function admit(edge: Edge) {
  await deliverAttention(ctx, edge, snapshot([pending]));
  const id = admissions.at(-1)!.id;
  return {
    id,
    index: `delegation/input-outstanding/parent/peer/child/${id}`,
    receipt: `delegation/input-notice/parent/peer/child/${id}`,
  };
}

test("delivering inputs never reads the edge history to check the edge is current", async () => {
  const edge = edgeFixture();
  for (let index = 0; index < 250; index++)
    edgeFixture({
      operationID: `history-${index}`,
      sessionID: `history-${index}`,
      createdAt: index + 2,
    });
  scans.length = 0;
  await deliverAttention(
    ctx,
    edge,
    snapshot(
      ["frm_1", "frm_2", "frm_3"].map((requestID) => Object.assign({}, pending, { requestID })),
    ),
  );
  expect(admissions).toHaveLength(3);
  expect(scans.filter((prefix) => prefix.startsWith("delegation/edge/"))).toEqual([]);
  expect(scans.filter((prefix) => prefix.startsWith("delegation/current/"))).toEqual([]);
  edgeFixture({ operationID: "newer", createdAt: 1_000 });
  const before = admissions.length;
  await deliverAttention(ctx, edge, snapshot([{ ...pending, requestID: "frm_4" }]));
  expect(admissions).toHaveLength(before);
});

test("an outstanding entry exists before admission, so an uncertain write is retried", async () => {
  const edge = edgeFixture();
  faults.synthetic = true;
  await expect(deliverAttention(ctx, edge, snapshot([pending]))).rejects.toThrow("Injected");
  const first = admissions[0];
  expect(first.indexed).toBe(true);
  expect(first.receipt).toBe("pending");
  const index = `delegation/input-outstanding/parent/peer/child/${first.id}`;
  expect(data.get(index)).toEqual({
    parentSessionID: "parent",
    sessionID: "child",
    noticeID: first.id,
    kind: "question",
    requestHostID: "peer",
    requestSessionID: "child",
    requestID: "frm_1",
  });
  expect(inbox).toHaveLength(0);

  await deliverAttention(ctx, edge, snapshot([pending]));
  expect(admissions.map((item) => item.id)).toEqual([first.id, first.id]);
  expect(inbox.map((item) => item.id)).toEqual([first.id]);
  expect(data.has(index)).toBe(true);
  expect(data.get(`delegation/input-notice/parent/peer/child/${first.id}`)).toMatchObject({
    status: "admitted",
  });
});

test("a complete snapshot retires through the outstanding index, never historical receipts", async () => {
  const edge = edgeFixture();
  const notice = await admit(edge);
  historical();
  scans.length = 0;

  await deliverAttention(ctx, edge, snapshot([], false));
  expect(inbox.map((item) => item.id)).toEqual([notice.id]);

  faults.remove = true;
  await expect(deliverAttention(ctx, edge, snapshot([]))).rejects.toThrow("Injected DELETE");
  expect(data.has(notice.index)).toBe(true);
  expect(data.get(notice.receipt)).toMatchObject({ status: "admitted" });

  writes.length = 0;
  await deliverAttention(ctx, edge, snapshot([]));
  expect(inbox).toHaveLength(0);
  expect(data.get(notice.receipt)).toMatchObject({ status: "resolved" });
  expect(data.has(notice.index)).toBe(false);
  expect(writes.indexOf(`set ${notice.receipt} resolved`)).toBeGreaterThanOrEqual(0);
  expect(writes.indexOf(`remove ${notice.index}`)).toBeGreaterThan(
    writes.indexOf(`set ${notice.receipt} resolved`),
  );
  expect(receipts()).toEqual([]);
  const count = admissions.length;
  await deliverAttention(ctx, edge, snapshot([pending]));
  expect(admissions).toHaveLength(count);
  expect(inbox).toHaveLength(0);
});

test("answered cleanup uses the index and never drops its durable queue before it succeeds", async () => {
  const edge = edgeFixture();
  const notice = await admit(edge);
  historical();
  scans.length = 0;
  const queue = "delegation/answer-cleanup/parent/peer/child/frm_1";

  faults.inboxList = true;
  await expect(retireAnsweredQuestion(ctx, "parent", identity(pending))).rejects.toThrow(
    "Injected",
  );
  expect(data.get(queue)).toEqual(identity(pending));
  expect(data.get("delegation/answered-question/parent/peer/child/frm_1")).toBe(true);
  expect(data.has(notice.index)).toBe(true);

  faults.remove = true;
  await expect(retryPendingAnswerCleanup(ctx, "parent")).rejects.toThrow("Injected DELETE");
  expect(data.has(queue)).toBe(true);
  expect(inbox).toHaveLength(1);

  await retryPendingAnswerCleanup(ctx, "parent");
  expect(inbox).toHaveLength(0);
  expect(data.get(notice.receipt)).toMatchObject({ status: "resolved" });
  expect(data.has(notice.index)).toBe(false);
  expect(data.has(queue)).toBe(false);
  expect(receipts()).toEqual([]);
});

test("answer cleanup intent is durable even when the caller is already cancelled", async () => {
  const owner = (formID: string) => identity({ ...pending, requestID: formID });
  await enqueueAnswerCleanup(ctx, "parent", owner("frm_9"));
  expect(data.get("delegation/answer-cleanup/parent/peer/child/frm_9")).toEqual(owner("frm_9"));
  expect(data.get("delegation/answered-question/parent/peer/child/frm_9")).toBe(true);

  await expect(
    retireAnsweredQuestion(
      ctx,
      "parent",
      owner("frm_8"),
      AbortSignal.abort(new Error("caller left")),
    ),
  ).rejects.toThrow("caller left");
  expect(data.get("delegation/answer-cleanup/parent/peer/child/frm_8")).toEqual(owner("frm_8"));
  expect(data.get("delegation/answered-question/parent/peer/child/frm_8")).toBe(true);
  await retryPendingAnswerCleanup(ctx, "parent");
  expect(data.has("delegation/answer-cleanup/parent/peer/child/frm_8")).toBe(false);
  expect(data.has("delegation/answer-cleanup/parent/peer/child/frm_9")).toBe(false);
});

test("a queued cleanup completes the answered marker before it can drop its queue", async () => {
  const edge = edgeFixture();
  const queue = "delegation/answer-cleanup/parent/peer/child/frm_1";
  const marker = "delegation/answered-question/parent/peer/child/frm_1";
  // The queue entry landed but the marker write failed: the queue alone must heal it.
  faults.failSet = marker;
  await expect(enqueueAnswerCleanup(ctx, "parent", identity(pending))).rejects.toThrow(
    "Injected set",
  );
  expect(data.has(queue)).toBe(true);
  expect(data.has(marker)).toBe(false);

  await retryPendingAnswerCleanup(ctx, "parent");
  expect(data.get(marker)).toBe(true);
  expect(data.has(queue)).toBe(false);
  await deliverAttention(ctx, edge, snapshot([pending]));
  expect(admissions).toHaveLength(0);
  expect(inbox).toHaveLength(0);

  faults.failSet = "delegation/answered-question/parent/peer/child/frm_2";
  await expect(
    retireAnsweredQuestion(ctx, "parent", identity({ ...pending, requestID: "frm_2" })),
  ).rejects.toThrow("Injected set");
  expect(data.has("delegation/answer-cleanup/parent/peer/child/frm_2")).toBe(true);
  await retryPendingAnswerCleanup(ctx, "parent");
  expect(data.get("delegation/answered-question/parent/peer/child/frm_2")).toBe(true);
  expect(data.has("delegation/answer-cleanup/parent/peer/child/frm_2")).toBe(false);
});

test("archive retires local notices from the index and ignores retired peer rows", async () => {
  const edge = edgeFixture();
  const notice = await admit(edge);
  const other = {
    parentSessionID: "other",
    sessionID: "child",
    noticeID: "msg_other",
    requestID: "frm_other",
  };
  const otherKey = "delegation/input-outstanding/other/peer/child/msg_other";
  data.set(otherKey, other);
  const remoteKey = "delegation/input-outstanding/parent/foreign/child/msg_remote";
  const remoteOwnerKey = "delegation/input-outstanding/parent/peer/child/msg_remote_owner";
  const remoteOwner = { ...other, requestHostID: "foreign", requestSessionID: "old-child" };
  data.set(remoteKey, other);
  data.set(remoteOwnerKey, remoteOwner);
  const remoteReply = {
    formID: "frm_old",
    requestHostID: "foreign",
    requestSessionID: "old-child",
  };
  const remoteReplyKey = "delegation/answer-cleanup/parent/foreign/old-child/frm_old";
  data.set(remoteReplyKey, remoteReply);
  historical();
  scans.length = 0;

  faults.remove = true;
  await expect(retireAttention(ctx, new Set(["parent"]))).rejects.toThrow("Injected DELETE");
  expect(data.has(notice.index)).toBe(true);
  expect(data.get(notice.receipt)).toMatchObject({ status: "admitted" });

  expect(await retireAttention(ctx, new Set(["parent"]))).toEqual([notice.id]);
  expect(inbox).toHaveLength(0);
  expect(data.get(notice.receipt)).toMatchObject({ status: "cancelled" });
  expect(data.has(notice.index)).toBe(false);
  expect(data.get(otherKey)).toEqual(other);
  expect(data.get(remoteKey)).toEqual(other);
  expect(data.get(remoteOwnerKey)).toEqual(remoteOwner);
  await retryPendingAnswerCleanup(ctx, "parent");
  expect(data.get(remoteReplyKey)).toEqual(remoteReply);
  expect(receipts()).toEqual([]);
  expect(await retireAttention(ctx, new Set(["parent"]))).toEqual([]);
});

const identity = (input: typeof pending) => ({
  formID: input.requestID,
  requestHostID: input.hostID,
  requestSessionID: input.sessionID,
});
const activeKeys = () =>
  [...data.keys()].filter((key) => key.startsWith("delegation/input-outstanding/"));

for (const humanOnly of [false, true]) {
  test(`answer cleanup preserves another child's same-ID question (humanOnly=${humanOnly})`, async () => {
    const a = edgeFixture();
    const b = edgeFixture({ sessionID: "child_b", operationID: "b" });
    const other = { ...pending, sessionID: "child_b", humanOnly };
    await deliverAttention(ctx, a, snapshot([pending]));
    await deliverAttention(ctx, b, snapshot([other]));
    const aNotices = inbox
      .filter((row) => row.payload.metadata.requestSessionID === "child")
      .map((row) => row.id);
    const bNotice = inbox.find((row) => row.payload.metadata.requestSessionID === "child_b")!.id;
    // Neither a permission nor unrelated synthetic content with a matching ID is a question notice.
    inbox.push({
      id: "msg_unrelated",
      type: "synthetic",
      payload: { metadata: { requestID: pending.requestID } },
    });
    await deliverAttention(ctx, a, snapshot([{ ...pending, kind: "permission" }], false));
    const permission = inbox.find(
      (row) => row.payload.metadata.state === "permission-required",
    )!.id;

    await retireAnsweredQuestion(ctx, "parent", identity(pending));
    expect(aNotices).toHaveLength(1);
    expect(inbox.map((row) => row.id).sort()).toEqual(
      [bNotice, permission, "msg_unrelated"].sort(),
    );
    expect(activeKeys()).toHaveLength(2);
    for (const receiptKey of [...data.keys()].filter((storageKey) =>
      storageKey.startsWith("delegation/input-notice/"),
    )) {
      const receipt = recordOrEmpty(data.get(receiptKey));
      expect(receipt.status).toBe(
        aNotices.includes(string(receipt.noticeID, "noticeID")) ? "resolved" : "admitted",
      );
    }
    const count = admissions.length;
    await deliverAttention(ctx, a, snapshot([pending], false));
    await deliverAttention(ctx, b, snapshot([other], false));
    expect(admissions).toHaveLength(count);
    expect(inbox.some((row) => row.id === bNotice)).toBe(true);
    expect(receipts()).toEqual([]);
  });
}

test("owner identities accept extra receipt fields but never incomplete or clipped strings", () => {
  expect(questionIdentity({ ...identity(pending), status: "admitted" })).toEqual(identity(pending));
  for (const key of ["formID", "requestHostID", "requestSessionID"]) {
    for (const value of [undefined, "", "x".repeat(129), 1])
      expect(questionIdentity({ ...identity(pending), [key]: value })).toBeUndefined();
  }
});

test("cleanup encodes all three owner components without colliding with another owner", async () => {
  const owner = { formID: "frm/a", requestHostID: "peer/a", requestSessionID: "child/a" };
  await enqueueAnswerCleanup(ctx, "parent", owner);
  expect(data.get("delegation/answer-cleanup/parent/peer%2Fa/child%2Fa/frm%2Fa")).toEqual(owner);
  expect(data.get("delegation/answered-question/parent/peer%2Fa/child%2Fa/frm%2Fa")).toBe(true);
  expect([...data.keys()].filter((key) => key !== "delegation/host-id")).toHaveLength(2);
});

test("a native owner's omitted pending form invalidates its proof rather than retiring its notice", async () => {
  const edge = edgeFixture({ sessionID: ROOT });
  forms.set(ROOT, [form("frm_still_pending")]);
  incomplete(true);
  const first = await observe();
  await deliverAttention(ctx, edge, first);
  const notice = inbox[0].id;
  const owner = { hostID: first.pendingInput[0].hostID, sessionID: ROOT };
  forms.set(ROOT, [
    ...Array.from({ length: 128 }, (_, i) => form(`frm_other_${i}`)),
    form("frm_still_pending"),
  ]);
  const clipped = await observe();
  expect(clipped.attentionComplete).toBe(false);
  expect(clipped.pendingInput).toHaveLength(128);
  expect(clipped.attentionCompleteOwners).not.toContainEqual(owner);
  await deliverAttention(ctx, edge, clipped);
  expect(inbox.some((row) => row.id === notice)).toBe(true);
  expect(activeKeys()).toHaveLength(128);
  expect(clipped.attentionLimited).toBe(true);
  expect(inbox.filter((row) => row.payload.metadata.state === "input-overflow")).toHaveLength(1);
  forms.set(ROOT, []);
  const settled = await observe();
  expect(settled.attentionCompleteOwners).toContainEqual(owner);
  await deliverAttention(ctx, edge, settled);
  expect(activeKeys()).toHaveLength(0);
  expect(inbox).toHaveLength(1);
  incomplete(false);
  await deliverAttention(ctx, edge, await observe());
  expect(inbox).toHaveLength(0);
});

test("owner proof itself is bounded independently of the pending count", async () => {
  sessions.set(ROOT, testSession(ROOT, "Root"));
  for (let i = 0; i < 140; i++) {
    const id = `ses_${i}`;
    sessions.set(id, testSession(id, "Child", ROOT));
  }
  const result = await observe();
  expect(result.pendingInput).toHaveLength(0);
  expect(result.attentionLimited).toBe(false);
  expect(result.attentionComplete).toBe(true);
  expect(result.attentionCompleteOwners).toHaveLength(128);
  expect(new Set(result.attentionCompleteOwners?.map((owner) => JSON.stringify(owner))).size).toBe(
    128,
  );
});

test("finished history beyond the 256-session walk is observed, unfinished work still is not", async () => {
  sessions.set(ROOT, testSession(ROOT, "Root"));
  for (let i = 0; i < 300; i++) {
    const id = `ses_${i}`;
    sessions.set(id, { ...testSession(id, "Child", ROOT), outcome: "succeeded" });
  }
  const finished = await observe();
  expect(finished.attentionComplete).toBe(true);
  expect(finished.nativeSessionIDs).toHaveLength(301);

  for (const session of sessions.values()) if (session.id !== ROOT) delete session.outcome;
  const unfinished = await observe();
  expect(unfinished.attentionComplete).toBe(false);
  expect(unfinished.nativeSessionIDs).toBeUndefined();
});

test("a deep chain of finished sessions with slow native lists is observed within the deadline", async () => {
  sessions.set(ROOT, testSession(ROOT, "Root"));
  let parent = ROOT;
  for (let i = 0; i < 150; i++) {
    const id = `ses_chain_${i}`;
    sessions.set(id, { ...testSession(id, "Child", parent), outcome: "succeeded" });
    parent = id;
  }
  // The exact walk would spend two sequential list calls per parent: 300 x 10 ms > the 2 s view.
  latency = 10;
  const result = await observe();
  expect(result.attentionComplete).toBe(true);
  expect(result.nativeSessionIDs).toHaveLength(151);
});

for (const failure of ["form", "permission"] as const) {
  test(`native owner proof is fresh and requires both lists, independent of ${failure} failure`, async () => {
    const edge = edgeFixture({ sessionID: ROOT });
    forms.set(ROOT, [form("frm_native")]);
    const first = await observe();
    const owner = { hostID: first.pendingInput[0].hostID, sessionID: ROOT };
    expect(first.attentionCompleteOwners).toContainEqual(owner);
    await deliverAttention(ctx, edge, first);
    forms.set(ROOT, []);
    if (failure === "form")
      formHook = async () => {
        throw new Error("Injected form failure");
      };
    if (failure === "permission") faults.permissionList = true;
    const failed = await observe();
    expect(failed.attentionComplete).toBe(false);
    await deliverAttention(ctx, edge, failed);
    expect(failed.attentionCompleteOwners ?? []).not.toContainEqual(owner);
    expect(activeKeys()).toHaveLength(1);
    formHook = undefined;
    faults.permissionList = false;
    faults.edgeScan = false;
    await deliverAttention(ctx, edge, await observe());
    expect(activeKeys()).toHaveLength(0);
    expect(inbox).toHaveLength(0);
  });
}

/** What native raises for a session-scoped pending read once the session's own folder is gone. */
const locationGone = () =>
  Object.assign(new Error("Location not found"), {
    _tag: "LocationNotFoundError",
    location: { directory: "/removed/worktree" },
  });

for (const read of ["form", "permission"] as const) {
  test(`a session whose Location is gone leaves its ${read} read unknown, never an error`, async () => {
    const edge = edgeFixture({ sessionID: ROOT });
    forms.set(ROOT, [form("frm_native")]);
    const first = await observe();
    const owner = { hostID: first.pendingInput[0].hostID, sessionID: ROOT };
    expect(first.attentionCompleteOwners).toContainEqual(owner);
    await deliverAttention(ctx, edge, first);
    expect(activeKeys()).toHaveLength(1);
    forms.set(ROOT, []);
    if (read === "form")
      formHook = async () => {
        throw locationGone();
      };
    else {
      faults.permissionList = true;
      faults.permissionError = locationGone();
    }
    const gone = await observe();
    expect(gone.attentionComplete).toBe(false);
    expect(gone.attentionCompleteOwners ?? []).not.toContainEqual(owner);
    await deliverAttention(ctx, edge, gone);
    expect(activeKeys()).toHaveLength(1);
    expect(inbox).toHaveLength(1);
    formHook = undefined;
    faults.permissionList = false;
    faults.permissionError = undefined;
    await deliverAttention(ctx, edge, await observe());
    expect(activeKeys()).toHaveLength(0);
    expect(inbox).toHaveLength(0);
  });
}

for (const invalid of [
  "missing-pending",
  "malformed-pending",
  "malformed-proof",
  "count-bound",
] as const) {
  test(`delivery rejects unsafe per-owner proof at its own ${invalid} boundary`, async () => {
    const edge = edgeFixture();
    const notice = await admit(edge);
    const owner = { hostID: pending.hostID, sessionID: pending.sessionID };
    const unsafe: Record<string, unknown> = {
      ...snapshot([], false),
      attentionCompleteOwners: [owner],
    };
    if (invalid === "missing-pending") unsafe.pendingInput = undefined;
    if (invalid === "malformed-pending") {
      unsafe.pendingInput = [{ ...pending, requestID: "x".repeat(129) }];
      unsafe.attentionComplete = true;
    }
    if (invalid === "malformed-proof")
      unsafe.attentionCompleteOwners = [owner, { hostID: 1, sessionID: "bad" }];
    if (invalid === "count-bound") {
      unsafe.pendingInput = [
        ...Array.from({ length: 128 }, (_, i) => ({ ...pending, requestID: `frm_${i + 2}` })),
        pending,
      ];
      unsafe.attentionComplete = true;
    }
    await deliverAttention(ctx, edge, unsafe);
    expect(data.has(notice.index)).toBe(true);
    expect(inbox.some((row) => row.id === notice.id)).toBe(true);
    await deliverAttention(ctx, edge, { ...snapshot([], false), attentionCompleteOwners: [owner] });
    expect(activeKeys()).toHaveLength(0);
    expect(inbox).toHaveLength(
      invalid === "count-bound" || invalid === "malformed-pending" ? 1 : 0,
    );
    await deliverAttention(ctx, edge, snapshot([]));
    expect(inbox).toHaveLength(0);
  });
}

test("legacy underidentified cleanup and active rows remain until complete native proof", async () => {
  const edge = edgeFixture();
  const notice = await admit(edge);
  const entry = data.get(notice.index);
  if (!isRecord(entry)) throw new Error("Expected attention entry");
  delete entry.requestHostID;
  delete inbox[0].payload.metadata.requestHostID;
  data.set("delegation/answer-cleanup/parent/frm_1", { formID: "frm_1" });
  await retireAnsweredQuestion(ctx, "parent", identity(pending));
  expect(inbox).toHaveLength(1);
  expect(data.has(notice.index)).toBe(true);
  expect(data.has("delegation/answer-cleanup/parent/frm_1")).toBe(true);
  await deliverAttention(ctx, edge, {
    ...snapshot([], false),
    attentionCompleteOwners: [{ hostID: pending.hostID, sessionID: pending.sessionID }],
  });
  expect(data.has(notice.index)).toBe(true);
  expect(inbox).toHaveLength(1);
  await deliverAttention(ctx, edge, snapshot([]));
  expect(activeKeys()).toHaveLength(0);
  expect(inbox).toHaveLength(0);
  expect(receipts()).toEqual([]);
});

test("hundreds of legacy cleanup intents neither suppress admission nor starve owner-scoped cleanup", async () => {
  const edge = edgeFixture();
  for (let i = 0; i < 300; i++)
    data.set(`delegation/answer-cleanup/parent/000_legacy_${i}`, { formID: pending.requestID });
  data.set(`delegation/answered-question/parent/${pending.requestID}`, true);
  const notice = await admit(edge);
  expect(inbox).toHaveLength(1);
  await enqueueAnswerCleanup(ctx, "parent", identity(pending));
  await retryPendingAnswerCleanup(ctx, "parent");
  expect(data.has(notice.index)).toBe(false);
  expect(inbox).toHaveLength(0);
  expect(
    [...data.keys()].filter((key) => key.startsWith("delegation/answer-cleanup/")),
  ).toHaveLength(300);
  expect(data.has("delegation/answer-cleanup/parent/peer/child/frm_1")).toBe(false);
});

test("lone-surrogate custom IDs are admitted and cleaned without colliding with literal escape text", async () => {
  const edge = edgeFixture();
  const first = { ...pending, requestID: "frm_\uD800" };
  const literal = { ...pending, requestID: "frm_\\ud800" };
  await deliverAttention(ctx, edge, snapshot([first, literal]));
  expect(inbox).toHaveLength(2);
  await retireAnsweredQuestion(ctx, "parent", identity(first));
  expect(inbox.map((row) => row.payload.metadata.requestID)).toEqual([literal.requestID]);
  await deliverAttention(ctx, edge, snapshot([first, literal], false));
  expect(inbox).toHaveLength(1);
  await retireAnsweredQuestion(ctx, "parent", identity(literal));
  expect(activeKeys()).toHaveLength(0);
});

const overflowStorageKey = "delegation/input-overflow/parent/peer/child";
const overflowNotices = () =>
  inbox.filter((row) => row.payload.metadata.state === "input-overflow");
const readOverflow = () => attentionOverflow(ctx, "parent", "peer", "child");
const limitedSnapshot = () => ({ ...snapshot([], false), attentionLimited: true });

test("129 concurrent genuinely pending inputs keep every admitted slot and warn without a withheld queue", async () => {
  const edge = edgeFixture();
  const inputs = Array.from({ length: 129 }, (_, i) => ({
    ...pending,
    requestID: `frm_parallel_${i}`,
  }));
  forms.set(
    "child",
    inputs.map((input) => form(input.requestID)),
  );
  await Promise.all(inputs.map((input) => deliverAttention(ctx, edge, snapshot([input], false))));
  const admitted = inbox.filter((row) => row.payload.metadata.state === "question-required");
  const ids = new Set(admitted.map((row) => row.id));
  expect(activeKeys()).toHaveLength(128);
  expect(admitted).toHaveLength(128);
  expect(overflowNotices()).toHaveLength(1);
  expect(forms.get("child")).toHaveLength(129);
  const record = (await readOverflow())!;
  expect(record).toMatchObject({ episode: 1, status: "admitted", resume: true });
  expect(admitted.some((row) => row.payload.metadata.requestID === record.blocked!.requestID)).toBe(
    false,
  );
  const text = overflowNotices()[0].payload.text!;
  expect(text).toContain("incomplete");
  expect(text).toContain("128");
  expect(text).toContain("remain pending");
  expect(text).toContain("human-only");
  expect(text).toContain(`"formID":"${record.blocked!.requestID}"`);
  expect(text).toContain('"requestSessionID":"child"');
  expect([...data.keys()].filter((key) => key.startsWith("delegation/input-notice/"))).toHaveLength(
    128,
  );
  expect(
    [...data.keys()].filter((key) => key.startsWith("delegation/input-overflow/")),
  ).toHaveLength(1);
  expect([...data.keys()].some((key) => key.startsWith("delegation/answer"))).toBe(false);
  await deliverAttention(ctx, edge, snapshot(inputs, true));
  expect(activeKeys()).toHaveLength(128);
  expect(inbox.filter((row) => ids.has(row.id))).toHaveLength(128);
  expect(overflowNotices()).toHaveLength(1);
  expect(admissions).toHaveLength(129);
});

test("a warning reports an unknown omitted identity without pretending root pendingInput is complete", async () => {
  const edge = edgeFixture();
  const view: Record<string, unknown> = { ...limitedSnapshot(), attentionComplete: true };
  await deliverAttention(ctx, edge, view);
  expect(view.attentionOverflow).toEqual(await readOverflow());
  expect((await readOverflow())!.blocked).toBeUndefined();
  const text = overflowNotices()[0].payload.text!;
  expect(text).toContain("Inspect the native child and its descendants");
  expect(text).toContain("not a complete inventory");
  expect(text).not.toContain("subagent_status");
  expect(activeKeys()).toHaveLength(0);
});

test("a delivery-bound omitted identity is exact and gets no withheld-form receipt", async () => {
  const edge = edgeFixture();
  const inputs = Array.from({ length: 129 }, (_, i) => ({ ...pending, requestID: `frm_${i}` }));
  await deliverAttention(ctx, edge, snapshot(inputs));
  expect((await readOverflow())!.blocked).toEqual({
    kind: "question",
    hostID: "peer",
    sessionID: "child",
    requestID: "frm_128",
  });
  const warning = overflowNotices()[0].payload.text!;
  expect(warning).toContain('"formID":"frm_128"');
  expect(warning).toContain("tools.delegation.subagent_status({");
  expect(warning).toContain("inside execute, or delegation_subagent_status as a direct tool");
  expect(warning).not.toMatch(bareStatusCall);
  expect(
    [...data.values()].filter((value) => recordOrEmpty(value).requestID === "frm_128"),
  ).toHaveLength(0);
  expect(activeKeys()).toHaveLength(128);
});

test("an uncertain warning acknowledgment reconciles after restart and continuation without duplicate delivery", async () => {
  const original = edgeFixture();
  faults.syntheticAck = true;
  await expect(deliverAttention(ctx, original, limitedSnapshot())).rejects.toThrow(
    "uncertain native acknowledgment",
  );
  const pendingRecord = (await readOverflow())!;
  expect(pendingRecord.status).toBe("pending");
  expect(admissions[0].resume).toBe(true);
  expect(admissions[0].indexed).toBe(false);
  expect(overflowNotices()).toHaveLength(1);
  expect(data.get(overflowStorageKey)).toMatchObject({ status: "pending" });

  const continuation = edgeFixture({ operationID: "continuation" });
  const restarted = { ...base, storage };
  await deliverAttention(restarted, continuation, snapshot([], false));
  expect(await readOverflow()).toMatchObject({
    noticeID: pendingRecord.noticeID,
    episode: 1,
    status: "admitted",
    resume: true,
  });
  expect(steers).toEqual([]);
  expect(admissions).toHaveLength(1);
  await deliverAttention(ctx, continuation, limitedSnapshot());
  expect(steers).toHaveLength(0);
  expect(admissions).toHaveLength(1);
  await deliverAttention(ctx, original, snapshot([]));
  expect(await readOverflow()).toBeDefined();
  await deliverAttention(ctx, continuation, snapshot([]));
  expect(await readOverflow()).toBeUndefined();
  expect(data.get(overflowStorageKey)).toMatchObject({ status: "resolved", episode: 1 });
  await deliverAttention(ctx, continuation, limitedSnapshot());
  expect(await readOverflow()).toMatchObject({ episode: 2, status: "admitted" });
  expect((await readOverflow())!.noticeID).not.toBe(pendingRecord.noticeID);
  expect([...data.keys()].filter((key) => key.startsWith("delegation/input-overflow/"))).toEqual([
    overflowStorageKey,
  ]);
});

test("a pending warning retries during an unknown view, but unknown native reads alone create none", async () => {
  const edge = edgeFixture();
  formHook = async () => {
    throw new Error("unknown native forms");
  };
  const unknown = await observe();
  expect(unknown.attentionComplete).toBe(false);
  expect(unknown.attentionLimited).toBe(false);
  await deliverAttention(ctx, edge, unknown);
  expect(await readOverflow()).toBeUndefined();
  faults.synthetic = true;
  await expect(deliverAttention(ctx, edge, limitedSnapshot())).rejects.toThrow(
    "Injected synthetic",
  );
  const first = (await readOverflow())!;
  expect(first.status).toBe("pending");
  expect(overflowNotices()).toHaveLength(0);
  await deliverAttention(ctx, edge, unknown);
  expect(await readOverflow()).toMatchObject({ noticeID: first.noticeID, status: "admitted" });
  expect(overflowNotices()).toHaveLength(1);
  expect(admissions.map((entry) => entry.id)).toEqual([first.noticeID, first.noticeID]);
});

test("uncertain warning admission also deduplicates a consumed native synthetic message after restart", async () => {
  const edge = edgeFixture();
  faults.syntheticAck = true;
  await expect(deliverAttention(ctx, edge, limitedSnapshot())).rejects.toThrow(
    "uncertain native acknowledgment",
  );
  const record = (await readOverflow())!;
  inbox.length = 0;
  consumedSynthetic.add(record.noticeID);
  const continuation = edgeFixture({ operationID: "after-restart" });
  await deliverAttention({ ...base, storage }, continuation, snapshot([], false));
  expect(await readOverflow()).toMatchObject({
    status: "admitted",
    noticeID: record.noticeID,
    resume: true,
  });
  expect(admissions).toHaveLength(1);
  expect(inbox).toHaveLength(0);
  expect(steers).toHaveLength(0);
  await deliverAttention(ctx, continuation, snapshot([], false));
  expect(await readOverflow()).toBeDefined();
  expect(admissions).toHaveLength(1);
});

test("the source current fence applies after durable warning intent at the native commit", async () => {
  const edge = edgeFixture();
  let current = true;
  setHook = async (key) => {
    if (key === overflowStorageKey) current = false;
  };
  await deliverAttention(ctx, edge, limitedSnapshot(), undefined, () => current);
  expect(admissions).toHaveLength(0);
  expect(await readOverflow()).toMatchObject({ status: "pending" });
  setHook = undefined;
  current = true;
  await deliverAttention(ctx, edge, snapshot([], false), undefined, () => current);
  expect(admissions).toHaveLength(1);
  expect(await readOverflow()).toMatchObject({ status: "admitted" });
});

test("warnings wake the parent, but stale or archived edges cannot admit a warning", async () => {
  const old = edgeFixture();
  const edge = edgeFixture({ operationID: "latest" });
  await deliverAttention(ctx, old, limitedSnapshot());
  expect(await readOverflow()).toBeUndefined();
  sessions.set("parent", {
    ...testSession("parent", "Archived"),
    time: { created: 1, updated: 1, archived: 1 },
  });
  await deliverAttention(ctx, edge, limitedSnapshot());
  expect(admissions).toHaveLength(0);
  sessions.delete("parent");
  await deliverAttention(ctx, edge, limitedSnapshot());
  expect(admissions[0].resume).toBe(true);
  expect(steers).toHaveLength(0);
  expect(await readOverflow()).toMatchObject({ resume: true });
  sessions.set("parent", {
    ...testSession("parent", "Archived"),
    time: { created: 1, updated: 1, archived: 2 },
  });
  await deliverAttention(ctx, edge, snapshot([], false));
  expect(await readOverflow()).toBeUndefined();
  expect(data.get(overflowStorageKey)).toMatchObject({ status: "cancelled" });
  expect(overflowNotices()).toHaveLength(0);
});

test("archive cancels overflow even with no ordinary index and retries before retiring the watermark", async () => {
  const edge = edgeFixture();
  await deliverAttention(ctx, edge, limitedSnapshot());
  const record = (await readOverflow())!;
  const other = edgeFixture({ parentSessionID: "other", operationID: "other" });
  await deliverAttention(ctx, other, limitedSnapshot());
  const otherRecord = await attentionOverflow(ctx, "other", "peer", "child");
  expect(activeKeys()).toHaveLength(0);
  faults.remove = true;
  await expect(retireAttention(ctx, new Set(["parent"]))).rejects.toThrow("Injected DELETE");
  expect(await readOverflow()).toMatchObject({ status: "admitted" });
  expect(await retireAttention(ctx, new Set(["parent"]))).toEqual([record.noticeID]);
  expect(await readOverflow()).toBeUndefined();
  expect(data.get(overflowStorageKey)).toMatchObject({ episode: 1, status: "cancelled" });
  expect(await attentionOverflow(ctx, "other", "peer", "child")).toEqual(otherRecord);
  expect(inbox.map((row) => row.id)).toEqual([otherRecord!.noticeID]);
  expect(await retireAttention(ctx, new Set(["parent"]))).toEqual([]);
});

test("archive returns ordinary retired IDs plus its overflow ID", async () => {
  const edge = edgeFixture();
  const ordinary = await admit(edge);
  await deliverAttention(ctx, edge, limitedSnapshot());
  const overflow = (await readOverflow())!;
  expect(await retireAttention(ctx, new Set(["parent"]))).toEqual([ordinary.id, overflow.noticeID]);
  expect(inbox).toHaveLength(0);
  expect(activeKeys()).toHaveLength(0);
});

test("terminal proof closes overflow and row-before-record failures remain retryable", async () => {
  const edge = edgeFixture();
  await deliverAttention(ctx, edge, limitedSnapshot());
  const record = (await readOverflow())!;
  faults.failSet = overflowStorageKey;
  const terminal: Record<string, unknown> = { ...limitedSnapshot(), terminal: true };
  await expect(deliverAttention(ctx, edge, terminal)).rejects.toThrow("Injected set");
  expect(inbox).toHaveLength(0);
  expect(await readOverflow()).toMatchObject({ status: "admitted", noticeID: record.noticeID });
  await deliverAttention(ctx, edge, terminal);
  expect(await readOverflow()).toBeUndefined();
  expect(terminal.attentionOverflow).toBeUndefined();
  expect(data.get(overflowStorageKey)).toMatchObject({ status: "resolved", episode: 1 });
  expect(admissions).toHaveLength(1);
});

test("legacy over-limit indexes are never evicted or grown, while an existing pending entry may retry", async () => {
  const edge = edgeFixture();
  const existing = await admit(edge);
  inbox.length = 0;
  data.set(existing.receipt, { ...recordOrEmpty(data.get(existing.receipt)), status: "pending" });
  for (let i = 0; i < 160; i++) {
    const id = `msg_legacy_${i}`;
    data.set(`delegation/input-outstanding/parent/peer/child/${id}`, {
      parentSessionID: "parent",
      noticeID: id,
    });
    inbox.push({
      id,
      type: "synthetic",
      payload: { metadata: { source: "subagent", state: "question-required", hostID: "peer" } },
    });
  }
  await deliverAttention(
    ctx,
    edge,
    snapshot([pending, { ...pending, requestID: "frm_new" }], false),
  );
  expect(activeKeys()).toHaveLength(161);
  expect(inbox.filter((row) => row.id.startsWith("msg_legacy_"))).toHaveLength(160);
  expect(inbox.some((row) => row.id === existing.id)).toBe(true);
  expect(data.get(existing.receipt)).toMatchObject({ status: "admitted" });
  expect([...data.keys()].filter((key) => key.startsWith("delegation/input-notice/"))).toHaveLength(
    1,
  );
  expect(await readOverflow()).toMatchObject({
    blocked: { kind: "question", hostID: "peer", sessionID: "child", requestID: "frm_new" },
  });
  expect(overflowNotices()).toHaveLength(1);
  await deliverAttention(ctx, edge, snapshot([]));
  expect(activeKeys()).toHaveLength(0);
  expect(inbox).toHaveLength(0);
});

test("the public overflow helper rejects a mismatched or malformed durable record", async () => {
  const edge = edgeFixture();
  await deliverAttention(ctx, edge, limitedSnapshot());
  const record = recordOrEmpty(data.get(overflowStorageKey));
  for (const invalid of [
    { parentSessionID: "another" },
    { noticeID: "msg_invented" },
    { episode: -1 },
    { resume: "yes" },
    { blocked: { kind: "question", requestID: "frm" } },
  ]) {
    data.set(overflowStorageKey, { ...record, ...invalid });
    expect(await readOverflow()).toBeUndefined();
  }
  data.set(overflowStorageKey, record);
  expect(await readOverflow()).toBeDefined();
  expect(await attentionOverflow(ctx, "parent", "peer", "different-root")).toBeUndefined();
});
