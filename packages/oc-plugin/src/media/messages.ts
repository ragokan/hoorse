import type { SessionRequestMessage } from "@opencode/plugin/promise/session";
import { attachedImageNote, imageCut, toolImageNote } from "./budget";
import { downscale, type InlineImage } from "./downscale";

type Part = Record<string, unknown> & { type?: unknown };
interface Asset {
  /** `mediaType` since OpenCode 2.6.0 (`mime` before). */
  inline?: () => { mediaType: string; base64: string } | undefined;
  info?: unknown;
  native?: unknown;
  constructor: new (input: { source: unknown; info?: unknown; native?: unknown }) => unknown;
}
interface Ref {
  readonly message: number;
  readonly part: number;
  /** Position in a tool result's content; absent for an attached image. */
  readonly item?: number;
  readonly protected: boolean;
  readonly note: string;
  readonly original: InlineImage;
  image: InlineImage;
}

const DATA_URI = /^data:[^;,]+;base64,/;

function attached(part: Part): InlineImage | undefined {
  if (part.type !== "media") return;
  const media = part.media as Asset | undefined;
  const inline = typeof media?.inline === "function" ? media.inline() : undefined;
  return inline?.mediaType.startsWith("image/")
    ? { mime: inline.mediaType, base64: inline.base64 }
    : undefined;
}

function toolFile(item: Part): InlineImage | undefined {
  if (item.type !== "file" || typeof item.uri !== "string" || typeof item.mime !== "string") return;
  const prefix = DATA_URI.exec(item.uri)?.[0];
  if (!prefix || !item.mime.startsWith("image/")) return;
  return { mime: item.mime, base64: item.uri.slice(prefix.length) };
}

function content(message: SessionRequestMessage): Part[] | undefined {
  const value = (message as { content?: unknown }).content;
  return Array.isArray(value) ? (value as Part[]) : undefined;
}

function collect(messages: readonly SessionRequestMessage[]) {
  let newest = -1;
  let prompt = -1;
  messages.forEach((message, index) => {
    if (message.role === "user" || message.role === "tool") newest = index;
    if (message.role === "user") prompt = index;
  });
  const refs: Ref[] = [];
  messages.forEach((message, index) => {
    content(message)?.forEach((part, at) => {
      const image = attached(part);
      if (image)
        refs.push({
          message: index,
          part: at,
          protected: index === newest || index === prompt,
          note: attachedImageNote(
            typeof part.filename === "string" ? part.filename : "attached image",
          ),
          original: image,
          image,
        });
      const result = part.type === "tool-result" ? (part.result as Part | undefined) : undefined;
      if (result?.type !== "content" || !Array.isArray(result.value)) return;
      const tool = typeof part.name === "string" ? part.name : "tool";
      (result.value as Part[]).forEach((item, position) => {
        const file = toolFile(item);
        if (!file) return;
        refs.push({
          message: index,
          part: at,
          item: position,
          protected: index === newest,
          note: toolImageNote(typeof item.name === "string" ? `${tool}, ${item.name}` : tool),
          original: file,
          image: file,
        });
      });
    });
  });
  return refs;
}

function replacement(part: Part, ref: Ref, removed: boolean): Part {
  if (removed) return { type: "text", text: ref.note };
  const media = part.media as Asset;
  return {
    ...part,
    media: new media.constructor({
      source: { type: "base64", data: ref.image.base64, mediaType: ref.image.mime },
      ...(media.info === undefined ? {} : { info: media.info }),
      ...(media.native === undefined ? {} : { native: media.native }),
    }),
  };
}

interface BudgetResult {
  /** Images replaced with a note. */
  readonly removed: number;
  /** Image base64 characters before the downscale and the cut, and after. */
  readonly before: number;
  readonly after: number;
}

/**
 * Downscales and budgets the images of a request's messages in place, replacing changed messages
 * and parts with copies. Not for a provider that keeps its own history of them.
 */
export async function budgetMessages(messages: SessionRequestMessage[]): Promise<BudgetResult> {
  const refs = collect(messages);
  for (const ref of refs) ref.image = await downscale(ref.image);
  const removed = imageCut(
    refs.map((ref) => ({ bytes: ref.image.base64.length, protected: ref.protected })),
  );
  const size = (ref: Ref) => ref.image.base64.length;
  const summary = {
    removed: removed.size,
    before: refs.reduce((total, ref) => total + ref.original.base64.length, 0),
    after: refs.reduce((total, ref, index) => total + (removed.has(index) ? 0 : size(ref)), 0),
  };
  const changed = refs.filter((ref, index) => removed.has(index) || ref.image !== ref.original);
  if (changed.length === 0) return summary;
  const copies = new Map<number, Part[]>();
  for (const ref of changed) {
    const parts = copies.get(ref.message) ?? [...content(messages[ref.message]!)!];
    copies.set(ref.message, parts);
    const drop = removed.has(refs.indexOf(ref));
    const part = parts[ref.part]!;
    if (ref.item === undefined) {
      parts[ref.part] = replacement(part, ref, drop);
      continue;
    }
    const result = part.result as Part;
    const value = [...(result.value as Part[])];
    value[ref.item] = drop
      ? { type: "text", text: ref.note }
      : {
          ...value[ref.item],
          uri: `data:${ref.image.mime};base64,${ref.image.base64}`,
          mime: ref.image.mime,
        };
    parts[ref.part] = { ...part, result: { ...result, value } };
  }
  for (const [index, parts] of copies)
    messages[index] = { ...messages[index]!, content: parts } as SessionRequestMessage;
  return summary;
}
