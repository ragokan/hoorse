// The Board's methods, shared by the part that answers them and the app that asks. The JSON schemas mirror
// ./shared.ts and are complete: every field, optional ones too, with no extras admitted.
import { stateName } from "../work/rpc";
import { BOARD } from "./shared";

const text = { type: "string" } as const;
const name = { type: "string", minLength: 1 } as const;
const count = { type: "integer", minimum: 0 } as const;
const epoch = { type: "number", minimum: 0 } as const;
const ghState = { enum: ["ok", "missing", "signed-out"] } as const;
const strings = { type: "array", items: text } as const;
const nullableText = { anyOf: [text, { type: "null" }] } as const;
const kind = { enum: ["issue", "pr"] } as const;
const review = { enum: ["approved", "changes", "required", "none"] } as const;

const checksSummary = {
  type: "object",
  additionalProperties: false,
  required: ["passed", "total", "state"],
  properties: {
    passed: count,
    total: count,
    state: { enum: ["pass", "fail", "pending"] },
    failed: { type: "array", maxItems: 3, items: text },
    failing: count,
  },
} as const;

const pullReview = {
  type: "object",
  additionalProperties: false,
  required: ["author", "bot", "state", "submitted"],
  properties: {
    author: text,
    bot: { type: "boolean" },
    state: { enum: ["approved", "changes", "commented", "dismissed"] },
    submitted: epoch,
  },
} as const;

const prRef = {
  type: "object",
  additionalProperties: false,
  required: ["ref", "state"],
  properties: { ref: name, state: stateName, checks: checksSummary, review, author: text },
} as const;

const itemProperties = {
  ref: name,
  kind,
  number: { type: "integer", minimum: 1 },
  repo: name,
  title: text,
  url: text,
  state: stateName,
  author: text,
  assignees: strings,
  labels: strings,
  comments: count,
  updated: epoch,
  closed: epoch,
  checks: checksSummary,
  review,
  merge: { enum: ["ready", "checks", "review", "conflicts", "behind", "draft", "unknown"] },
  added: count,
  removed: count,
  requested: { type: "array", maxItems: 5, items: text },
  viewerReview: { enum: ["approved", "changes", "commented"] },
  unresolved: count,
  closes: { type: "array", maxItems: 3, items: name },
  closedBy: { type: "array", maxItems: 3, items: prRef },
  project: {
    type: "object",
    additionalProperties: false,
    required: ["status"],
    properties: { status: text, title: text, color: text },
  },
  reviews: { type: "array", maxItems: 10, items: pullReview },
} as const;
const itemRequired = [
  "ref",
  "kind",
  "number",
  "repo",
  "title",
  "url",
  "state",
  "assignees",
  "labels",
  "comments",
  "updated",
] as const;

const boardItem = {
  type: "object",
  additionalProperties: false,
  required: itemRequired,
  properties: itemProperties,
} as const;

const boardDraft = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "title", "updated", "assignees"],
  properties: { kind: { const: "draft" }, title: text, updated: epoch, assignees: strings },
} as const;

const mineEntry = {
  type: "object",
  additionalProperties: false,
  required: ["item", "group", "reason"],
  properties: {
    item: boardItem,
    group: { enum: ["needs", "waiting", "approved", "shipped"] },
    reason: {
      enum: [
        "review-requested",
        "changes-requested",
        "checks-failing",
        "unresolved",
        "ready",
        "assigned",
        "checks-running",
        "draft",
        "waits-on",
        "in-review",
        "approved-by-you",
        "merged",
        "done",
      ],
    },
    waitsOn: name,
    parent: name,
  },
} as const;

const column = {
  type: "object",
  additionalProperties: false,
  required: ["option", "name", "count", "mine"],
  properties: { option: nullableText, name: text, color: text, count, mine: count },
} as const;

const projectInfo = {
  type: "object",
  additionalProperties: false,
  required: ["id", "owner", "number", "title", "url", "statusField", "canWrite"],
  properties: {
    id: text,
    owner: text,
    number: { type: "integer", minimum: 1 },
    title: text,
    url: text,
    statusField: nullableText,
    canWrite: { type: "boolean" },
  },
} as const;

const comment = {
  type: "object",
  additionalProperties: false,
  required: ["author", "bot", "body", "created", "url"],
  properties: { author: text, bot: { type: "boolean" }, body: text, created: epoch, url: text },
} as const;

const check = {
  type: "object",
  additionalProperties: false,
  required: ["name", "state"],
  properties: {
    name: text,
    state: { enum: ["pass", "fail", "pending", "skipped"] },
    seconds: count,
    url: text,
  },
} as const;

const option = {
  type: "object",
  additionalProperties: false,
  required: ["id", "name"],
  properties: { id: name, name: text, color: text },
} as const;

const itemProject = {
  type: "object",
  additionalProperties: false,
  required: ["projectId", "itemId", "title", "url", "statusField", "option", "options", "canWrite"],
  properties: {
    projectId: name,
    itemId: name,
    title: text,
    url: text,
    statusField: nullableText,
    option: nullableText,
    options: { type: "array", items: option },
    canWrite: { type: "boolean" },
  },
} as const;

const pull = {
  type: "object",
  additionalProperties: false,
  required: ["item", "checkRuns", "reviews"],
  properties: {
    item: boardItem,
    head: text,
    base: text,
    files: count,
    checkRuns: { type: "array", items: check },
    reviews: { type: "array", items: pullReview },
    body: { type: "string", maxLength: BOARD.pullBodyMaxBytes },
  },
} as const;

const itemDetail = {
  type: "object",
  additionalProperties: false,
  required: [
    ...itemRequired,
    "id",
    "body",
    "bodyClipped",
    "thread",
    "projects",
    "subscription",
    "canSubscribe",
    "canUpdate",
  ],
  properties: {
    ...itemProperties,
    id: name,
    body: text,
    bodyClipped: { type: "boolean" },
    thread: { type: "array", maxItems: BOARD.commentsLast, items: comment },
    projects: { type: "array", items: itemProject },
    subscription: { enum: ["subscribed", "unsubscribed", "ignored", null] },
    canSubscribe: { type: "boolean" },
    canUpdate: { type: "boolean" },
    pull,
  },
} as const;

const minePolicy = {
  type: "object",
  additionalProperties: false,
  required: ["assigned", "authored", "reviews"],
  properties: {
    assigned: { type: "boolean" },
    authored: { type: "boolean" },
    reviews: { type: "boolean" },
  },
} as const;

const repoSource = {
  type: "object",
  additionalProperties: false,
  required: ["repo", "prs"],
  properties: {
    repo: { type: "string", minLength: 1, maxLength: 200 },
    prs: { enum: ["all", "mine"] },
  },
} as const;
// A count or spelling `board.sources.set` refuses is its `invalid_input`, not the schema's (PLAN-v2 §1.2).
const repoSources = {
  anyOf: [{ type: "array", maxItems: 100, items: repoSource }, { type: "null" }],
} as const;

const sources = {
  type: "object",
  additionalProperties: false,
  required: ["v", "rev", "project", "suggested", "mine"],
  properties: {
    v: { const: 1 },
    rev: count,
    project: nullableText,
    suggested: nullableText,
    mine: minePolicy,
    repos: repoSources,
    owners: { type: "array", maxItems: BOARD.ownersMax, items: name },
    refresh: { type: "boolean" },
  },
} as const;

const written = {
  type: "object",
  additionalProperties: false,
  required: ["ok"],
  properties: { ok: { const: true } },
} as const;

const ref = { type: "string", minLength: 1, maxLength: 300 } as const;

const filter = {
  type: "object",
  additionalProperties: false,
  properties: {
    text: { type: "string", maxLength: 500 },
    labels: { type: "array", maxItems: 100, items: text },
    assignees: { type: "array", maxItems: 100, items: text },
  },
} as const;

const facet = {
  type: "object",
  additionalProperties: false,
  required: ["value", "count"],
  properties: { value: text, count },
} as const;
const facets = {
  type: "object",
  additionalProperties: false,
  required: ["labels", "assignees"],
  properties: {
    labels: { type: "array", items: facet },
    assignees: { type: "array", items: facet },
  },
} as const;

const pipelinePull = {
  type: "object",
  additionalProperties: false,
  required: ["item", "stage", "requestedFromYou", "reviews"],
  properties: {
    item: boardItem,
    stage: { enum: ["draft", "changes", "failing", "approved", "review"] },
    requestedFromYou: { type: "boolean" },
    reviews: { type: "array", maxItems: 5, items: pullReview },
  },
} as const;

const pullRepo = {
  type: "object",
  additionalProperties: false,
  required: ["repo", "prs", "open", "mine", "truncated", "pulls"],
  properties: {
    repo: name,
    prs: { enum: ["all", "mine"] },
    open: count,
    mine: count,
    truncated: { type: "boolean" },
    pulls: { type: "array", maxItems: BOARD.pullsFirst, items: pipelinePull },
    error: text,
  },
} as const;

const avatar = {
  type: "object",
  additionalProperties: false,
  required: ["mime", "data"],
  properties: {
    mime: { enum: ["image/png", "image/jpeg", "image/gif", "image/webp"] },
    // Base64 of at most avatarMaxBytes.
    data: { type: "string", minLength: 1, maxLength: Math.ceil(BOARD.avatarMaxBytes / 3) * 4 },
  },
} as const;

export const boardPolicyErrors = {
  "board.policy": {
    type: "object",
    additionalProperties: false,
    required: ["code"],
    properties: { code: name },
  },
} as const;
const errors = boardPolicyErrors;

export const boardMethods = {
  "board.mine": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["since"],
      properties: { since: epoch },
    },
    output: {
      type: "object",
      additionalProperties: false,
      required: ["gh", "login", "fetched", "stale", "entries", "repos"],
      properties: {
        gh: ghState,
        login: nullableText,
        fetched: epoch,
        stale: { type: "boolean" },
        entries: { type: "array", items: mineEntry },
        repos: count,
        error: text,
      },
    },
    errors,
  },
  "board.project": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["project"],
      properties: { project: ref, expand: { type: "string", maxLength: 100 }, filter },
    },
    output: {
      type: "object",
      additionalProperties: false,
      required: [
        "gh",
        "login",
        "fetched",
        "stale",
        "scope",
        "project",
        "columns",
        "items",
        "total",
        "truncated",
      ],
      properties: {
        gh: ghState,
        login: nullableText,
        fetched: epoch,
        stale: { type: "boolean" },
        scope: { enum: ["ok", "missing"] },
        project: { anyOf: [projectInfo, { type: "null" }] },
        columns: { type: "array", items: column },
        items: {
          type: "array",
          maxItems: BOARD.projectMaxItems,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "option", "item"],
            properties: {
              id: name,
              option: nullableText,
              item: { anyOf: [boardItem, boardDraft] },
            },
          },
        },
        total: count,
        truncated: { type: "boolean" },
        error: text,
        facets,
        matched: count,
      },
    },
    errors,
  },
  "board.item": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["ref"],
      properties: { ref },
    },
    output: {
      type: "object",
      additionalProperties: false,
      required: ["gh", "login", "fetched", "item"],
      properties: {
        gh: ghState,
        login: nullableText,
        fetched: epoch,
        item: { anyOf: [itemDetail, { type: "null" }] },
        error: text,
      },
    },
    errors,
  },
  "board.folders": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["folders"],
      properties: { folders: { type: "array", maxItems: BOARD.maxFolders, items: name } },
    },
    output: {
      type: "object",
      additionalProperties: false,
      required: ["gh", "repos"],
      properties: {
        gh: ghState,
        repos: { type: "object", additionalProperties: strings },
      },
    },
    errors,
  },
  "board.sources.get": {
    input: { type: "object", additionalProperties: false, properties: {} },
    output: sources,
    errors,
  },
  "board.sources.set": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["sources", "rev"],
      properties: {
        sources: {
          type: "object",
          additionalProperties: false,
          required: ["project", "mine"],
          properties: { project: nullableText, mine: minePolicy, repos: repoSources },
        },
        rev: count,
      },
    },
    output: sources,
    errors,
  },
  "board.status.set": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["projectId", "itemId", "fieldId", "optionId"],
      properties: { projectId: name, itemId: name, fieldId: name, optionId: name },
    },
    output: written,
    errors,
  },
  "board.assign": {
    input: { type: "object", additionalProperties: false, required: ["ref"], properties: { ref } },
    output: written,
    errors,
  },
  "board.subscribe": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["ref", "on"],
      properties: { ref, on: { type: "boolean" } },
    },
    output: written,
    errors,
  },
  "board.link": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["sessionID", "ref", "kind", "title"],
      properties: { sessionID: name, ref, kind, title: text },
    },
    output: written,
    errors,
  },
  // A list over refsMax, or a ref that isn't canonical, is refused `invalid_input` by the method (PLAN-v2 §1.2).
  "board.items": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["refs"],
      properties: { refs: { type: "array", maxItems: 1000, items: ref } },
    },
    output: {
      type: "object",
      additionalProperties: false,
      required: ["gh", "login", "fetched", "stale", "items"],
      properties: {
        gh: ghState,
        login: nullableText,
        fetched: epoch,
        stale: { type: "boolean" },
        items: { type: "object", additionalProperties: { anyOf: [boardItem, { type: "null" }] } },
        error: text,
      },
    },
    errors,
  },
  "board.pulls": {
    input: { type: "object", additionalProperties: false, properties: {} },
    output: {
      type: "object",
      additionalProperties: false,
      required: ["gh", "login", "fetched", "stale", "derived", "repos"],
      properties: {
        gh: ghState,
        login: nullableText,
        fetched: epoch,
        stale: { type: "boolean" },
        derived: { type: "boolean" },
        repos: { type: "array", maxItems: BOARD.maxRepos, items: pullRepo },
        error: text,
      },
    },
    errors,
  },
  // A list over avatarsMax is refused `invalid_input` by the method.
  "board.avatars": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["logins"],
      properties: {
        logins: {
          type: "array",
          maxItems: 1000,
          items: { type: "string", minLength: 1, maxLength: 100 },
        },
      },
    },
    output: {
      type: "object",
      additionalProperties: false,
      required: ["gh", "avatars"],
      properties: {
        gh: ghState,
        avatars: { type: "object", additionalProperties: { anyOf: [avatar, { type: "null" }] } },
      },
    },
    errors,
  },
} as const;
