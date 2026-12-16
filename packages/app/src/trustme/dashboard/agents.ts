// The agents the Dashboard and Inbox show: `trustme.agents.list` as the brief's contract sends it (an owner, the people
// it is shared with, and the activity the Inbox and cards read). agents/types.ts still models the older `private` rule
// for the sidebar and the share sheet; this file reads the newer fields and ignores that one.
import type { OpenCodeApi } from "../../core";

export interface AgentActivity {
  /** The last message of the main conversation, plain text (≤ 140 characters from the daemon). */
  lastMessage?: { text: string; time: number; role: "user" | "assistant"; author?: string };
  /** A turn is in progress in the main session. */
  running: boolean;
  /** Pending permission requests and questions in the agent's sessions. */
  needsYou: number;
  /** Assistant messages in the main session newer than the caller's last read. */
  unread: number;
}

export interface DashboardAgent {
  directory: string;
  name: string;
  icon?: { override?: string; color?: string };
  /** The person who owns the agent (exactly one). */
  owner: string;
  /** Person ids the owner shared the agent with, besides the owner. */
  sharedWith: string[];
  mainSessionId?: string;
  activity: AgentActivity;
}

/** Two folders are one agent: trailing slashes don't tell them apart. */
export function sameFolder(a: string, b: string): boolean {
  return a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
}

export const NO_ACTIVITY: AgentActivity = { running: false, needsYou: 0, unread: 0 };

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseLastMessage(value: unknown): AgentActivity["lastMessage"] | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const body = text(row.text);
  if (body === undefined || typeof row.time !== "number" || (row.role !== "user" && row.role !== "assistant"))
    return undefined;
  const author = text(row.author);
  return { text: body, time: row.time, role: row.role, ...(author ? { author } : {}) };
}

function parseIcon(value: unknown): DashboardAgent["icon"] {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const override = text(row.override);
  const color = text(row.color);
  return override || color ? { ...(override ? { override } : {}), ...(color ? { color } : {}) } : undefined;
}

/** One agent of a list reply, or undefined when the row is malformed. */
export function parseDashboardAgent(value: unknown): DashboardAgent | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const directory = text(row.directory);
  const name = text(row.name);
  if (!directory || !name) return undefined;
  const activity = row.activity && typeof row.activity === "object" ? (row.activity as Record<string, unknown>) : {};
  const lastMessage = parseLastMessage(activity.lastMessage);
  const icon = parseIcon(row.icon);
  const mainSessionId = text(row.mainSessionId);
  return {
    directory,
    name,
    ...(icon ? { icon } : {}),
    owner: text(row.owner) ?? "",
    sharedWith: Array.isArray(row.sharedWith)
      ? row.sharedWith.filter((id): id is string => typeof id === "string" && id.length > 0)
      : [],
    ...(mainSessionId ? { mainSessionId } : {}),
    activity: {
      ...(lastMessage ? { lastMessage } : {}),
      running: activity.running === true,
      needsYou: count(activity.needsYou),
      unread: count(activity.unread),
    },
  };
}

function unwrap(value: unknown): unknown {
  return value && typeof value === "object" && !Array.isArray(value) && "payload" in value
    ? (value as { payload: unknown }).payload
    : value;
}

export async function readDashboardAgents(api: OpenCodeApi, signal?: AbortSignal): Promise<DashboardAgent[]> {
  const reply = unwrap(await api.rpc<unknown>("trustme.agents.list", {}, undefined, signal));
  const rows =
    reply && typeof reply === "object" && !Array.isArray(reply) ? (reply as { agents?: unknown }).agents : undefined;
  if (!Array.isArray(rows)) throw new Error("The Trustme daemon returned an unexpected agent list.");
  const agents: DashboardAgent[] = [];
  for (const row of rows) {
    const agent = parseDashboardAgent(row);
    if (agent) agents.push(agent);
  }
  return agents;
}

/** `trustme.agent.read`: marks the agent's main conversation read for the caller. */
export async function markAgentRead(api: OpenCodeApi, directory: string): Promise<void> {
  await api.rpc<unknown>("trustme.agent.read", { directory });
}
