// What the attach menu and a paste add to the draft (Add image, Upload file, paste): `accept` prepares every
// selection with core's preparePromptFiles: files up to 256 KiB inline, larger files uploaded
// to the host and sent by their `file:` URI, all within the 4 MiB budget. Pasted `file:` URLs and dropped
// local paths are read on this device and prepared the same way, so a file copied here never travels by a
// path the host cannot read.
import fs, { type Stats } from "fs/promises";
import { Clipboard, Picker, type PasteEvent, signal, untracked } from "nsh";
import { isIOS, isNative } from "../../app";
import { attachmentId, type HostStore, mimeTypeForPath, PROMPT_FILES_MAX_BYTES, type PromptFileSource } from "../../core";
import { PromptSelectionError } from "../../core/model/prompt-files";
import { toast } from "../../ui";
import type { ComposerDraft } from "./draft";
import { resolveFolderFileDrop, type FolderFileDragPayload } from "./folder-drag";
import type { ComposerFile } from "./logic/state";
import type { AttachmentMenuItem, PendingAttachment } from "./ui/attachments";

// Bound a camera photo before crossing the prompt's budget.
const MAX_PICKED_IMAGE_EDGE = 2000;
const JPEG_COMPRESS = 0.85;
const RASTER_IMAGE_MIME = /^image\/(png|jpeg|gif|webp|bmp|heic|heif|tiff|avif)$/;

function tooLarge(name: string) {
  return new Error(`${name} is too large. Attachments are limited to 4 MiB per prompt. Choose smaller files or add fewer attachments.`);
}

/**
 * The clipboard's image as a selection, null when it holds none. It asks `hasImage` first, so an empty clipboard
 * shows no paste notice (iOS). NSH gives the image in its own type, which names the file.
 */
export async function readClipboardImage(clipboard: Pick<typeof Clipboard, "hasImage" | "readImage">): Promise<PromptFileSource | null> {
  if (!(await clipboard.hasImage())) return null;
  const image = await clipboard.readImage();
  if (!image) return null;
  const blob = await (await fetch(image.url)).blob();
  const mimeType = blob.type || "image/png";
  const subtype = mimeType.split("/")[1];
  return {
    fileName: `clipboard.${subtype === "jpeg" ? "jpg" : subtype}`,
    mimeType,
    byteSize: blob.size,
    readBytes: async () => new Uint8Array(await blob.arrayBuffer()),
  };
}

/** A picked or pasted file as a selection (SelectedFile's web-file). A type the system does not know is read off its name. */
function fileSource(file: File): PromptFileSource {
  return {
    fileName: file.name,
    mimeType: file.type && file.type !== "application/octet-stream" ? file.type : mimeTypeForPath(file.name),
    byteSize: file.size,
    readBytes: async () => new Uint8Array(await file.arrayBuffer()),
  };
}

/** What a file drop on the session calls (the drop zone SessionScreen renders). */
export interface FileDropSink {
  /** Whether a drop would be accepted right now (the zone shows its overlay only then). */
  canDrop(): boolean;
  /**
   * Files dropped on the session: web `files` as their File sources, local `uris` read by path,
   * and `folderFiles` (a Files-tree drag's payloads, read through the host's folder service).
   * Links are ignored.
   */
  drop(event: {
    uris: readonly string[];
    files: readonly { file: File | null; name: string; type: string; size: number; status: "read" | "tooLarge" }[];
    folderFiles?: readonly FolderFileDragPayload[];
  }): void;
}

type StatLocalFile = (path: string) => Promise<Pick<Stats, "isFile" | "isDirectory" | "size">>;

/**
 * Whether a paste's text only names the files that come with it: a file manager puts their names (or paths) beside
 * them, and the Mac's own paste would type those into the message.
 */
export function namesPastedFiles(text: string, uris: readonly string[]): boolean {
  if (!uris.length) return false;
  const names = new Set<string>(uris);
  for (const path of localFilePaths(uris)) {
    const whole = path.replace(/\/+$/, "");
    const name = whole.slice(whole.lastIndexOf("/") + 1);
    // Finder can leave a hidden extension off.
    for (const each of [whole, name, name.replace(/\.[^.]+$/, "")]) names.add(each.normalize("NFC"));
  }
  return text.split(/[\r\n]+/).every((line) => !line || names.has(line.normalize("NFC")));
}

function localFilePaths(uris: readonly string[]): string[] {
  const paths: string[] = [];
  for (const uri of uris) {
    if (!uri.startsWith("file:///")) continue;
    try {
      const path = decodeURIComponent(uri.slice("file://".length));
      if (!path.includes("\0")) paths.push(path);
    } catch {
      // Malformed clipboard URLs do not have a local path to read.
    }
  }
  return paths;
}

export function attachmentController(input: {
  draft: ComposerDraft;
  host: () => HostStore | undefined;
  disabled: () => boolean;
  /** The session's folder, which a Files-tree drag resolves against; unset on surfaces with no folder. */
  directory?: () => string | null;
  /** Tests can stand in for the device's files. */
  statLocalFile?: StatLocalFile;
  readLocalFile?: (path: string) => Promise<Uint8Array>;
}) {
  const { draft } = input;
  const statLocal = input.statLocalFile ?? fs.stat;
  const readLocal = input.readLocalFile ?? fs.readFile;

  /** This device's paths that a drop or a paste carries: the files to read, and the folders. */
  async function localSelection(paths: readonly string[]) {
    const entries = await Promise.all(paths.map(async (path) => ({ path, name: path.split("/").filter(Boolean).pop() ?? path, stat: await statLocal(path) })));
    const sources: PromptFileSource[] = [];
    const folders: { path: string; name: string }[] = [];
    for (const { path, name, stat } of entries) {
      if (stat.isDirectory()) folders.push({ path, name });
      else if (!stat.isFile()) throw new Error(`${name} is not a file.`);
      else
        sources.push({
          fileName: name,
          mimeType: mimeTypeForPath(name),
          byteSize: stat.size,
          readBytes: async (maxBytes: number) => (await readLocal(path)).subarray(0, maxBytes + 1),
        });
    }
    return { sources, folders };
  }
  const pending = signal<PendingAttachment[]>([]);
  const picking = signal(false);
  const preparing = () => pending().length > 0;
  const busy = () => !draft.hydrated() || picking() || preparing();
  const draftTakes = () => untracked(draft.hydrated) && untracked(draft.submission).kind !== "sending";
  const canAdd = () => !untracked(input.disabled) && draftTakes();

  /**
   * accept: prepare the selection after what the draft holds; a failure is the draft's attachment error (false). The
   * connection is not asked here: what was picked or pasted stays, and only a file that needs an upload can fail.
   */
  const accept = async (sources: readonly PromptFileSource[], extra: readonly ComposerFile[] = [], onError = draft.setAttachmentError) => {
    if (untracked(preparing) || (!sources.length && !extra.length)) return true;
    const release = draft.hold();
    pending.set(sources.map((file) => ({ id: attachmentId(), name: file.fileName })));
    draft.setAttachmentError(undefined);
    const add = (files: readonly ComposerFile[]) => {
      if (files.length) draft.addFiles([...files]);
    };
    try {
      const host = untracked(input.host);
      if (sources.length && !host) throw new Error("The host is not connected.");
      const used = untracked(draft.files).reduce((sum, file) => sum + file.size, 0);
      const prepared = sources.length && host ? await host.preparePromptFiles(sources, used) : [];
      add([...prepared, ...extra]);
      return true;
    } catch (error) {
      if (error instanceof PromptSelectionError) {
        const hostId = untracked(input.host)?.id;
        add([...error.prepared.map((file) => ({ ...file, hostId })), ...extra]);
      }
      onError(error);
      return false;
    } finally {
      pending.set([]);
      release();
    }
  };

  const reportPasteError = (error: unknown) => toast.error(error instanceof Error ? error.message : String(error));
  async function select(load: () => Promise<readonly PromptFileSource[]>, onError = draft.setAttachmentError, open = canAdd) {
    if (!open() || untracked(busy)) return;
    picking.set(true);
    try {
      await accept(await load(), [], onError);
    } catch (error) {
      onError(error);
    } finally {
      picking.set(false);
    }
  }

  /**
   * Adds a drop's or a paste's paths from this device. Files are read here. A folder is sent by its path, which only
   * this machine's host can open: on another host it is left out and said so, and the files stay.
   */
  async function selectLocal(paths: readonly string[], sources: readonly PromptFileSource[], onError = draft.setAttachmentError, open = canAdd) {
    if (!open() || untracked(busy)) return;
    picking.set(true);
    try {
      const local = await localSelection(paths);
      const host = untracked(input.host);
      const here = !!host && untracked(() => host.isLocal());
      const folders = !here ? [] : local.folders.map(({ path, name }) => {
        const file = host.attachDirectory("", path);
        return { ...file, name, part: { ...file.part, name } };
      });
      const added = await accept([...sources, ...local.sources], folders, onError);
      if (added && !here && local.folders.length) {
        const names = local.folders.map((folder) => folder.name).join(", ");
        onError(new Error(`A folder can be attached only to a chat on this machine, so ${names} ${local.folders.length > 1 ? "were" : "was"} left out.`));
      }
    } catch (error) {
      onError(error);
    } finally {
      picking.set(false);
    }
  }

  const menu: AttachmentMenuItem[] = [
    {
      id: "image",
      label: "Add image",
      icon: "image",
      onSelect: () => void select(async () => {
        // NSH preserves PNG on resize and converts HEIC to JPEG. It cannot choose a second
        // quality per asset from the remaining budget.
        const images = await Picker.pickImages(isNative
          ? { multiple: true, maxDimension: MAX_PICKED_IMAGE_EDGE, quality: JPEG_COMPRESS, format: "compatible" }
          : { multiple: true });
        return images.map((image) => fileSource(image.file));
      }),
    },
    // NSH can read clipboard images on iOS. Android still accepts keyboard image paste.
    ...(isIOS ? [{
      id: "paste-image",
      label: "Paste image",
      icon: "clipboard-paste" as const,
      onSelect: () => void select(async () => {
        const image = await readClipboardImage(Clipboard);
        if (!image) {
          toast.error("No image in the current clipboard. Try pasting from your keyboard.");
          return [];
        }
        return [image];
      }, reportPasteError),
    }] : []),
    {
      id: "file",
      label: "Upload file",
      icon: "paperclip",
      onSelect: () => void select(async () => {
        const remaining = PROMPT_FILES_MAX_BYTES - untracked(draft.files).reduce((sum, file) => sum + file.size, 0);
        if (remaining <= 0) throw tooLarge("This selection");
        const picked = await Picker.pickFiles({ multiple: true, maxSize: remaining });
        return picked.map((entry) => {
          if (!entry.file) throw tooLarge(entry.name);
          return fileSource(entry.file);
        });
      }),
    },
  ];

  /**
   * Files dropped on the session: every file goes through the same accept
   * pipeline as a picker selection, so inline/upload splitting, the 4 MiB budget and errors
   * match. Local paths are read on this device, as a picked file's bytes are.
   */
  function drop(event: Parameters<FileDropSink["drop"]>[0]) {
    if (!canAdd() || untracked(busy)) return;
    const refused = event.files.find((file) => file.status === "tooLarge");
    if (refused) {
      draft.setAttachmentError(tooLarge(refused.name));
      return;
    }
    const sources: PromptFileSource[] = [];
    for (const entry of event.files) if (entry.file) sources.push(fileSource(entry.file));
    const paths = localFilePaths(event.uris);
    if (paths.length) void selectLocal(paths, sources);
    else if (sources.length) void accept(sources);
    // A Files-tree drag (folder-drag.ts): read the dragged file through the host's folder
    // service, resolving it against this session's host and folder.
    const folderFiles = event.folderFiles ?? [];
    if (folderFiles.length) void attachFolderFiles(folderFiles);
  }

  /** Reads dragged folder files into the draft: whole file or line range, within the budget. */
  async function attachFolderFiles(payloads: readonly FolderFileDragPayload[]) {
    const store = untracked(input.host);
    const folder = input.directory ? untracked(input.directory) : null;
    if (!store || !folder) return;
    for (const payload of payloads) {
      const attachment = resolveFolderFileDrop(payload, { serverId: store.id, folderId: folder });
      if (!attachment || !canAdd()) return;
      const used = untracked(draft.files).reduce((sum, file) => sum + file.size, 0);
      if (!(await attachWhenRead(draft, () => store.attachFolderFile(folder, attachment.path, attachment.selection, used)))) return;
    }
  }

  return {
    menu,
    busy,
    canDrop: () => canAdd() && !untracked(busy),
    drop,
    pending: () => pending(),
    /** with-paste-input / usePromptPaste: normal text stays native; image bytes arrive separately.
     * Native file-manager paths belong to the device, never to the chat's remote host. */
    paste(event: PasteEvent, source: "native" | "desktop") {
      if (!draftTakes() || untracked(busy)) return;
      const onError = source === "native" ? reportPasteError : draft.setAttachmentError;
      const refused = event.tooLarge[0];
      if (refused) {
        onError(tooLarge(refused.name));
        return;
      }
      const sources = event.files.map(fileSource);
      if (source === "native") {
        // The native editor accepts raster images.
        for (const file of sources) {
          const mime = file.mimeType.split(";", 1)[0]!.trim().toLowerCase();
          file.mimeType = mime === "image/jpg" ? "image/jpeg" : mime;
          if (!RASTER_IMAGE_MIME.test(file.mimeType)) {
            onError(new Error(`Unsupported pasted image '${file.fileName}'.`));
            return;
          }
        }
        void accept(sources, [], onError);
        return;
      }
      // A copied local file arrives as a `file:` URL: read its bytes here and prepare it like
      // any other selection (usePromptPaste's clipboard files), never by its path alone — a
      // remote host cannot read this device's disk, and the budget applies either way.
      const paths = localFilePaths(event.uris);
      if (paths.length) void selectLocal(paths, sources, onError, draftTakes);
      else void accept(sources, [], onError);
    },
  };
}

/** A file that is being read joins the draft: until it has, the draft does not send. A failed read is its attachment error. */
export async function attachWhenRead(draft: ComposerDraft, read: () => Promise<ComposerFile>): Promise<boolean> {
  const release = draft.hold();
  try {
    draft.addFiles([await read()]);
    return true;
  } catch (error) {
    draft.setAttachmentError(error);
    return false;
  } finally {
    release();
  }
}

/**
 * The completion list's attach-by-path (`createCompletions`' attachPath): a folder by its host path, a file
 * read through the folder service. Nothing happens without a folder and a host.
 */
export function attachFolderPath({ draft, host, directory }: {
  draft: ComposerDraft;
  host: () => HostStore | undefined;
  directory: () => string | null | undefined;
}): (path: string, kind: "file" | "directory") => void {
  return (path, kind) => {
    const folder = untracked(directory);
    const store = untracked(host);
    if (!folder || !store) return;
    if (kind === "directory") {
      // A folder has no size, so it cannot go over the attachment budget.
      draft.addFiles([store.attachDirectory(folder, path)]);
      return;
    }
    const used = untracked(draft.files).reduce((total, file) => total + file.size, 0);
    void attachWhenRead(draft, () => store.attachFolderFile(folder, path, { kind: "whole_file" }, used));
  };
}
