// The `work.state` method, shared by the part that answers it and the TUI that asks. The JSON
// schemas mirror the types in ./shared.ts; the TS types stay the contract.
import type {
  BranchPr,
  CheckoutState,
  ChecksSummary,
  LinkedWorktree,
  LinkState,
  OtherCheckout,
  ProjectStatus,
  WorkStateRequest,
  WorkStateResponse,
} from "./shared";

export type { WorkStateRequest, WorkStateResponse };

/**
 * A schema that names every field of `T`. OpenCode drops a field the output schema does not declare, without an error:
 * a project Status was read from GitHub and never reached a card. With this, a field added to the type alone fails the type check.
 */
interface Declares<T> {
  properties: Record<keyof T, object>;
  [keyword: string]: unknown;
}

const text = { type: "string", minLength: 1 } as const;
const count = { type: "integer", minimum: 0 } as const;
const nullableText = { anyOf: [{ type: "string" }, { type: "null" }] } as const;
export const stateName = { enum: ["open", "draft", "merged", "closed"] } as const;

const checksSummary = {
  type: "object",
  additionalProperties: false,
  required: ["passed", "total", "state"],
  properties: {
    passed: count,
    total: count,
    state: { enum: ["pass", "fail", "pending"] },
    failed: { type: "array", maxItems: 3, items: { type: "string" } },
    failing: count,
  },
} as const satisfies Declares<ChecksSummary>;

const projectStatus = {
  type: "object",
  additionalProperties: false,
  required: ["status"],
  properties: { status: text, title: text, color: text },
} as const satisfies Declares<ProjectStatus>;

const linkState = {
  type: "object",
  additionalProperties: false,
  required: ["title", "state", "url", "fetched", "stale"],
  properties: {
    title: { type: "string" },
    state: stateName,
    url: { type: "string" },
    checks: checksSummary,
    review: { enum: ["approved", "changes", "required", "none"] },
    merge: {
      enum: ["ready", "checks", "review", "conflicts", "behind", "draft", "unknown"],
    },
    base: { type: "string" },
    head: { type: "string" },
    project: projectStatus,
    fetched: { type: "number", minimum: 0 },
    stale: { type: "boolean" },
  },
} as const satisfies Declares<LinkState>;

const branchPr = {
  type: "object",
  additionalProperties: false,
  required: ["ref", "number", "state", "url"],
  properties: {
    ref: text,
    number: { type: "integer", minimum: 1 },
    state: stateName,
    url: { type: "string" },
    title: text,
    checks: checksSummary,
  },
} as const satisfies Declares<BranchPr>;

const lineTotal = {
  type: "object",
  additionalProperties: false,
  required: ["added", "removed"],
  properties: { added: count, removed: count },
} as const;

const linkedWorktree = {
  type: "object",
  additionalProperties: false,
  required: ["path", "name", "branch", "ahead", "files"],
  properties: {
    path: text,
    name: text,
    branch: nullableText,
    ahead: count,
    files: count,
    behind: count,
    added: count,
    removed: count,
    total: lineTotal,
    pr: { anyOf: [branchPr, { type: "null" }] },
  },
} as const satisfies Declares<LinkedWorktree>;

const checkoutState = {
  type: "object",
  additionalProperties: false,
  required: [
    "path",
    "name",
    "rel",
    "branch",
    "upstream",
    "ahead",
    "behind",
    "files",
    "added",
    "removed",
  ],
  properties: {
    path: text,
    name: text,
    rel: text,
    branch: nullableText,
    upstream: nullableText,
    ahead: count,
    behind: count,
    files: count,
    added: count,
    removed: count,
    total: lineTotal,
    pr: branchPr,
    remote: text,
    worktrees: count,
    worktreeList: { type: "array", maxItems: 16, items: linkedWorktree },
  },
} as const satisfies Declares<CheckoutState>;

const otherCheckout = {
  type: "object",
  additionalProperties: false,
  required: ["path", "name", "rel", "branch"],
  properties: { path: text, name: text, rel: text, branch: nullableText, worktrees: count },
} as const satisfies Declares<OtherCheckout>;

const repoState = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "checkout"],
      properties: { kind: { const: "tree" }, checkout: checkoutState },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "root", "shown", "others"],
      properties: {
        kind: { const: "checkouts" },
        root: text,
        shown: { type: "array", items: checkoutState },
        others: { type: "array", items: otherCheckout },
      },
    },
  ],
} as const;

export const workPolicyErrors = {
  "work.policy": {
    type: "object",
    additionalProperties: false,
    required: ["code"],
    properties: { code: text },
  },
} as const;

export const workStateMethods = {
  "work.state": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["sessionID"],
      properties: { sessionID: { type: "string", minLength: 1 } },
    },
    output: {
      type: "object",
      additionalProperties: false,
      required: ["links", "repo", "gh"],
      properties: {
        links: { type: "object", additionalProperties: linkState },
        repo: { anyOf: [repoState, { type: "null" }] },
        gh: { enum: ["ok", "missing", "signed-out"] },
      },
    },
    errors: workPolicyErrors,
  },
} as const;

/** The method alone, for `client.rpc(…)`: the server registers it with the other areas' methods. */
export const WorkStateRpc = {
  id: "opencode-improved",
  methods: workStateMethods,
  events: {},
} as const;
