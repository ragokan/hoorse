// The session's prompt index (`promptSearchText`, `readPromptIndex`): every user message and every automation
// wake, 200 a page, oldest first, continuing after the last read page while the history epoch holds. Inbox prompts
// and those after a staged revert are left out (`useVisiblePromptIndex`).
import { automationMarker, isAutomationWake, sessionOrigin } from "../../../core";
import type { HostStore, InboxItem, MessageInfo } from "../../../core";
import type { ChatPrompt, ChatPromptIndex } from "./model";

export const MAX_PROMPT_SEARCH_TEXT = 16 * 1024;

type UserMessage = Extract<MessageInfo, { type: "user" }>;
type SyntheticMessage = Extract<MessageInfo, { type: "synthetic" }>;
/** A prompt of the index: what the user sent, or what an automation woke the session with. */
type PromptMessage = UserMessage | SyntheticMessage;

/** A read index, with where each of the two paged reads resumes. */
export type KeptPromptIndex = ChatPromptIndex & { continuation?: string; wakeContinuation?: string };

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}
function string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.flatMap((entry) => (record(entry) ? [record(entry)!] : [])) : [];
}

/** What a prompt is searched by: its shown text, attachment names, agents, skills and review comments. */
export function promptSearchText(message: PromptMessage): string {
  const presentation = record(message.metadata);
  const raw = message as unknown as Record<string, unknown>;
  return [
    string(presentation?.displayText) ?? message.text,
    ...list(presentation?.attachments).flatMap((file) => (string(file.name) ? [string(file.name)!] : [])),
    ...list(raw.files)
      .filter((file) => !file.mention)
      .map((file) => string(file.name) || "Attachment"),
    ...list(raw.agents)
      .filter((agent) => !agent.mention)
      .map((agent) => `@${string(agent.name) ?? ""}`),
    ...list(raw.skills)
      .filter((skill) => !skill.mention)
      .map((skill) => string(skill.name) ?? string(skill.id) ?? ""),
    ...list(presentation?.comments).map(
      (comment) => string(comment.comment) || string(comment.text) || string(comment.subject) || string(comment.path),
    ),
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, MAX_PROMPT_SEARCH_TEXT);
}

/**
 * An automation's prompt leads with the timeline's label (`Automation: name`), which also makes it searchable. The
 * label stands alone for the compact quota-recovery prompt, whose text is fixed.
 */
export function promptOf(message: PromptMessage): ChatPrompt {
  const automation = automationMarker(message);
  const text = automation
    ? [automation.label, automation.compact ? "" : promptSearchText(message)].filter(Boolean).join(" · ")
    : promptSearchText(message);
  const preview = text.replace(/\s+/g, " ").trim();
  return {
    messageID: message.id,
    timestamp: new Date(message.time.created).toISOString(),
    preview: preview.length <= 120 ? preview : `${preview.slice(0, 119)}…`,
    text,
  };
}

export class HistoryChangedError extends Error {
  constructor() {
    super("Chat history changed");
  }
}

/**
 * One type's pages from `from` (or the oldest), 200 a page: the messages not yet `known` that belong in the
 * index, and the cursor the next read resumes at. A page without a next cursor leaves the last nonempty page's in
 * place, so a later read sees what arrived after it; the messages already held there are skipped.
 */
async function readPages(input: {
  host: HostStore;
  sessionID: string;
  type: "user" | "synthetic";
  from: string | undefined;
  known: Set<string>;
  signal?: AbortSignal;
}): Promise<{ fresh: PromptMessage[]; continuation: string | undefined }> {
  const fresh: PromptMessage[] = [];
  let continuation = input.from;
  let cursor = input.from;
  do {
    // Through the session's page budget: a page too large for the host is asked again in halves.
    const page = await input.host.readMessagePage(
      { sessionID: input.sessionID, type: input.type, limit: 200, ...(cursor ? { cursor } : { order: "asc" }) },
      input.signal,
    );
    input.signal?.throwIfAborted();
    for (const message of page.data) {
      // A synthetic message is a prompt only when an automation sent it; another chat's message is not one.
      const prompt = input.type === "user" ? message.type === "user" && !sessionOrigin(message.metadata) : isAutomationWake(message);
      if (!prompt || input.known.has(message.id)) continue;
      input.known.add(message.id);
      fresh.push(message as PromptMessage);
    }
    // An empty page has no cursor: the last nonempty page's is where the next read resumes.
    if (page.data.length) continuation = page.cursor.next ?? continuation;
    cursor = page.cursor.next ?? undefined;
  } while (cursor);
  return { fresh, continuation };
}

/** Two oldest-first lists as one, by creation time; a tie keeps the user's prompt first. */
function mergeByCreated(users: PromptMessage[], wakes: PromptMessage[]): PromptMessage[] {
  if (!wakes.length) return users;
  const merged: PromptMessage[] = [];
  let user = 0;
  let wake = 0;
  while (user < users.length && wake < wakes.length)
    merged.push(wakes[wake]!.time.created < users[user]!.time.created ? wakes[wake++]! : users[user++]!);
  return merged.concat(users.slice(user), wakes.slice(wake));
}

/**
 * Reads the prompt index: `message.list` filters by one `type` (OpenCode 2.6.1 takes no list of types and
 * no metadata filter), so the user messages and the synthetic messages page separately, side by side, and the
 * automation wakes are kept from the second. A kept index of the same epoch continues from each read's cursor,
 * so a new prompt reads what follows instead of every prompt again.
 */
export async function readPromptIndex(input: {
  host: HostStore;
  sessionID: string;
  epoch: () => string;
  kept?: KeptPromptIndex | null;
  signal?: AbortSignal;
}): Promise<KeptPromptIndex> {
  const start = input.epoch();
  const kept = input.kept?.epoch === start ? input.kept : undefined;
  const prompts: ChatPrompt[] = kept ? [...kept.prompts] : [];
  const known = new Set(prompts.map((prompt) => prompt.messageID));
  const read = (type: "user" | "synthetic", from: string | undefined) =>
    readPages({ host: input.host, sessionID: input.sessionID, type, from, known, signal: input.signal });
  const [users, wakes] = await Promise.all([read("user", kept?.continuation), read("synthetic", kept?.wakeContinuation)]);
  if (start !== input.epoch()) throw new HistoryChangedError();
  for (const message of mergeByCreated(users.fresh, wakes.fresh)) prompts.push(promptOf(message));
  return { epoch: start, prompts, continuation: users.continuation, wakeContinuation: wakes.continuation };
}

/**
 * Whether a prompt survives a staged revert (promptBeforeRevert). IDs do not sort in
 * transcript order (queued prompts keep admission IDs, automation prompts are msg_aut_*), so
 * cut at the boundary's place: in the prompt index when it is a prompt there, else in the
 * loaded transcript (an assistant or part boundary). A prompt the transcript has not loaded sits
 * before the loaded window, hence before a boundary loaded in it. The loaded messages are the
 * newest ones, so a boundary they lack is older than each of them: a loaded prompt follows it.
 * Only a prompt and a boundary that are both unloaded are left to ID order.
 */
function promptBeforeRevert(input: {
  messageID: string;
  promptPosition: number;
  promptBoundary: number;
  transcriptIDs: readonly string[];
  revertMessageID: string | undefined;
}): boolean {
  const { messageID, promptPosition, promptBoundary, transcriptIDs, revertMessageID } = input;
  if (!revertMessageID) return true;
  if (promptBoundary >= 0) return promptPosition < promptBoundary;
  const boundaryPosition = transcriptIDs.indexOf(revertMessageID);
  if (boundaryPosition < 0) return !transcriptIDs.includes(messageID) && messageID < revertMessageID;
  const position = transcriptIDs.indexOf(messageID);
  return position < 0 || position < boundaryPosition;
}

/** The index without inbox prompts (not delivered yet) and prompts a staged revert removes. */
export function visiblePromptIndex(
  index: ChatPromptIndex | null | undefined,
  inbox: readonly InboxItem[],
  revert: { messageID?: string } | undefined,
  transcriptIDs: readonly string[] = [],
): ChatPromptIndex | null {
  if (!index) return null;
  const pending = new Set(inbox.map((item) => item.id));
  const promptBoundary = revert?.messageID
    ? index.prompts.findIndex((prompt) => prompt.messageID === revert.messageID)
    : -1;
  return {
    ...index,
    prompts: index.prompts.filter(
      (prompt, position) =>
        !pending.has(prompt.messageID) &&
        promptBeforeRevert({
          messageID: prompt.messageID,
          promptPosition: position,
          promptBoundary,
          transcriptIDs,
          revertMessageID: revert?.messageID,
        }),
    ),
  };
}
