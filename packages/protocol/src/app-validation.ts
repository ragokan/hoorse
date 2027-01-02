// What the NSH app validates that no other program does: OpenCode's job updates and usage reply,
// the MCP folder policy, a `sessions.archive` reply, and the stored usage
// preferences. Zod used to own these. Precompiled with the rest of protocol, so the app ships no
// schema parser (docs/protocol-validation.md).
import "@hoorse/protocol/arktype.config";
import { type } from "arktype";
import { OpenDesignQuotaSchema } from "./opendesign.js";

/**
 * A copy of a parsed value without a `__proto__` key at any depth. Zod's records and loose objects dropped
 * one; ArkType keeps it as an own property (the prototype stays untouched), which nothing the app stores
 * or forwards should hold.
 */
function withoutProtoKeys<T>(value: T): T;
function withoutProtoKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutProtoKeys);
  if (value === null || typeof value !== "object") return value;
  const entries = Object.entries(value).filter(([key]) => key !== "__proto__");
  return Object.fromEntries(entries.map(([key, item]) => [key, withoutProtoKeys(item)]));
}

/** A copy of `record` without its own `__proto__` key; its values are untouched. */
function withoutProtoKey<T extends object>(record: T): T;
function withoutProtoKey(record: object): object {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key !== "__proto__"));
}

// A job as OpenCode lists it (`experimental.job.list`, `experimental.job.updated`). Undeclared keys
// are deleted, as zod's `z.object` did.
const JobBase = type({
  id: "string",
  sessionID: "string",
  "title?": "string",
  status: "'running' | 'completed' | 'error' | 'cancelled'",
  time: { started: "number", "completed?": "number" },
  // OpenCode 2.6.0's live progress of a running job (a video render reports it).
  "progress?": {
    "progress?": "number",
    "total?": "number",
    "message?": "string",
    "phase?": "string",
    "etaSeconds?": "number",
    "previews?": "string[]",
  },
});
export const JobInfo = type.or(
  JobBase.merge({ kind: "'shell'", shellID: "string", command: "string" }),
  JobBase.merge({
    kind: "'subagent'",
    childSessionID: "string",
    agent: "string",
    description: "string",
  }),
  JobBase.merge({ kind: "'image'", path: "string", model: "string" }),
  JobBase.merge({ kind: "'video'", path: "string" }),
  JobBase.merge({ kind: "'codemode'" }),
);
/** The data of an `experimental.job.updated` event. */
export const JobUpdatePayload = type({ info: JobInfo });

// ArkType's `object` takes an array and a function, which zod's `z.object` and `z.looseObject`
// refused. Each narrow below stands for that check; call the Type, never `.allows()` (a narrow on an
// object is a morph).
const Plain = type("object").narrow(
  (value, ctx) => (typeof value === "object" && !Array.isArray(value)) || ctx.mustBe("an object"),
);

// `GET /api/experimental/usage/limits`: unused fields and extra keys are tolerated and kept, as
// `z.looseObject` kept them.
const OpenCodeMeter = type({
  percent: "number",
  limited: "boolean",
  resetsAt: "number",
  "+": "ignore",
});
export const OpenCodeLimitsReply = type({
  "location?": type({ "directory?": "string", "+": "ignore" }).narrow(
    (value, ctx) => (typeof value === "object" && !Array.isArray(value)) || ctx.mustBe("an object"),
  ),
  data: type({
    workspace: { id: "string", "name?": "string", usageURL: "string", "+": "ignore" },
    budgets: Plain.array(),
    "go?": {
      rolling: OpenCodeMeter,
      weekly: OpenCodeMeter,
      "monthly?": OpenCodeMeter,
      "+": "ignore",
    },
    "+": "ignore",
  }).or("null"),
  "+": "ignore",
}).pipe((reply) => withoutProtoKeys(reply));

/** oc-plugin's `openkodo.usage.get`: OpenKodo's 5-hour and weekly windows as Go meters, null without a key. */
export const OpenKodoUsageReply = type({
  quota: type({ rolling: OpenCodeMeter, weekly: OpenCodeMeter, "+": "ignore" }).or("null"),
  "+": "ignore",
});
/** oc-plugin's `opendesign.usage.get`: the OpenDesign card's reading, null without an account. */
export const OpenDesignUsageReply = type({
  quota: OpenDesignQuotaSchema.or("null"),
  "+": "ignore",
});
// A pin names a usage source's window: Claude, OpenCode, OpenDesign and OpenKodo have two. A pin stored for the removed
// Azure source no longer matches and is dropped when the preferences load.
export const UsagePin = type.or(
  { sourceId: "'claude'", windowId: "'5h' | '7d'" },
  { sourceId: "'opendesign'", windowId: "'5h' | '7d'" },
  { sourceId: "'opencode'", windowId: "'5h' | '7d'" },
  { sourceId: "'openkodo'", windowId: "'5h' | '7d'" },
);
/** The stored usage preferences before the app normalizes each field (`usage/preferences.ts`). */
export const StoredUsagePreferences = type({
  "displayAs?": "unknown",
  "pins?": "unknown",
  "serverId?": "unknown",
}).narrow(
  (value, ctx) => (typeof value === "object" && !Array.isArray(value)) || ctx.mustBe("an object"),
);

// The MCP folder policy (`mcp.folder.get`, `.set`, `.reset`). `connection` is OpenCode's server status,
// typed by the app; it must be present, as it was under zod, and may be null, and is passed through as it came
// (zod kept a `__proto__` key in it). A record refuses an array and drops a `__proto__` key, as `z.record` did.
const FolderServer = type({
  enabled: "boolean",
  source: "'control' | 'folder' | 'default'",
  canSet: "boolean",
  canReset: "boolean",
  canReconnect: "boolean",
  reason: "string | null",
  connection: "unknown",
});
export const FolderPolicy = type({
  directory: "string",
  revision: "string",
  overrides: type({ "[string]": "boolean" }).narrow(
    (value, ctx) => !Array.isArray(value) || ctx.mustBe("an object"),
  ),
  servers: type({ "[string]": FolderServer }).narrow(
    (value, ctx) => !Array.isArray(value) || ctx.mustBe("an object"),
  ),
}).pipe((policy) => ({
  ...policy,
  overrides: withoutProtoKey(policy.overrides),
  servers: withoutProtoKey(policy.servers),
}));

/** `sessions.archive`'s reply as Side chat's archive reads it. */
export const SideChatArchived = type({ status: "'archived'", sessionIDs: "string[]" });
