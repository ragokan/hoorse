export const text = { type: "string", minLength: 1, maxLength: 4096 } as const;
export const hidden = {
  type: "object",
  additionalProperties: false,
  required: ["projectIDs", "rev"],
  properties: { projectIDs: { type: "array", items: text }, rev: { type: "integer", minimum: 0 } },
} as const;
export const errors = {
  "projects.policy": {
    type: "object",
    additionalProperties: false,
    required: ["code"],
    properties: { code: text },
  },
} as const;
