// The session's prompt index (`promptSearchText`, `readPromptIndex`): every user message, 200 a page, oldest
// first, continuing after the last read page while the history epoch holds. Inbox prompts and those after a staged
// revert are left out (`useVisiblePromptIndex`).
import type { HostStore, InboxItem, MessageInfo } from "../../../core";
import type { ChatPrompt, ChatPromptIndex } from "./model";

export const MAX_PROMPT_SEARCH_TEXT = 16 * 1024;

type UserMessage = Extract<MessageInfo, { type: "user" }>;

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
export function promptSearchText(message: UserMessage): string {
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

export function promptOf(message: UserMessage): ChatPrompt {
  const text = promptSearchText(message);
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
 * Reads the prompt index (`message.list` with `type: "user"`). A kept index of the same epoch continues
 * from its last page's cursor, so a new prompt reads what follows instead of every prompt again.
 */
export async function readPromptIndex(input: {
  host: HostStore;
  sessionID: string;
  epoch: () => string;
  kept?: (ChatPromptIndex & { continuation?: string }) | null;
  signal?: AbortSignal;
}): Promise<ChatPromptIndex & { continuation?: string }> {
  const start = input.epoch();
  const kept = input.kept?.epoch === start ? input.kept : undefined;
  const prompts: ChatPrompt[] = kept ? [...kept.prompts] : [];
  const known = new Set(prompts.map((prompt) => prompt.messageID));
  let continuation = kept?.continuation;
  let cursor = continuation;
  do {
    const page = await input.host.api.listMessages(
      input.sessionID,
      { type: "user", limit: 200, ...(cursor ? { cursor } : { order: "asc" }) },
      input.signal,
    );
    input.signal?.throwIfAborted();
    // A page without a next cursor leaves the last nonempty page's cursor in place, so a later
    // read can see prompts that arrived after it. Skip the prompts already held there.
    for (const message of page.data) {
      if (message.type !== "user" || known.has(message.id)) continue;
      known.add(message.id);
      prompts.push(promptOf(message));
    }
    // An empty page has no cursor: the last nonempty page's is where the next read resumes.
    if (page.data.length) continuation = page.cursor.next ?? continuation;
    cursor = page.cursor.next ?? undefined;
  } while (cursor);
  if (start !== input.epoch()) throw new HistoryChangedError();
  return { epoch: start, prompts, continuation };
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
