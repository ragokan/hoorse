import { imageCut, toolImageNote, attachedImageNote } from "./budget";
import {
  applySpans,
  member,
  readSpans,
  stringMember,
  type Edit,
  type Node,
  type Span,
} from "./json-spans";

interface Slot {
  /** The image block, which a note replaces. */
  readonly block: Span;
  readonly cacheControl: Span | undefined;
  readonly note: string;
  readonly protected: boolean;
  /** Base64 characters. */
  readonly bytes: number;
}

export interface TrimResult {
  /** Images replaced with a note. */
  readonly removed: number;
  /** Image base64 characters before and after the cut. */
  readonly before: number;
  readonly after: number;
}

const items = (node: Node | undefined) => (node?.kind === "array" ? node.items : []);

function imageData(text: string, block: Node) {
  if (stringMember(text, block, "type") !== "image") return undefined;
  const source = member(block, "source");
  if (stringMember(text, source, "type") !== "base64") return undefined;
  const data = member(source, "data");
  return data?.kind === "string" ? data : undefined;
}

/**
 * Applies the image budget to an Anthropic Messages request body: images behind the cut become a
 * one-line text block that keeps the image's cache_control. The newest user message and the prompt that started the
 * turn (the newest user message without tool results) are protected. Images in a conversation
 * checkpoint's documents, claude-agent's way of replaying older history, are history and never
 * protected. Only the replaced spans change; every other byte of the body stays as it came.
 * Returns undefined when nothing changed, and throws NotJson for a body that is not JSON.
 */
export function budgetBody(
  text: string,
  options: { hard?: boolean } = {},
): { text: string; result: TrimResult } | undefined {
  if (!text.includes('"image"')) return undefined;
  const messages = member(readSpans(text), "messages");
  if (messages?.kind !== "array") return undefined;
  const tools = new Map<string, string>();
  let newest = -1;
  let prompt = -1;
  messages.items.forEach((message, index) => {
    const role = stringMember(text, message, "role");
    const content = items(member(message, "content"));
    if (role === "assistant")
      for (const block of content) {
        const id = stringMember(text, block, "id");
        if (stringMember(text, block, "type") === "tool_use" && id !== undefined)
          tools.set(id, stringMember(text, block, "name") ?? "tool");
      }
    if (role !== "user") return;
    newest = index;
    if (!content.some((block) => stringMember(text, block, "type") === "tool_result"))
      prompt = index;
  });
  const slots: Slot[] = [];
  const add = (block: Node, note: string, protect: boolean) => {
    const data = imageData(text, block);
    if (!data) return;
    slots.push({
      block,
      cacheControl: member(block, "cache_control"),
      note,
      protected: protect,
      bytes: data.end - data.start - 2,
    });
  };
  messages.items.forEach((message, index) => {
    if (stringMember(text, message, "role") !== "user") return;
    for (const block of items(member(message, "content"))) {
      const type = stringMember(text, block, "type");
      if (type === "image")
        add(block, attachedImageNote("attached image"), index === newest || index === prompt);
      else if (type === "document") {
        const source = member(block, "source");
        if (stringMember(text, source, "type") === "content")
          for (const inner of items(member(source, "content")))
            add(inner, attachedImageNote("earlier in the conversation"), false);
      } else if (type === "tool_result") {
        const tool = tools.get(stringMember(text, block, "tool_use_id") ?? "") ?? "tool";
        const note = toolImageNote(tool.replace(/^mcp__opencode__/, ""));
        for (const inner of items(member(block, "content"))) add(inner, note, index === newest);
      }
    }
  });
  const removed = imageCut(slots, options.hard);
  if (removed.size === 0) return undefined;
  const edits: Edit[] = [];
  let before = 0;
  let after = 0;
  slots.forEach((slot, position) => {
    before += slot.bytes;
    if (!removed.has(position)) {
      after += slot.bytes;
      return;
    }
    const cache = slot.cacheControl
      ? `,"cache_control":${text.slice(slot.cacheControl.start, slot.cacheControl.end)}`
      : "";
    edits.push({
      ...slot.block,
      text: `{"type":"text","text":${JSON.stringify(slot.note)}${cache}}`,
    });
  });
  return { text: applySpans(text, edits), result: { removed: removed.size, before, after } };
}
