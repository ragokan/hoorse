// The `usage.sidebar.get` method, shared by the server part that answers it and the TUI that asks, and
// `openkodo.usage.get`, which Hoorse reads.
/** One line of the TUI's Usage section: a source and its windows, each a percent used. */
export interface UsageSource {
  id: "claude" | "opendesign" | "openkodo";
  label: string;
  unit: "percent";
  /** The Claude pool's enabled accounts and how many of them are eligible now. Only Claude has it. */
  pool?: { accounts: number; eligible: number };
  windows: { label: string; value: number | null }[];
}

const nullableNumber = { type: ["number", "null"] } as const;
const source = {
  type: "object",
  additionalProperties: false,
  required: ["id", "label", "unit", "windows"],
  properties: {
    id: { enum: ["claude", "opendesign", "openkodo"] },
    label: { type: "string" },
    unit: { enum: ["percent"] },
    pool: {
      type: "object",
      additionalProperties: false,
      required: ["accounts", "eligible"],
      properties: { accounts: { type: "number" }, eligible: { type: "number" } },
    },
    windows: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "value"],
        properties: { label: { type: "string" }, value: nullableNumber },
      },
    },
  },
} as const;
const meter = {
  type: "object",
  additionalProperties: false,
  required: ["percent", "limited", "resetsAt"],
  properties: {
    percent: { type: "number" },
    limited: { type: "boolean" },
    resetsAt: { type: "number" },
  },
} as const;
const openKodoQuota = {
  type: "object",
  additionalProperties: false,
  required: ["rolling", "weekly"],
  properties: { rolling: meter, weekly: meter },
} as const;
export const usageSidebarMethods = {
  "usage.sidebar.get": {
    input: { type: "object", additionalProperties: false },
    output: {
      type: "object",
      additionalProperties: false,
      required: ["sources"],
      properties: { sources: { type: "array", items: source } },
    },
  },
  /** OpenKodo's 5-hour and weekly windows as OpenCode Go meters; quota is null without a key. */
  "openkodo.usage.get": {
    input: { type: "object", additionalProperties: false },
    output: {
      type: "object",
      additionalProperties: false,
      required: ["quota"],
      properties: { quota: { anyOf: [openKodoQuota, { type: "null" }] } },
    },
  },
} as const;

/** The method alone, for `client.rpc(…)`: the server registers it with the other areas' methods. */
export const UsageSidebarRpc = {
  id: "opencode-improved",
  methods: usageSidebarMethods,
  events: {},
} as const;
