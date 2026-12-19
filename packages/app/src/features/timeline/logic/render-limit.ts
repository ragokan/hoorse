// The Mac caps the Markdown it renders; iOS and Android render the whole message, as one string to the native parser.
import { isNative } from "../../../app";
import { clampToSafeRevealBoundary } from "../text-reveal";

export const ASSISTANT_MESSAGE_RENDER_CHARACTER_LIMIT = 32_000;

export interface CappedAssistantMessage {
  text: string;
  capped: boolean;
}

export function capAssistantMessageForRender(message: string): CappedAssistantMessage {
  // Native keeps complete messages selectable across all paragraphs (.native.ts: no React node fan-out there).
  if (isNative || message.length <= ASSISTANT_MESSAGE_RENDER_CHARACTER_LIMIT) return { text: message, capped: false };
  const end = clampToSafeRevealBoundary(message, ASSISTANT_MESSAGE_RENDER_CHARACTER_LIMIT);
  return { text: message.slice(0, end), capped: true };
}

const encoder = new TextEncoder();

/** The UTF-8 size of `text`. */
export function getUtf8ByteLength(text: string): number {
  return encoder.encode(text).length;
}