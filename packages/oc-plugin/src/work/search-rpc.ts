// The `work.search` and `work.resolve` methods of the composer's `#` shortcut. The JSON schemas mirror
// the types in ./search-shared.ts; the TS types stay the contract.
import { HASH_SEARCH } from "./search-shared";
import { stateName, workPolicyErrors } from "./rpc";

const text = { type: "string", minLength: 1 } as const;
const count = { type: "integer", minimum: 0 } as const;
const ghState = { enum: ["ok", "missing", "signed-out"] } as const;

const hashItem = {
  type: "object",
  additionalProperties: false,
  required: ["repo", "number", "kind", "state", "title", "url"],
  properties: {
    repo: text,
    number: { type: "integer", minimum: 1 },
    kind: { enum: ["issue", "pr"] },
    state: stateName,
    title: { type: "string" },
    url: text,
  },
} as const;

export const workSearchMethods = {
  "work.search": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        // One of the two: the session's folder is read, or the absolute `folder` on the host.
        sessionID: text,
        folder: text,
        query: { type: "string", maxLength: 100 },
      },
    },
    output: {
      type: "object",
      additionalProperties: false,
      required: ["gh", "repos", "searched", "failed", "items"],
      properties: {
        gh: ghState,
        repos: count,
        searched: count,
        failed: count,
        items: { type: "array", maxItems: HASH_SEARCH.maxItems, items: hashItem },
      },
    },
    errors: workPolicyErrors,
  },
  "work.resolve": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["sessionID", "numbers"],
      properties: {
        sessionID: text,
        numbers: {
          type: "array",
          maxItems: HASH_SEARCH.maxNumbers,
          items: { type: "integer", minimum: 1 },
        },
      },
    },
    output: {
      type: "object",
      additionalProperties: false,
      required: ["gh", "repos", "complete", "refs"],
      properties: {
        gh: ghState,
        repos: count,
        complete: { type: "boolean" },
        refs: {
          type: "object",
          additionalProperties: { type: "array", items: hashItem },
        },
      },
    },
    errors: workPolicyErrors,
  },
} as const;
