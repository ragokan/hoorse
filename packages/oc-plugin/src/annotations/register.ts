import type { Plugin } from "@opencode/plugin";
import type { RpcCallContext, RpcHandlers } from "@opencode/plugin/promise/rpc";
import { ArkErrors } from "arktype/runtime";
import { ApplyRequest } from "#aot/src/annotations/annotations.schema.js";
import { locked } from "../runtime/locks";
import { ownService, OwnServiceError } from "../runtime/own-service";
import { reportProblem } from "../runtime/problems";
import { AnnotationError, empty, policyErrors, revision, text } from "./policy";
import { isRecord } from "../shared/record";
import { annotationSchema, readAnnotation, type Annotation } from "./record";
import { workRecordSchema } from "../work/record";
import { applyWorkOpsTracked, WorkError, type WorkWrite } from "../work/writer";
import { noteUserResolved } from "../work/resolved-note";
import type { WorkOp } from "../work/shared";
import { createSideChats } from "./side-chats";
import { registerSideChatContext } from "./side-chat-context";

const operation = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["op", "sessionID"],
      properties: { op: { enum: ["side-chat.open", "side-chat.close"] }, sessionID: text },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["op", "unread"],
      properties: { op: { const: "unread.set" }, unread: { type: "boolean" } },
    },
    {
      // The one work op admitted over RPC: dismissing a needs_user item from an app or TUI.
      type: "object",
      additionalProperties: false,
      required: ["op", "id"],
      properties: { op: { const: "needs.resolve" }, id: text, answered: { type: "boolean" } },
    },
  ],
} as const;
interface PolicyMethod {
  input: {};
  output: {};
  errors: typeof policyErrors;
}

export async function createAnnotationsRpc(ctx: Plugin.Context) {
  const sideChats = createSideChats(ctx, closeFromLifecycle);
  const contextHook = await registerSideChatContext(ctx, sideChats.ownersOf);
  function reportInvalidAnnotation() {
    return reportProblem({
      code: "invalid_annotation",
      message: "Stored session annotations could not be read.",
    });
  }
  async function guard<T>(context: RpcCallContext<PolicyMethod>, run: () => Promise<T>) {
    try {
      return await run();
    } catch (error) {
      if (error instanceof AnnotationError) {
        if (error.code === "invalid_annotation") await reportInvalidAnnotation();
        return context.error("annotations.policy", error.code, { code: error.code });
      }
      if (error instanceof OwnServiceError) {
        reportProblem({
          code: error.code,
          message: "The annotation writer could not reach its own OpenCode service.",
        });
        return context.error("annotations.policy", error.code, { code: error.code });
      }
      if (error instanceof WorkError) {
        return context.error("annotations.policy", error.message, { code: error.code });
      }
      throw error;
    }
  }
  function closeFromLifecycle(
    sessionID: string,
    forkID: string,
    signal: AbortSignal,
    shouldClose: () => Promise<boolean>,
  ) {
    return locked(
      `annotations:${sessionID}`,
      async () => {
        if (!(await shouldClose())) return;
        try {
          await applyToSession(
            sessionID,
            [{ op: "side-chat.close", sessionID: forkID }],
            undefined,
            signal,
          );
        } catch (error) {
          if (!(error instanceof AnnotationError)) throw error;
          if (error.code === "session_not_found") await sideChats.remove(sessionID, forkID);
          else if (error.code === "invalid_annotation") await reportInvalidAnnotation();
          else throw error;
        }
      },
      signal,
    );
  }

  async function apply(input: unknown, signal: AbortSignal) {
    const { sessionID, ops, expectedRev } = parseApply(input);
    const workOps = ops.filter(isWorkOp);
    const annotationOps = ops.filter(isAnnotationOp);
    if (workOps.length > 0 && annotationOps.length === 0) {
      // A work-only batch never creates or bumps the annotation and ignores expectedRev. The work
      // writer takes the shared annotations lock itself. An empty batch stays on the annotation path.
      const written = await applyWorkOpsTracked(sessionID, byUser(workOps), signal).catch(
        mapMissingSession,
      );
      await tellResolved(written, workOps, signal);
      return { annotation: unchangedAnnotation(written.session), work: written.after };
    }
    const result = await locked(
      `annotations:${sessionID}`,
      () => applyToSession(sessionID, annotationOps, expectedRev, signal),
      signal,
    );
    if (workOps.length === 0) return result;
    const written = await applyWorkOpsTracked(sessionID, byUser(workOps), signal).catch(
      mapMissingSession,
    );
    await tellResolved(written, workOps, signal);
    return { annotation: result.annotation, work: written.after };
  }

  /** The user resolved these items (not the agent: its `needs_user_done` never comes through here): tell the session. */
  async function tellResolved(written: WorkWrite, ops: ResolveOp[], signal: AbortSignal) {
    // An answer is a message of its own; resolving with it needs no note on top.
    const answered = new Set(ops.filter((op) => op.answered).map((op) => op.id));
    const resolved = written.before.needs.filter(
      (need) => !answered.has(need.id) && !written.after.needs.some((open) => open.id === need.id),
    );
    if (resolved.length === 0) return;
    // The record is written; a note that can't be sent is logged by noteUserResolved and never fails the resolve.
    await noteUserResolved(await ownService(), written.session, resolved, signal);
  }

  async function applyToSession(
    sessionID: string,
    ops: AnnotationOp[],
    expectedRev: unknown,
    signal: AbortSignal,
  ) {
    const client = await ownService();
    const session = await client.session.get({ sessionID }, { signal }).catch((error: unknown) => {
      if (isRecord(error) && error._tag === "SessionNotFoundError")
        throw new AnnotationError("session_not_found");
      throw error;
    });
    const annotation: Annotation = readAnnotation(session) ?? { v: 1, sessionID, rev: 0 };
    if (expectedRev !== undefined && expectedRev !== annotation.rev)
      throw new AnnotationError("stale_rev");
    const only = ops.length === 1 ? ops[0] : undefined;
    if (only?.op === "side-chat.close" && !annotation.sideChats?.includes(only.sessionID)) {
      await sideChats.remove(sessionID, only.sessionID);
      return { annotation };
    }
    for (const op of ops) applyOperation(annotation, op);
    for (const op of ops)
      if (op.op === "side-chat.open") await sideChats.open(sessionID, op.sessionID, signal);
    annotation.rev++;
    await client.session.update(
      { sessionID, metadata: { ...session.metadata, "opencode-improved": { ...annotation } } },
      { signal },
    );
    for (const op of ops)
      if (op.op === "side-chat.close" && !annotation.sideChats?.includes(op.sessionID))
        await sideChats.remove(sessionID, op.sessionID);
    return { annotation };
  }
  const methods = {
    // Service-only lifecycle callback; never exposed through the app RPC allowlist.
    "annotations.reconcile_side_chats": {
      input: {
        type: "object",
        additionalProperties: false,
        properties: { sessionID: text, eventTime: { type: "number" } },
      },
      output: empty,
      errors: policyErrors,
    },
    "annotations.apply": {
      input: {
        type: "object",
        additionalProperties: false,
        required: ["sessionID", "ops"],
        properties: {
          sessionID: text,
          ops: { type: "array", items: operation },
          expectedRev: revision,
        },
      },
      output: {
        type: "object",
        additionalProperties: false,
        required: ["annotation"],
        properties: { annotation: annotationSchema, work: workRecordSchema },
      },
      errors: policyErrors,
    },
  } as const;
  const handlers: RpcHandlers<{ id: "opencode-improved"; methods: typeof methods; events: {} }> = {
    "annotations.reconcile_side_chats": (input, context) =>
      guard(context, () => sideChats.reconcile(input, context.signal)),
    "annotations.apply": (input, context) => guard(context, () => apply(input, context.signal)),
  };
  return {
    methods,
    handlers,
    onRegistered: () => sideChats.resume(),
    close: contextHook.dispose,
  } as const;
}

type AnnotationOp =
  | { op: "side-chat.open" | "side-chat.close"; sessionID: string }
  | { op: "unread.set"; unread: boolean };
type ResolveOp = Extract<WorkOp, { op: "needs.resolve" }> & { answered?: true };
type ApplyOp = AnnotationOp | ResolveOp;

const isWorkOp = (op: ApplyOp): op is ResolveOp => op.op === "needs.resolve";
/** Only the app and the TUI reach this handler, never the agent: its resolve is `needs_user_done`. The record keeps who resolved. */
const byUser = (ops: ResolveOp[]): WorkOp[] =>
  ops.map(({ op, id }) => ({ op, id, by: "user" as const }));
const isAnnotationOp = (op: ApplyOp): op is AnnotationOp => op.op !== "needs.resolve";

/** `annotations.apply` input; expectedRev is checked against the stored revision. */
export function parseApply(input: unknown): {
  sessionID: string;
  ops: ApplyOp[];
  expectedRev: unknown;
} {
  const request = ApplyRequest(input);
  if (request instanceof ArkErrors) throw new AnnotationError("bad_request");
  return request;
}

/** The session's stored annotation when it is readable, else the empty shape a missing one has. */
function unchangedAnnotation(session: Parameters<typeof readAnnotation>[0]): Annotation {
  try {
    return readAnnotation(session) ?? { v: 1, sessionID: session.id, rev: 0 };
  } catch (error) {
    // A work-only batch never reads the annotation key; a malformed one stays untouched.
    if (error instanceof AnnotationError && error.code === "invalid_annotation")
      return { v: 1, sessionID: session.id, rev: 0 };
    throw error;
  }
}

function mapMissingSession(error: unknown): never {
  if (isRecord(error) && error._tag === "SessionNotFoundError")
    throw new AnnotationError("session_not_found");
  throw error;
}

function applyOperation(annotation: Annotation, op: AnnotationOp) {
  switch (op.op) {
    case "side-chat.open":
      annotation.sideChats = [...new Set([...(annotation.sideChats ?? []), op.sessionID])];
      return;
    case "side-chat.close": {
      const remaining = (annotation.sideChats ?? []).filter((id) => id !== op.sessionID);
      if (remaining.length) annotation.sideChats = remaining;
      else delete annotation.sideChats;
      return;
    }
    case "unread.set":
      if (op.unread) annotation.unread = { at: Date.now() };
      else delete annotation.unread;
      return;
  }
}
