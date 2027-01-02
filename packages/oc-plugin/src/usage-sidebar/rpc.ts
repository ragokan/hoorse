// The `usage.sidebar.get` method, shared by the server part that answers it and the TUI that asks, and
// `openkodo.usage.get` and `opendesign.usage.get`, which Hoorse reads.
import { answer } from "../runtime/rpc";
import type { OpenDesignQuota } from "./opendesign";
import type { OpenKodoQuota } from "./openkodo";

/** One line of the TUI's Usage section: a source and its windows, each a percent used. */
export interface UsageSource {
  id: "claude" | "opendesign" | "openkodo";
  label: string;
  unit: "percent";
  /** The Claude pool's enabled accounts and how many of them are eligible now. Only Claude has it. */
  pool?: { accounts: number; eligible: number };
  windows: { label: string; value: number | null }[];
}

export const usageSidebarMethods = {
  "usage.sidebar.get": {
    input: { type: "object", additionalProperties: false },
    output: answer<{ sources: UsageSource[] }>(),
  },
  /** OpenKodo's 5-hour and weekly windows as OpenCode Go meters; quota is null without a key. */
  "openkodo.usage.get": {
    input: { type: "object", additionalProperties: false },
    output: answer<{ quota: OpenKodoQuota | null }>(),
  },
  /** The OpenDesign card's reading (`readOpenDesignCard`); quota is null without an account. */
  "opendesign.usage.get": {
    input: { type: "object", additionalProperties: false },
    output: answer<{ quota: OpenDesignQuota | null; failed?: string }>(),
  },
} as const;

/** The method alone, for `client.rpc(…)`: the server registers it with the other areas' methods. */
export const UsageSidebarRpc = {
  id: "opencode-improved",
  methods: usageSidebarMethods,
  events: {},
} as const;
