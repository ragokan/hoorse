import type { OpenCodePermission } from "./opencode-routes.js";

// UI RPCs include read-only POSTs, so the transport cannot infer writes from HTTP verbs alone.
export interface OpenCodeRpcMethod {
  permissions: readonly OpenCodePermission[];
  folder: "control" | "target";
  timeoutMs?: number;
}

// CONTRACTS §4.2: UI methods only. Internal plugin RPCs never cross the app tunnel.
export const openCodeRpcMethods = {
  "info.get": { permissions: ["daemon.read"], folder: "control" },
  "catalog.agent.list": { permissions: ["daemon.read"], folder: "target" },
  "catalog.model.list": { permissions: ["daemon.read"], folder: "target" },
  "catalog.model.default": { permissions: ["daemon.read"], folder: "target" },
  "catalog.provider.list": { permissions: ["daemon.read"], folder: "target" },
  "catalog.reference.list": { permissions: ["daemon.read"], folder: "target" },
  "config.read": { permissions: ["daemon.read"], folder: "control" },
  "config.write": { permissions: ["daemon.manage"], folder: "control" },
  // A reconnect can send the daemon's whole session inventory; the caller sets its own deadline.
  "sessions.pending.list": { permissions: ["session.read"], folder: "control", timeoutMs: 600_000 },
  "sessions.settlement": { permissions: ["session.read"], folder: "control" },
  "sessions.message_index": { permissions: ["session.read"], folder: "control" },
  "sessions.inspect_archive": {
    permissions: ["session.read"],
    folder: "control",
    timeoutMs: 60_000,
  },
  "sessions.archive": { permissions: ["session.write"], folder: "control", timeoutMs: 600_000 },
  "sessions.unarchive": { permissions: ["session.write"], folder: "control", timeoutMs: 600_000 },

  "ccproxy.quota.get": { permissions: ["daemon.read"], folder: "control" },
  // Check can renew a login, so it needs manage. cc-proxy itself bounds it at about a minute.
  "ccproxy.accounts.check": {
    permissions: ["daemon.manage"],
    folder: "control",
    timeoutMs: 70_000,
  },
  "marks.snapshot": { permissions: ["session.read"], folder: "control" },
  "marks.apply": { permissions: ["session.read", "session.write"], folder: "control" },
  "annotations.apply": { permissions: ["session.write"], folder: "control" },
  "edges.list": { permissions: ["session.read"], folder: "control" },
  "mcp.folder.get": { permissions: ["daemon.read"], folder: "target" },
  "mcp.folder.set": { permissions: ["session.write"], folder: "target" },
  "mcp.folder.reset": { permissions: ["session.write"], folder: "target" },
  "mcp.folder.reconnect": {
    permissions: ["session.write"],
    folder: "target",
    timeoutMs: 60_000,
  },
  "projects.update": { permissions: ["session.manage"], folder: "control" },
  "projects.list": { permissions: ["session.read"], folder: "control" },
  "projects.hide": { permissions: ["session.manage"], folder: "control" },
  "projects.hidden.list": { permissions: ["session.read"], folder: "control" },
  // The Work card's live state: gh and git reads, cached in the plugin.
  "work.state": { permissions: ["session.read"], folder: "control", timeoutMs: 30_000 },
  // The composer's `#` list and its send-time check: gh reads of the repositories in the session's folder.
  "work.search": { permissions: ["session.read"], folder: "control", timeoutMs: 20_000 },
  "work.resolve": { permissions: ["session.read"], folder: "control", timeoutMs: 10_000 },
} satisfies Readonly<Record<string, OpenCodeRpcMethod>>;
