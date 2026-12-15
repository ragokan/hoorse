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
    return locked(
      `annotations:${sessionID}`,
      () => applyToSession(sessionID, ops, expectedRev, signal),
      signal,
    );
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
        properties: { annotation: annotationSchema },
      },
      errors: policyErrors,
    },
  } as const;
  const handlers: RpcHandlers<{ id: "opencode-improved"; methods: typeof methods; events: {} }> = {
    "annotations.reconcile_side_chats": (input, context) =>
      guard(context, () => sideChats.reconcile(input, context.signal)),
    "annotations.apply": (input, context) => guard(context, () => apply(input, context.signal)),
  };
  return { methods, handlers, onRegistered: sideChats.resume, close: contextHook.dispose } as const;
}

type AnnotationOp =
  | { op: "side-chat.open" | "side-chat.close"; sessionID: string }
  | { op: "unread.set"; unread: boolean };

/** `annotations.apply` input; expectedRev is checked against the stored revision. */
export function parseApply(input: unknown): {
  sessionID: string;
  ops: AnnotationOp[];
  expectedRev: unknown;
} {
  const request = ApplyRequest(input);
  if (request instanceof ArkErrors) throw new AnnotationError("bad_request");
  return request;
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
