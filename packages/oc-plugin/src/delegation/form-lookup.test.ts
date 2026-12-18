import { beforeEach, expect, mock, test } from "bun:test";
import type { Context } from "@opencode/plugin/promise/plugin";

interface FakeSession {
  id: string;
  parentID?: string;
  time: { archived?: number };
}
type Fields = Record<string, unknown>;

const sessions = new Map<string, FakeSession>();
const forms = new Map<string, Fields[]>();
const nativeReads: string[] = [];
const replies: { sessionID: string; formID: string }[] = [];
let afterReply: (() => void) | undefined;

function missing(tag: string) {
  return Object.assign(new Error(tag), { _tag: tag });
}

const client = {
  permission: { list: async () => [] },
  session: {
    get: async ({ sessionID }: { sessionID: string }) => {
      const session = sessions.get(sessionID);
      if (!session) throw missing("SessionNotFoundError");
      return session;
    },
    list: async ({ parentID, archived }: { parentID: string; archived: boolean }) => ({
      data: [...sessions.values()].filter(
        (session) =>
          session.parentID === parentID && (session.time.archived !== undefined) === archived,
      ),
      cursor: { next: null },
    }),
    active: async () => ({}),
    context: async () => [],
    inbox: { list: async () => [] },
    form: {
      reply: async ({
        sessionID,
        formID,
        answer,
      }: {
        sessionID: string;
        formID: string;
        answer: unknown;
      }) => {
        const item = forms.get(sessionID)?.find((candidate) => candidate.id === formID);
        if (!item) throw missing("FormNotFoundError");
        replies.push({ sessionID, formID });
        item.state = { status: "answered", answer };
        afterReply?.();
      },
      list: async ({ sessionID }: { sessionID: string }) => forms.get(sessionID) ?? [],
      get: async ({ sessionID, formID }: { sessionID: string; formID: string }) => {
        nativeReads.push(`${sessionID}/${formID}`);
        const form = forms.get(sessionID)?.find((item) => item.id === formID);
        if (!form) throw missing("FormNotFoundError");
        return form;
      },
    },
  },
};

mock.module("./service.js", () => ({ ownService: async () => client, meetsMinimum: () => true }));
const { lookupForm, routeQuestionAnswer } = await import("./question-answer.js");
const { enqueueAnswerCleanup } = await import("./attention-notices.js");

const signal = new AbortController().signal;
const FORM = "frm_target";

beforeEach(() => {
  sessions.clear();
  forms.clear();
  nativeReads.length = 0;
  replies.length = 0;
  afterReply = undefined;
  for (const id of ["caller", "root"]) sessions.set(id, { id, time: {} });
  sessions.get("root")!.parentID = "caller";
});

function child(id: string, parentID: string, archived?: number) {
  sessions.set(id, { id, parentID, time: archived === undefined ? {} : { archived } });
}

function makeForm(id = FORM, extra: Fields = {}): Fields {
  return {
    id,
    title: "Choose a region",
    metadata: { kind: "question" },
    fields: [{ key: "choice", type: "string" }],
    state: { status: "pending" },
    ...extra,
  };
}

const QUEUE = "delegation/answer-cleanup/";
const queued = (parent: string, host = "host-peer", owner = "leaf") =>
  `${QUEUE}${parent}/${host}/${owner}/${FORM}`;

function context() {
  const data = new Map<string, unknown>([["delegation/host-id", "host-local"]]);
  const ops: string[] = [];
  const faults = { queue: false };
  const ctx = {
    storage: {
      get: async (key: string) => data.get(key),
      set: async (key: string, value: unknown) => {
        if (faults.queue && key.startsWith(QUEUE)) throw new Error("queue unavailable");
        ops.push(`set:${key}`);
        data.set(key, value);
      },
      remove: async (key: string) => {
        ops.push(`remove:${key}`);
        data.delete(key);
      },
      scan: async ({ prefix }: { prefix: string }) => ({
        entries: [...data]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, value]) => ({ key, value })),
      }),
    },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        const session = sessions.get(sessionID);
        if (!session) throw missing("SessionNotFoundError");
        return session;
      },
    },
  } as unknown as Context;
  return { ctx, data, ops, faults };
}

/** The caller answers FORM under its delegated root `root`. */
function answerAs(
  ctx: Context,
  inputID: string,
  onAnswered?: Parameters<typeof routeQuestionAnswer>[8],
  through = signal,
) {
  return routeQuestionAnswer(
    ctx,
    client as never,
    "caller",
    "root",
    FORM,
    { choice: "a" },
    inputID,
    through,
    onAnswered,
  );
}

function rejection(promise: Promise<unknown>) {
  return promise.then(
    () => "resolved",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
}

test("a nested leaf's complete native form, human-only included, is read from its owner", async () => {
  const { ctx } = context();
  child("mid", "root");
  child("leaf", "mid");
  const options = Array.from({ length: 30 }, (_, index) => ({
    value: `option-${index}`,
    label: `Option ${index}`,
  }));
  const native = makeForm(FORM, {
    metadata: { kind: "question", humanOnly: true },
    fields: [{ key: "choice", type: "string", options }],
  });
  forms.set("leaf", [native]);
  const found = await lookupForm(ctx, client as never, "root", FORM, signal);
  expect(found).toEqual({ hostID: "host-local", sessionID: "leaf", form: native });
  expect(JSON.stringify(found.form)).toContain("option-29");
  expect(nativeReads).toEqual([`leaf/${FORM}`]);
});

test("one form ID in two local branches is ambiguous even when the delegated root owns one", async () => {
  const { ctx } = context();
  child("leaf", "root");
  forms.set("root", [makeForm()]);
  forms.set("leaf", [makeForm()]);
  expect(await rejection(lookupForm(ctx, client as never, "root", FORM, signal))).toBe(
    "Question route is ambiguous",
  );
});

test("an observed route is a revalidated hint: a stale one falls back to discovery", async () => {
  const { ctx, data } = context();
  child("leaf", "root");
  forms.set("leaf", [makeForm()]);
  // The attention worker's per-root record of observed routes; each is only a hint.
  const observe = (target: Fields) =>
    data.set("delegation/question-targets/root", {
      generation: 1,
      targets: [{ formID: FORM, route: [], ...target }],
    });
  observe({ hostID: "host-local", sessionID: "gone" });
  expect((await lookupForm(ctx, client as never, "root", FORM, signal)).sessionID).toBe("leaf");
  observe({ hostID: "host-other", sessionID: "leaf" });
  expect((await lookupForm(ctx, client as never, "root", FORM, signal)).sessionID).toBe("leaf");
  observe({ hostID: "host-local", sessionID: "leaf" });
  forms.set("root", []);
  forms.set("leaf", [makeForm()]);
  nativeReads.length = 0;
  expect((await lookupForm(ctx, client as never, "root", FORM, signal)).sessionID).toBe("leaf");
  expect(nativeReads).toContain(`leaf/${FORM}`);
  observe({ hostID: "host-local", sessionID: "leaf", ambiguous: true });
  expect(await rejection(lookupForm(ctx, client as never, "root", FORM, signal))).toBe(
    "Question route is ambiguous",
  );
});

for (const owner of ["root", "leaf"] as const)
  test(`a caller abort after the native reply cannot lose the ${owner} answer's cleanup`, async () => {
    const { ctx, data } = context();
    child("leaf", "root");
    forms.set(owner, [makeForm()]);
    const caller = new AbortController();
    // The reply commits natively, then the caller's cancellation arrives inside the admission.
    afterReply = () => caller.abort();
    const answer = (through: AbortSignal) =>
      answerAs(
        ctx,
        "msg_cancel",
        (identity) => enqueueAnswerCleanup(ctx, "caller", identity),
        through,
      );
    expect(await rejection(answer(caller.signal))).not.toBe("resolved");
    expect(replies).toEqual([{ sessionID: owner, formID: FORM }]);
    expect(data.get("delegation/question-send/msg_cancel")).toMatchObject({ status: "admitted" });
    expect(data.has(queued("caller", "host-local", owner))).toBe(true);
    expect(await answer(signal)).toMatchObject({ status: "answered" });
    expect(replies).toHaveLength(1);
    expect(data.has(queued("caller", "host-local", owner))).toBe(true);
  });

test("an explicit owner disambiguates same-ID native forms without bypassing ancestry or human-only policy", async () => {
  const { ctx, data } = context();
  child("leaf-a", "root");
  child("leaf-b", "root");
  child("sibling", "caller");
  forms.set("leaf-a", [makeForm()]);
  forms.set("leaf-b", [makeForm(FORM, { metadata: { kind: "question", humanOnly: true } })]);
  forms.set("sibling", [makeForm()]);
  data.set("delegation/question-targets/root", {
    generation: 1,
    targets: [
      {
        formID: FORM,
        hostID: "host-local",
        sessionID: "leaf-a",
        route: [],
        ambiguous: true,
      },
    ],
  });
  expect((await lookupForm(ctx, client as never, "root", FORM, signal, "leaf-a")).sessionID).toBe(
    "leaf-a",
  );
  expect(
    await rejection(lookupForm(ctx, client as never, "root", FORM, signal, "sibling")),
  ).not.toBe("resolved");
  expect(
    await rejection(
      routeQuestionAnswer(
        ctx,
        client as never,
        "caller",
        "root",
        FORM,
        { choice: "a" },
        "msg_human",
        signal,
        undefined,
        "leaf-b",
      ),
    ),
  ).toContain("human");
  expect(replies).toEqual([]);
  expect(
    await routeQuestionAnswer(
      ctx,
      client as never,
      "caller",
      "root",
      FORM,
      { choice: "a" },
      "msg_allowed",
      signal,
      undefined,
      "leaf-a",
    ),
  ).toMatchObject({ status: "answered" });
  expect(replies).toEqual([{ sessionID: "leaf-a", formID: FORM }]);
});
