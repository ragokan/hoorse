import { ownService } from "./service.js";
import { unarchiveSession } from "./unarchive.js";
import type { Plugin } from "@opencode/plugin";
import type { RpcCallContext } from "@opencode/plugin/promise/rpc";
import { object, string } from "./values.js";
import { isSessionNotFound } from "./native-errors.js";
import { locked } from "../runtime/locks.js";
import { ArchiveError } from "./archive-error.js";
import { archive } from "./archive-tree.js";

const targetInput = {
  type: "object",
  additionalProperties: false,
  properties: { sessionID: { type: "string", minLength: 1 } },
  required: ["sessionID"],
} as const;
const archiveInput = {
  ...targetInput,
  properties: { ...targetInput.properties, scope: { enum: ["tree", "local"] } },
} as const;
const sessionIDList = { type: "array", items: { type: "string" } } as const;
const errors = {
  "sessions.policy": {
    type: "object",
    properties: {
      code: { type: "string" },
      confirmedSessionIDs: sessionIDList,
      unconfirmedSessionIDs: sessionIDList,
    },
    required: ["code"],
  },
} as const;

export function createArchiveRpc(ctx: Plugin.Context) {
  type PolicyContext = RpcCallContext<{ input: {}; output: {}; errors: typeof errors }>;
  async function run({
    input,
    context,
    operation,
  }: {
    input: unknown;
    context: PolicyContext;
    operation: "inspect" | "archive" | "unarchive";
  }) {
    try {
      const request = object(input);
      const client = await ownService(context.signal);
      const target = await client.session
        .get({ sessionID: string(request.sessionID, "sessionID") }, { signal: context.signal })
        .catch((error: unknown) => {
          if (isSessionNotFound(error)) throw new ArchiveError("not_found", "Session not found");
          throw error;
        });
      if (operation === "unarchive") {
        await locked(
          `archive/session/${target.id}`,
          () => unarchiveSession(client, target, context.signal),
          context.signal,
        );
        return { status: "unarchived", sessionID: target.id };
      }
      return await archive({
        ctx,
        target,
        expectedTreeRevision: operation === "archive" ? request.expectedTreeRevision : undefined,
        signal: context.signal,
        scope: request.scope === "local" ? "local" : "tree",
      });
    } catch (error) {
      if (error instanceof ArchiveError)
        return context.error("sessions.policy", error.message, {
          code: error.code,
          ...error.progress,
        });
      return context.error("sessions.policy", "Archive state could not be verified", {
        code: "unknown",
      });
    }
  }
  return {
    methods: {
      "sessions.unarchive": {
        input: targetInput,
        output: {
          type: "object",
          additionalProperties: false,
          required: ["status", "sessionID"],
          properties: { status: { const: "unarchived" }, sessionID: { type: "string" } },
        },
        errors,
      },
      "sessions.inspect_archive": {
        input: archiveInput,
        output: {
          type: "object",
          additionalProperties: false,
          required: ["status", "expectedTreeRevision", "inspection"],
          properties: {
            status: { const: "confirmation-required" },
            expectedTreeRevision: { type: "string" },
            inspection: { type: "object" },
          },
        },
        errors,
      },
      "sessions.archive": {
        input: {
          ...archiveInput,
          properties: {
            ...archiveInput.properties,
            expectedTreeRevision: { type: "string", minLength: 64, maxLength: 64 },
          },
          required: ["sessionID", "expectedTreeRevision"],
        },
        output: {
          type: "object",
          additionalProperties: false,
          required: ["status", "sessionIDs"],
          properties: {
            status: { const: "archived" },
            sessionIDs: { type: "array", items: { type: "string" } },
          },
        },
        errors,
      },
    } as const,
    handlers: {
      "sessions.unarchive": (input: unknown, context: PolicyContext) =>
        run({ input, context, operation: "unarchive" }),
      "sessions.inspect_archive": (input: unknown, context: PolicyContext) =>
        run({ input, context, operation: "inspect" }),
      "sessions.archive": (input: unknown, context: PolicyContext) =>
        run({ input, context, operation: "archive" }),
    },
  };
}
