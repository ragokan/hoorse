// The `usage.sidebar.get` method, shared by the server part that answers it and the TUI that asks.
/** One line of the TUI's Usage section: a source and its windows, each a percent used or dollars. */
export interface UsageSource {
  id: "claude" | "opendesign" | "azure";
  label: string;
  unit: "percent" | "usd";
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
    id: { enum: ["claude", "opendesign", "azure"] },
    label: { type: "string" },
    unit: { enum: ["percent", "usd"] },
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
} as const;

/** The method alone, for `client.rpc(…)`: the server registers it with the other areas' methods. */
export const UsageSidebarRpc = {
  id: "opencode-improved",
  methods: usageSidebarMethods,
  events: {},
} as const;
