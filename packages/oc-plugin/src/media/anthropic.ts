import { imageCut, toolImageNote, attachedImageNote } from "./budget";
import { downscale } from "./downscale";
import {
  applySpans,
  member,
  readSpans,
  stringMember,
  stringValue,
  type Edit,
  type Node,
  type Span,
} from "./json-spans";

interface Slot {
  /** The image block, which a note replaces. */
  readonly block: Span;
  readonly data: Span;
  readonly media: Span | undefined;
  readonly cacheControl: Span | undefined;
  readonly note: string;
  readonly protected: boolean;
  /** Base64 characters before and after the downscale. */
  readonly original: number;
  bytes: number;
  /** Replacement for the `data` and `media_type` values, when the downscale changed them. */
  resized?: { readonly base64: string; readonly mime: string };
}

export interface TrimResult {
  /** Images replaced with a note. */
  readonly removed: number;
  /** Image base64 characters before and after the downscale and the cut. */
  readonly before: number;
  readonly after: number;
}

const items = (node: Node | undefined) => (node?.kind === "array" ? node.items : []);

function imageBlock(text: string, block: Node) {
  if (stringMember(text, block, "type") !== "image") return undefined;
  const source = member(block, "source");
  if (stringMember(text, source, "type") !== "base64") return undefined;
  const data = member(source, "data");
  if (data?.kind !== "string") return undefined;
  return { data, media: member(source, "media_type") };
}

/**
 * Applies the image budget to an Anthropic Messages request body: every image is downscaled (a
 * large screenshot goes as a smaller JPEG), and images behind the cut become a one-line text block
 * that keeps the image's cache_control. The newest user message and the prompt that started the
 * turn (the newest user message without tool results) are protected. Images in a conversation
 * checkpoint's documents, claude-agent's way of replaying older history, are history and never
 * protected. Only the replaced spans change; every other byte of the body stays as it came.
 * Returns undefined when nothing changed, and throws NotJson for a body that is not JSON.
 */
export async function budgetBody(
  text: string,
  options: { hard?: boolean } = {},
): Promise<{ text: string; result: TrimResult } | undefined> {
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
    const image = imageBlock(text, block);
    if (!image) return;
    const cacheControl = member(block, "cache_control");
    const original = image.data.end - image.data.start - 2;
    slots.push({
      block,
      data: image.data,
      media: image.media?.kind === "string" ? image.media : undefined,
      cacheControl,
      note,
      protected: protect,
      original,
      bytes: original,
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
  if (slots.length === 0) return undefined;
  for (const slot of slots) {
    const mime = slot.media && stringValue(text, slot.media);
    const base64 = text.slice(slot.data.start + 1, slot.data.end - 1);
    // An escape in the base64 is nothing an encoder writes; leave such an image as it is.
    if (!mime || base64.includes("\\")) continue;
    const input = { mime, base64 };
    const smaller = await downscale(input);
    if (smaller === input) continue;
    slot.resized = { base64: smaller.base64, mime: smaller.mime };
    slot.bytes = smaller.base64.length;
  }
  const removed = imageCut(
    slots.map((slot) => ({ bytes: slot.bytes, protected: slot.protected })),
    options.hard,
  );
  const edits: Edit[] = [];
  let after = 0;
  slots.forEach((slot, position) => {
    if (removed.has(position)) {
      const cache = slot.cacheControl
        ? `,"cache_control":${text.slice(slot.cacheControl.start, slot.cacheControl.end)}`
        : "";
      edits.push({
        ...slot.block,
        text: `{"type":"text","text":${JSON.stringify(slot.note)}${cache}}`,
      });
      return;
    }
    after += slot.bytes;
    if (!slot.resized || !slot.media) return;
    edits.push(
      { ...slot.data, text: `"${slot.resized.base64}"` },
      { ...slot.media, text: JSON.stringify(slot.resized.mime) },
    );
  });
  if (edits.length === 0) return undefined;
  const before = slots.reduce((total, slot) => total + slot.original, 0);
  return { text: applySpans(text, edits), result: { removed: removed.size, before, after } };
}
