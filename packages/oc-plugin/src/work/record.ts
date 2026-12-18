import { WORK_KEY } from "./shared.js";

const text = { type: "string", minLength: 1 } as const;
const count = { type: "number" } as const;

/** JSON schema for a stored WorkLink (metadata["opencode-improved.work"].links[]). */
export const workLinkSchema = {
  type: "object",
  additionalProperties: false,
  required: ["ref", "kind", "title", "added"],
  properties: {
    ref: text,
    kind: { enum: ["issue", "pr"] },
    title: text,
    added: count,
    parent: text,
    messageID: text,
    callID: text,
    agent: text,
    watch: {
      type: "array",
      uniqueItems: true,
      items: { enum: ["checks", "review", "comment", "merge", "close"] },
    },
  },
} as const;

/** JSON schema for a stored WorkNeed (metadata["opencode-improved.work"].needs[]). */
export const workNeedSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "title", "messageID", "callID", "created"],
  properties: {
    id: text,
    title: text,
    detail: text,
    messageID: text,
    callID: text,
    created: count,
    agent: text,
  },
} as const;

/** JSON schema for a stored WorkResolved (metadata["opencode-improved.work"].resolved[]). */
export const workResolvedSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "by"],
  properties: { id: text, by: { enum: ["user", "agent"] } },
} as const;

/** JSON schema for the record written under metadata["opencode-improved.work"]. */
export const workRecordSchema = {
  type: "object",
  additionalProperties: false,
  required: ["v", "sessionID", "rev", "links", "needs"],
  properties: {
    v: { const: 1 },
    sessionID: text,
    rev: { type: "integer", minimum: 0 },
    links: { type: "array", items: workLinkSchema },
    needs: { type: "array", items: workNeedSchema },
    resolved: { type: "array", items: workResolvedSchema },
  },
} as const;

export { WORK_KEY };
