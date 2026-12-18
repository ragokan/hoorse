export const text = { type: "string", minLength: 1, maxLength: 4096 } as const;
export const icon = {
  type: "object",
  additionalProperties: false,
  properties: { url: { type: "string" }, override: { type: "string" }, color: { type: "string" } },
} as const;
export const hidden = {
  type: "object",
  additionalProperties: false,
  required: ["projectIDs", "rev"],
  properties: { projectIDs: { type: "array", items: text }, rev: { type: "integer", minimum: 0 } },
} as const;
export const project = {
  type: "object",
  additionalProperties: false,
  required: ["id", "canonical", "time", "sandboxes"],
  properties: {
    id: text,
    canonical: text,
    vcs: text,
    name: { type: "string" },
    icon,
    commands: {
      type: "object",
      additionalProperties: false,
      properties: { start: { type: "string" } },
    },
    time: {
      type: "object",
      additionalProperties: false,
      required: ["created", "updated", "active"],
      properties: {
        created: { type: "number" },
        updated: { type: "number" },
        active: { type: "number" },
        archived: { type: "number" },
      },
    },
    sandboxes: { type: "array", items: { type: "string" } },
  },
} as const;
export const errors = {
  "projects.policy": {
    type: "object",
    additionalProperties: false,
    required: ["code"],
    properties: { code: text },
  },
} as const;
