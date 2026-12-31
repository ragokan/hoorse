// Files people attach to a chat, kept in the agent's folder (docs/trustme.md#files). OpenCode hands the model an
// attachment's content but no file: a small one lives only in the message, a larger one in the daemon's uploads, and the
// agent's tools and computer reach neither. The prompt hook saves each one before the message is stored and notes its
// path in the message's metadata, which turn-context.ts tells the model with the message.
import type { Plugin } from "@opencode/plugin";
import type { Registration } from "@opencode/plugin/promise/registration";
import { readFile, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord } from "../record";
import { within } from "../sandbox/policy";
import { isAgentFolder } from "../settings/agents";
import type { TrustmeToolsOptions } from "../settings/options";
import { dayOf } from "../date";
import { saveUpload } from "./store";

export interface SavedAttachment {
  name: string;
  /** Its path in the agent's folder; absent when it couldn't be saved. */
  path?: string;
}

interface PromptFile {
  readonly uri: string;
  readonly name?: string;
}

/** A name for an attachment sent without one, such as a pasted picture: "attachment.png". */
function unnamed(uri: string): string {
  const type = /^data:[a-z]+\/([a-z0-9]{1,8})[;,]/i.exec(uri)?.[1];
  return type ? `attachment.${type.toLowerCase()}` : "attachment";
}

/**
 * The bytes of a file a person attached: inline, or one the daemon keeps in its uploads. undefined for anything else,
 * such as a file already in the agent's folder.
 */
async function attachedBytes(uri: string, uploads: string): Promise<Uint8Array | undefined> {
  if (uri.startsWith("data:")) return new Uint8Array(await (await fetch(uri)).arrayBuffer());
  if (!uri.startsWith("file:")) return undefined;
  const path = await realpath(fileURLToPath(uri));
  // No uploads folder yet: nothing was uploaded, so the file is no attachment of the daemon's.
  const kept = await realpath(uploads).catch(() => undefined);
  return kept !== undefined && within(kept, path) ? readFile(path) : undefined;
}

/** Saves the message's attachments in `folder`: what the message's metadata says about them. */
async function saveAttachments(
  files: readonly PromptFile[],
  folder: string,
  uploads: string,
): Promise<SavedAttachment[]> {
  const saved: SavedAttachment[] = [];
  const day = dayOf(Date.now());
  for (const file of files) {
    const name =
      file.name ??
      (file.uri.startsWith("file:") ? basename(new URL(file.uri).pathname) : unnamed(file.uri));
    try {
      const bytes = await attachedBytes(file.uri, uploads);
      if (bytes) saved.push({ name, path: await saveUpload(folder, day, name, bytes) });
    } catch (error) {
      // The message still goes, and the model hears that this file has no copy.
      console.warn(`trustme plugin: saving an attachment failed: ${String(error)}`);
      saved.push({ name });
    }
  }
  return saved;
}

export async function registerAttachments(
  ctx: Plugin.Context,
  options: TrustmeToolsOptions,
): Promise<Registration | undefined> {
  const { root } = options;
  if (root === undefined) return undefined;
  const directory = ctx.location.directory;
  return ctx.session.hook("prompt", async (input) => {
    const { attachments: _sent, ...trustme } = isRecord(input.metadata?.trustme)
      ? input.metadata.trustme
      : {};
    const files = input.prompt.files ?? [];
    const attachments =
      files.length > 0 && (await isAgentFolder(options, directory))
        ? await saveAttachments(files, await realpath(directory), join(root, "daemon", "uploads"))
        : [];
    // Only this hook says where a file was saved: a sender's own note is dropped.
    if (_sent === undefined && attachments.length === 0) return;
    input.metadata = {
      ...input.metadata,
      trustme: { ...trustme, ...(attachments.length > 0 ? { attachments } : {}) },
    };
  });
}

/** What a message's metadata says about its attachments, for the model; "" when it had none. */
export function attachmentsText(metadata: unknown): string {
  const trustme = isRecord(metadata) ? metadata.trustme : undefined;
  const attachments = isRecord(trustme) ? trustme.attachments : undefined;
  if (!Array.isArray(attachments)) return "";
  const paths: string[] = [];
  const failed: string[] = [];
  for (const entry of attachments) {
    if (!isRecord(entry)) continue;
    if (typeof entry.path === "string") paths.push(entry.path);
    else if (typeof entry.name === "string") failed.push(entry.name.replace(/[\p{Cc}<>]/gu, ""));
  }
  return [
    paths.length > 0 ? ` Attached files, saved in your folder: ${paths.join(", ")}.` : "",
    failed.length > 0 ? ` Attached files that couldn't be saved: ${failed.join(", ")}.` : "",
  ].join("");
}
