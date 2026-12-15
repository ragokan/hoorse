import type { FileExplorerResponse } from "@hoorse/protocol/messages";
import {
  FileTransferOpcode,
  type FileTransferFrame,
} from "@hoorse/protocol/binary-frames/file-transfer";

type FileExplorerPayload = FileExplorerResponse["payload"];

export interface FileReadResult {
  bytes: Uint8Array;
  mime: string;
  size: number;
  path: string;
  kind: NonNullable<FileExplorerPayload["file"]>["kind"];
  modifiedAt: string;
  revision?: string;
}

interface FileReadTransaction {
  cwd: string;
  path: string;
  onProgress?: (receivedBytes: number, totalBytes: number) => void;
  received?: number;
  transfer?: Extract<
    FileTransferFrame,
    { opcode: typeof FileTransferOpcode.FileBegin }
  >["metadata"] & { chunks: Uint8Array[] };
  completed?: FileReadResult;
}

export class BinaryFileReads {
  private readonly transactions = new Map<string, FileReadTransaction>();

  constructor(
    private readonly callbacks: {
      complete: (response: FileExplorerResponse, bytes: number) => void;
      fail: (requestId: string, error: Error) => void;
    },
  ) {}

  /** A read is waiting for its reply or bytes. */
  get busy(): boolean {
    return this.transactions.size > 0;
  }

  async read(
    requestId: string,
    location: { cwd: string; path: string },
    request: () => Promise<FileExplorerPayload>,
    onProgress?: (receivedBytes: number, totalBytes: number) => void,
  ): Promise<FileReadResult> {
    const transaction: FileReadTransaction = { ...location, onProgress };
    this.transactions.set(requestId, transaction);
    try {
      const payload = await request();
      if (payload.error) throw new Error(payload.error);
      if (transaction.completed) return transaction.completed;
      throw new Error("File transfer did not include binary content.");
    } finally {
      this.transactions.delete(requestId);
    }
  }

  handle(frame: FileTransferFrame): void {
    const transaction = this.transactions.get(frame.requestId);
    if (!transaction) return;
    if (frame.opcode === FileTransferOpcode.FileBegin) {
      transaction.transfer = { ...frame.metadata, chunks: [] };
      transaction.received = 0;
      transaction.onProgress?.(0, frame.metadata.size);
      return;
    }
    const transfer = transaction.transfer;
    if (!transfer) return;
    if (frame.opcode === FileTransferOpcode.FileChunk) {
      transfer.chunks.push(frame.payload);
      transaction.received = (transaction.received ?? 0) + frame.payload.byteLength;
      transaction.onProgress?.(transaction.received, transfer.size);
      return;
    }
    const received = transfer.chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
    delete transaction.transfer;
    if (received !== transfer.size) {
      this.callbacks.fail(
        frame.requestId,
        new Error(
          `File transfer incomplete: expected ${transfer.size} bytes, received ${received}.`,
        ),
      );
      return;
    }
    // The reply dispatch is synchronous; retain bytes until read() resumes, even if the transport closes first.
    transaction.completed = {
      bytes: concatByteChunks(transfer.chunks, transfer.size),
      mime: transfer.mime,
      size: transfer.size,
      path: transaction.path,
      kind: binaryFileKind(transfer.mime, transfer.encoding),
      modifiedAt: transfer.modifiedAt,
      revision: transfer.revision,
    };
    this.callbacks.complete(
      {
        type: "file_explorer_response",
        payload: {
          cwd: transaction.cwd,
          path: transaction.path,
          mode: "file",
          directory: null,
          file: null,
          error: null,
          requestId: frame.requestId,
        },
      },
      received,
    );
  }
}

function binaryFileKind(mime: string, encoding: string): FileReadResult["kind"] {
  if (mime.startsWith("image/")) {
    return "image";
  }
  if (encoding === "utf-8" || mime.startsWith("text/") || mime === "application/json") {
    return "text";
  }
  return "binary";
}

function concatByteChunks(chunks: Uint8Array[], size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
