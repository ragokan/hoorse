type PolicyCode =
  | "bad_request"
  | "stale_rev"
  | "invalid_side_chat"
  | "session_not_found"
  | "invalid_annotation"
  | "marks_unavailable"
  | "not_pinnable"
  | "pin_limit"
  | "not_idle"
  | "stale_stay";

export class AnnotationError extends Error {
  constructor(
    readonly code: PolicyCode,
    message: string = code,
  ) {
    super(message);
  }
}

export const text = { type: "string", minLength: 1 } as const;
export const revision = { type: "integer", minimum: 0 } as const;
export const empty = { type: "object", additionalProperties: false } as const;
const error = {
  type: "object",
  additionalProperties: false,
  required: ["code"],
  properties: { code: text },
} as const;
export const policyErrors = { "annotations.policy": error } as const;
