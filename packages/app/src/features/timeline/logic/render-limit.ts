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

/** The UTF-8 size of `text`, without `TextEncoder`. */
export function getUtf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      bytes += 4;
      index++;
    } else bytes += 3;
  }
  return bytes;
}