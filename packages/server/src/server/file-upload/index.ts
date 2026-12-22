import { createLimit, type Limit } from "../../utils/limit.js";
import { mkdir, open, rm, type FileHandle } from "node:fs/promises";
import { basename, extname, join } from "node:path";

import { FileTransferOpcode, type FileTransferFrame } from "@hoorse/protocol/binary-frames/index";
import { getErrorMessage } from "@hoorse/protocol/error-utils";
import type { FileUploadRequest, FileUploadResponse } from "@hoorse/protocol/messages";

interface FileUploadStoreOptions {
  hoorseHome: string;
  staleUploadTimeoutMs?: number;
}

interface PendingUpload {
  requestId: string;
  id: string;
  source: object;
  completed: boolean;
  finished(response: FileUploadResponse | null): void;
  fileName: string;
  mimeType: string;
  size: number;
  path: string;
  handle: FileHandle | null;
  receivedBytes: number;
  started: boolean;
  lastActivityAt: number;
  staleTimeout: ReturnType<typeof setTimeout> | undefined;
  queue: Limit;
  cleanup?: Promise<void>;
}

export class FileUploadStore {
  private static readonly defaultStaleUploadTimeoutMs = 10 * 60 * 1000;

  private readonly hoorseHome: string;
  private readonly staleUploadTimeoutMs: number;
  private readonly defaultSource = {};
  private readonly pending = new Map<object, Map<string, PendingUpload>>();

  constructor(options: FileUploadStoreOptions) {
    this.hoorseHome = options.hoorseHome;
    this.staleUploadTimeoutMs =
      options.staleUploadTimeoutMs ?? FileUploadStore.defaultStaleUploadTimeoutMs;
  }

  beginUpload(
    request: FileUploadRequest,
    source: object = this.defaultSource,
    finished: (response: FileUploadResponse | null) => void = () => {},
  ): () => Promise<void> {
    const existingUpload = this.pending.get(source)?.get(request.requestId);
    // Cancelling an upload that is being replaced or went stale; nothing waits on the outcome.
    if (existingUpload) void this.cancel(existingUpload).catch(() => {});
    const fileName = sanitizeFileName(request.fileName);
    const id = `upload_${crypto.randomUUID()}`;
    const uploadDir = join(this.hoorseHome, "uploads", id);
    const upload: PendingUpload = {
      requestId: request.requestId,
      id,
      source,
      completed: false,
      finished,
      fileName,
      mimeType: request.mimeType,
      size: request.size,
      path: join(uploadDir, fileName),
      handle: null,
      receivedBytes: 0,
      started: false,
      lastActivityAt: Date.now(),
      staleTimeout: undefined,
      queue: createLimit(1),
    };
    this.armStaleUploadTimeout(upload);
    const uploads = this.pending.get(source) ?? new Map<string, PendingUpload>();
    uploads.set(request.requestId, upload);
    this.pending.set(source, uploads);
    return () => this.cancel(upload);
  }

  async receiveFrame(
    frame: FileTransferFrame,
    source: object = this.defaultSource,
  ): Promise<FileUploadResponse | null> {
    const upload = this.pending.get(source)?.get(frame.requestId);
    if (!upload) {
      return null;
    }
    upload.lastActivityAt = Date.now();

    const operation = upload.queue(() => this.applyFrame(upload, frame));
    void operation.then(
      (response) => {
        if (response) upload.finished(response);
        return undefined;
      },
      () => upload.finished(null),
    );
    return operation;
  }

  private async applyFrame(
    upload: PendingUpload,
    frame: FileTransferFrame,
  ): Promise<FileUploadResponse | null> {
    if (this.pending.get(upload.source)?.get(upload.requestId) !== upload) {
      return null;
    }

    try {
      if (frame.opcode === FileTransferOpcode.FileBegin) {
        await this.startWriting(upload);
        return null;
      }
      if (frame.opcode === FileTransferOpcode.FileChunk) {
        await this.writeChunk(upload, frame.payload);
        return null;
      }
      return await this.completeUpload(upload);
    } catch (error) {
      await this.removeFailedUpload(upload);
      return buildUploadResponse(upload, getErrorMessage(error));
    }
  }

  private async startWriting(upload: PendingUpload): Promise<void> {
    if (upload.started) throw new Error("Upload began twice.");
    await mkdir(join(this.hoorseHome, "uploads", upload.id), { recursive: true });
    upload.handle = await open(upload.path, "w");
    upload.started = true;
  }

  private async writeChunk(upload: PendingUpload, bytes: Uint8Array): Promise<void> {
    if (!upload.started || !upload.handle) {
      throw new Error("Upload chunks arrived before file begin.");
    }
    const nextReceivedBytes = upload.receivedBytes + bytes.byteLength;
    if (nextReceivedBytes > upload.size) {
      throw new Error(
        `Upload exceeded declared size: expected ${upload.size}, received ${nextReceivedBytes}.`,
      );
    }
    const handle = upload.handle;
    let offset = 0;
    while (offset < bytes.byteLength) {
      const { bytesWritten } = await handle.write(
        bytes,
        offset,
        bytes.byteLength - offset,
        upload.receivedBytes + offset,
      );
      if (bytesWritten === 0) throw new Error("Could not write upload chunk.");
      offset += bytesWritten;
    }
    upload.receivedBytes += bytes.byteLength;
  }

  private async completeUpload(upload: PendingUpload): Promise<FileUploadResponse> {
    if (!upload.started) throw new Error("Upload ended before file begin.");
    this.clearPendingUpload(upload);
    await this.closeUploadHandle(upload);
    if (upload.receivedBytes !== upload.size) {
      await this.removeUploadDirectory(upload);
      return buildUploadResponse(
        upload,
        `Upload size mismatch: expected ${upload.size}, received ${upload.receivedBytes}.`,
      );
    }
    upload.completed = true;
    return buildUploadResponse(upload, null);
  }

  private armStaleUploadTimeout(upload: PendingUpload, delayMs = this.staleUploadTimeoutMs): void {
    const timeout = setTimeout(() => {
      if (this.pending.get(upload.source)?.get(upload.requestId) !== upload) return;
      const idleFor = Date.now() - upload.lastActivityAt;
      if (idleFor < this.staleUploadTimeoutMs) {
        this.armStaleUploadTimeout(upload, this.staleUploadTimeoutMs - idleFor);
        return;
      }
      // Cancelling an upload that is being replaced or went stale; nothing waits on the outcome.
      void this.cancel(upload).catch(() => {});
    }, delayMs);
    timeout.unref?.();
    upload.staleTimeout = timeout;
  }

  private async closeUploadHandle(upload: PendingUpload): Promise<void> {
    const handle = upload.handle;
    upload.handle = null;
    await handle?.close();
  }

  private cancel(upload: PendingUpload): Promise<void> {
    if (upload.cleanup) return upload.cleanup;
    this.clearPendingUpload(upload);
    upload.cleanup = upload.queue(async () => {
      if (!upload.completed) await this.removeUploadDirectory(upload);
      else await this.closeUploadHandle(upload);
      return undefined;
    });
    upload.finished(null);
    return upload.cleanup;
  }

  private clearPendingUpload(upload: PendingUpload): void {
    clearTimeout(upload.staleTimeout);
    upload.staleTimeout = undefined;
    const uploads = this.pending.get(upload.source);
    if (uploads?.get(upload.requestId) === upload) uploads.delete(upload.requestId);
    if (uploads?.size === 0) this.pending.delete(upload.source);
  }

  private async removeFailedUpload(upload: PendingUpload): Promise<void> {
    this.clearPendingUpload(upload);
    await this.removeUploadDirectory(upload);
  }

  private async removeUploadDirectory(upload: PendingUpload): Promise<void> {
    try {
      await this.closeUploadHandle(upload);
    } finally {
      await rm(join(this.hoorseHome, "uploads", upload.id), { recursive: true, force: true });
    }
  }
}

function buildUploadResponse(upload: PendingUpload, error: string | null): FileUploadResponse {
  return {
    type: "file.upload.response",
    payload: {
      requestId: upload.requestId,
      file: error
        ? null
        : {
            type: "uploaded_file",
            id: upload.id,
            fileName: upload.fileName,
            mimeType: upload.mimeType,
            size: upload.size,
            path: upload.path,
          },
      error,
    },
  };
}

// Most file systems cap a single file name at 255 bytes.
const MAX_FILE_NAME_BYTES = 255;

// Browsers may supply a path or separators from another platform.
function sanitizeFileName(value: string): string {
  const name = basename(value)
    .replace(/[\p{Cc}\\/:*?"<>|]/gu, "_")
    .trim();
  return fitFileNameLength(name.length > 0 && name !== "." && name !== ".." ? name : "upload");
}

function fitFileNameLength(name: string): string {
  if (Buffer.byteLength(name) <= MAX_FILE_NAME_BYTES) return name;
  const extension = extname(name);
  const keptExtension = Buffer.byteLength(extension) < MAX_FILE_NAME_BYTES ? extension : "";
  let stem = "";
  for (const char of name.slice(0, name.length - keptExtension.length)) {
    if (Buffer.byteLength(stem + char + keptExtension) > MAX_FILE_NAME_BYTES) break;
    stem += char;
  }
  return stem + keptExtension;
}
