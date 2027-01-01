// Trustme's agents as the app reads them from `trustme.agents.list` and `trustme.agent.*`.
import { isRecord } from "@hoorse/protocol/guards";
import type { AgentActivity, AgentIcon, AgentView, LastMessage } from "@hoorse/protocol/trustme/views";
import type { PeopleListPayload } from "../people/types";
import { listed } from "../requests/words";

export type { AgentView };

export interface ShareAgentInput {
  directory: string;
  sharedWith: string[];
}

/** Two folders are the same agent: trailing slashes do not tell them apart. */
export function sameDirectory(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  return a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
}

/** The tail of an agent folder, for stable test ids and keys. */
export function agentKey(agent: Pick<AgentView, "directory" | "name">): string {
  const tail = agent.directory.replace(/\/+$/, "").split("/").pop();
  return tail || agent.name;
}

/** Who can read the agent's chats: "Only you can read this", "You and Sam can read this". Empty until the people are known. */
export function readersLine(agent: Pick<AgentView, "owner" | "sharedWith">, people: PeopleListPayload | undefined): string {
  if (!people) return "";
  const readers = people.people.filter((person) => person.id === agent.owner || agent.sharedWith.includes(person.id));
  const names = [...(readers.some((person) => person.id === people.me) ? ["You"] : []), ...readers.filter((person) => person.id !== people.me).map((person) => person.name)];
  if (names.length === 0) return "";
  return (names.length === 1 ? "Only " + (names[0] === "You" ? "you" : names[0]) : listed(names)) + " can read this";
}

function parseIcon(row: unknown): AgentIcon | undefined {
  if (!isRecord(row)) return undefined;
  const icon: AgentIcon = {};
  if (typeof row.override === "string" && row.override) icon.override = row.override;
  if (typeof row.color === "string" && row.color) icon.color = row.color;
  if (typeof row.picture === "string" && row.picture) icon.picture = row.picture;
  return icon.override || icon.color || icon.picture ? icon : undefined;
}

const NO_ACTIVITY: AgentActivity = { running: false, needsYou: 0, unread: 0 };

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function parseLastMessage(row: unknown): LastMessage | undefined {
  if (!isRecord(row) || typeof row.text !== "string" || typeof row.time !== "number" || !Number.isFinite(row.time)) return undefined;
  const author = typeof row.author === "string" && row.author ? row.author : undefined;
  return { text: row.text, time: row.time, role: row.role === "user" ? "user" : "assistant", ...(author ? { author } : {}) };
}

function parseActivity(row: unknown): AgentActivity {
  if (!isRecord(row)) return NO_ACTIVITY;
  const lastMessage = parseLastMessage(row.lastMessage);
  return {
    ...(lastMessage ? { lastMessage } : {}),
    running: row.running === true,
    needsYou: count(row.needsYou),
    unread: count(row.unread),
  };
}

/** One agent from a list reply, or undefined when the row is malformed. */
export function parseAgentView(row: unknown): AgentView | undefined {
  if (!isRecord(row) || typeof row.directory !== "string" || !row.directory || typeof row.name !== "string" || !row.name) return undefined;
  const icon = parseIcon(row.icon);
  const mainSessionId = typeof row.mainSessionId === "string" && row.mainSessionId ? row.mainSessionId : undefined;
  return {
    directory: row.directory,
    name: row.name,
    ...(icon ? { icon } : {}),
    owner: typeof row.owner === "string" ? row.owner : "",
    sharedWith: Array.isArray(row.sharedWith) ? row.sharedWith.filter((id): id is string => typeof id === "string" && id.length > 0) : [],
    ...(mainSessionId ? { mainSessionId } : {}),
    activity: parseActivity(row.activity),
  };
}
