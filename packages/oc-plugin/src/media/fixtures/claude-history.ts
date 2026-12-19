/**
 * claude-agent's rule for resuming Claude, copied from the OpenCode 2.4.5 binary and unchanged
 * through 2.6.0 (minified in 2.4.5 as `MO`, `eA`, `UO`, `IW`, `hs` and `cre`) with
 * readable names and the same logic. A step's
 * prompt is hashed message by message, and the provider resumes the Claude process it kept only
 * while the hashes it stored for the earlier steps still match; any other result restarts Claude
 * from a `<conversation-checkpoint>`. The hash covers every byte of an image, so an edit to an
 * image's encoding anywhere in the history restarts each session that holds one.
 *
 * The binary does not export these. `toPrompt` is this fixture's own stand-in for the step from
 * a plugin hook's messages to the provider prompt: the field renames only, with image bytes
 * passed through as they are. Re-copy the functions when OpenCode changes them.
 */
import type { SessionRequestMessage } from "@opencode/plugin/promise/session";
import { canonical } from "../../delegation/values";

type Json = unknown;
type RequestPart = SessionRequestMessage["content"][number];
type Result = Extract<RequestPart, { type: "tool-result" }>["result"];
type Part =
  | Exclude<RequestPart, { type: "tool-call" | "tool-result" | "media" }>
  | { type: "file"; mediaType: string; data: URL | string | Uint8Array }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: Json }
  | { type: "tool-result"; toolCallId: string; toolName: string; output: Result };
export interface PromptMessage {
  role: string;
  content: Part[];
}
export interface StoredEntry {
  hash: string;
  claudeMessageID?: string;
}

/** The binary hashes what JSON keeps: undefined members and non-finite numbers drop out first. */
function digest(value: Json) {
  return new Bun.CryptoHasher("sha256")
    .update(canonical(JSON.parse(JSON.stringify(value))))
    .digest("hex");
}

/** `UO`: the parts of a message that count, with adjacent text joined and reasoning dropped. */
function counted(message: PromptMessage) {
  const out: Json[] = [];
  let text = "";
  for (const part of message.content) {
    if (part.type === "reasoning") continue;
    if (part.type === "text") {
      text += part.text;
      continue;
    }
    if (text) out.push({ type: "text", text });
    text = "";
    if (part.type === "file") {
      let data: string;
      if (part.data instanceof URL) data = part.data.href;
      else if (typeof part.data === "string") data = part.data;
      else data = Buffer.from(part.data).toString("base64");
      out.push({ type: part.type, mediaType: part.mediaType, data });
      continue;
    }
    if (part.type === "tool-call") {
      out.push({ type: part.type, id: part.toolCallId, name: part.toolName, input: part.input });
      continue;
    }
    if (part.type === "tool-result") {
      const output: Record<string, Json> = { ...part.output };
      delete output.providerOptions;
      if (part.output.type === "content")
        output.value = part.output.value.map((item) => {
          const copy: Record<string, Json> = { ...item };
          delete copy.providerOptions;
          return copy;
        });
      out.push({ type: part.type, id: part.toolCallId, name: part.toolName, output });
    }
  }
  if (text) out.push({ type: "text", text });
  return out;
}

/** `IW`: the user message OpenCode appends to carry a tool result's media. */
function toolMedia(message: PromptMessage) {
  return (
    message.role === "user" &&
    message.content.length > 1 &&
    message.content[0].type === "text" &&
    message.content[0].text === "Attached media from tool result:" &&
    message.content.slice(1).every((part) => part.type === "file")
  );
}

interface Group {
  hash: string;
  role: string;
  start: number;
  end: number;
}

/** `hs`: one hash per group of messages (a user turn's messages, or a tool result and its media). */
function groups(prompt: PromptMessage[], stored: StoredEntry[] = []) {
  const out: Group[] = [];
  let at = 0;
  while (at < prompt.length) {
    const message = prompt[at];
    const start = at;
    at++;
    if (message.role === "system") continue;
    const own = counted(message);
    if (own.length === 0) continue;
    const hashes = [digest(own)];
    if (message.role === "user") {
      while (at < prompt.length) {
        const entry = stored[out.length];
        if (entry && digest({ role: message.role, members: hashes.toSorted() }) === entry.hash)
          break;
        const next = prompt[at];
        if (next.role !== "user") break;
        hashes.push(digest(counted(next)));
        at++;
      }
      hashes.sort();
    }
    if (message.role === "tool") {
      const next = prompt[at];
      if (next && next.role === "user" && toolMedia(next)) {
        hashes.push(digest(counted(next)));
        at++;
      }
    }
    out.push({
      hash: digest({ role: message.role, members: hashes }),
      role: message.role,
      start,
      end: at,
    });
  }
  return out;
}

/** The history a step stores for the next one. */
export function historyOf(prompt: PromptMessage[]): StoredEntry[] {
  return groups(prompt).map((group) => ({ hash: group.hash, claudeMessageID: "msg" }));
}

/** `cre`: whether the next step resumes Claude (`continue`, `catch-up`) or restarts it. */
export function resumeKind(prompt: PromptMessage[], previous: { history: StoredEntry[] }) {
  const stored = previous.history;
  const now = groups(prompt);
  if (stored.length === 0) return "fresh";
  let same = 0;
  while (same < stored.length && same < now.length && stored[same].hash === now[same].hash) same++;
  if (same === 0) return "fresh";
  if (same < stored.length) return "changed";
  return now.slice(same).some((group) => group.role !== "user") ? "catch-up" : "continue";
}

/** The plugin hook's messages as a provider prompt: field renames, image bytes untouched. */
export function toPrompt(messages: readonly SessionRequestMessage[]): PromptMessage[] {
  return messages.map((message) => ({
    role: message.role,
    content: message.content.map((part): Part => {
      if (part.type === "tool-call")
        return { type: part.type, toolCallId: part.id, toolName: part.name, input: part.input };
      if (part.type === "tool-result")
        return { type: part.type, toolCallId: part.id, toolName: part.name, output: part.result };
      if (part.type === "media") {
        const inline = part.media.inline();
        if (!inline) throw new TypeError("Expected inline media");
        return { type: "file", mediaType: inline.mediaType, data: inline.base64 };
      }
      return part;
    }),
  }));
}
