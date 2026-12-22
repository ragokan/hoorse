import type { Logger } from "../../logger.js";

import type { SessionDelivery } from "../owned-subscriptions/index.js";

import type { FileVersion } from "@hoorse/protocol/messages";

import { getErrorMessage } from "@hoorse/protocol/error-utils";

import {
  encodeFileTransferFrame,
  FileTransferOpcode,
  type FileTransferFrame,
} from "@hoorse/protocol/binary-frames/index";

import type {
  FileDownloadTokenRequest,
  FileEntryCreateRequest,
  FileEntryDeleteRequest,
  FileExplorerRequest,
  FileUploadRequest,
  FileSubscribeRequest,
  SessionOutboundMessage,
} from "@hoorse/protocol/messages";

import { FileUploadStore } from "../../file-upload/index.js";

import type { DownloadTokenStore } from "../../file-download/token-store.js";

import {
  createExplorerDirectory,
  deleteExplorerEntry,
  getDownloadableFileInfo,
  RequestedPathError,
  statExplorerEntry,
  streamExplorerFile,
} from "../../file-explorer/service.js";

import { folderFileObserver, type FileObserver } from "../../file-explorer/observer.js";
import { listFolderDirectory, type ListFolder } from "../../file-explorer/native-list.js";
import type { FileDeleteEnvironment } from "../../file-explorer/trash.js";

export interface FilesSessionHost {
  emit(msg: SessionOutboundMessage, source?: object): void;
  emitBinary(frame: Uint8Array, source?: object): Promise<void>;
  hasBinaryChannel(): boolean;
}

export interface FilesSessionOptions {
  host: FilesSessionHost;
  downloadTokenStore: DownloadTokenStore;
  hoorseHome: string;
  logger: Logger;
  fileObserver?: FileObserver;
  /** Files' Delete's Trash detection and runner; tests inject stand-ins. */
  fileDelete?: FileDeleteEnvironment;
  /** The tree's listings are OpenCode's; without a bridge the daemon cannot list. */
  listFolder?: ListFolder;
}

export class FilesSession {
  private readonly host: FilesSessionHost;
  private readonly downloadTokenStore: DownloadTokenStore;
  private readonly logger: Logger;
  private readonly fileUploads: FileUploadStore;
  private readonly fileObserver: FileObserver;
  private readonly fileDelete: FileDeleteEnvironment | undefined;
  private readonly listFolder: ListFolder | undefined;

  constructor(options: FilesSessionOptions) {
    this.host = options.host;
    this.downloadTokenStore = options.downloadTokenStore;
    this.logger = options.logger;
    this.fileUploads = new FileUploadStore({ hoorseHome: options.hoorseHome });
    this.fileObserver = options.fileObserver ?? folderFileObserver;
    this.fileDelete = options.fileDelete;
    this.listFolder = options.listFolder;
  }

  async handleFileSubscribeRequest(
    request: FileSubscribeRequest,
    ownership: SessionDelivery,
  ): Promise<void> {
    let bootstrap: ReturnType<FileObserver["subscribe"]> | undefined;
    const owner = ownership.begin("files", request.subscriptionId, async () => {
      await bootstrap?.then(
        (subscription) => subscription.unsubscribe(),
        () => undefined,
      );
    });
    let ready = false;
    let pending: FileVersion | null = null;
    const emitVersion = (version: FileVersion) =>
      owner.emit({
        type: "fs.file.update",
        payload: { subscriptionId: owner.responseId, version },
      });
    try {
      bootstrap = this.fileObserver.subscribe(
        { cwd: request.cwd, path: request.path },
        (version) => {
          if (owner.signal.aborted) return;
          if (ready) emitVersion(version);
          else pending = version;
        },
        this.logger,
      );
      const subscription = await bootstrap;
      if (owner.signal.aborted) {
        subscription.unsubscribe();
        return;
      }
      this.host.emit({
        type: "fs.file.subscribe.response",
        payload: {
          subscriptionId: owner.responseId,
          initial: subscription.initial,
          requestId: request.requestId,
        },
      });
      ready = true;
      if (pending) emitVersion(pending);
    } catch (error) {
      await owner.release();
      this.host.emit({
        type: "fs.file.subscribe.response",
        payload: {
          subscriptionId: owner.responseId,
          initial: {
            status: "error",
            cwd: request.cwd,
            path: request.path,
            error: getErrorMessage(error),
          },
          requestId: request.requestId,
        },
      });
    }
  }

  async handleFileEntryCreateRequest(request: FileEntryCreateRequest): Promise<void> {
    const result = await createExplorerDirectory({
      root: request.cwd,
      parentPath: request.parentPath,
      name: request.name,
    });
    this.host.emit({
      type: "fs.entry.create.response",
      payload: {
        cwd: request.cwd,
        parentPath: request.parentPath,
        path: result.status === "ok" ? result.path : null,
        success: result.status === "ok",
        error: result.status === "ok" ? null : result.error,
        requestId: request.requestId,
      },
    });
  }

  async handleFileEntryDeleteRequest(request: FileEntryDeleteRequest): Promise<void> {
    const { cwd } = request;
    const fail = (error: string): void => {
      this.host.emit({
        type: "fs.entry.delete.response",
        payload: {
          cwd,
          path: request.path,
          success: false,
          error,
          requestId: request.requestId,
        },
      });
    };
    if (!cwd.trim()) {
      fail("cwd is required");
      return;
    }
    const result = await deleteExplorerEntry(
      { root: cwd, relativePath: request.path },
      this.fileDelete,
    );
    if (result.status === "ok") this.fileObserver.recheckRemoved(result.absolutePath);
    this.host.emit({
      type: "fs.entry.delete.response",
      payload: {
        cwd,
        path: request.path,
        success: result.status === "ok",
        error: result.status === "ok" ? null : result.error,
        requestId: request.requestId,
      },
    });
  }

  async handleFileExplorerRequest(request: FileExplorerRequest, source?: object): Promise<void> {
    const { cwd, path: requestedPath = ".", mode, requestId } = request;
    const fail = (failureCwd: string, error: string, errorCode?: string): void =>
      this.host.emit(
        {
          type: "file_explorer_response",
          payload: {
            cwd: failureCwd,
            path: requestedPath,
            mode,
            directory: null,
            file: null,
            error,
            ...(errorCode !== undefined ? { errorCode } : {}),
            requestId,
          },
        },
        source,
      );
    if (!cwd.trim()) {
      fail(cwd, "cwd is required");
      return;
    }

    try {
      if (request.statOnly) {
        const kind = await statExplorerEntry({ root: cwd, relativePath: requestedPath });
        this.host.emit(
          {
            type: "file_explorer_response",
            payload: {
              cwd,
              path: requestedPath,
              mode,
              directory: null,
              file: null,
              kind,
              error: null,
              requestId,
            },
          },
          source,
        );
      } else if (mode === "list") {
        if (!this.listFolder) throw new Error("OpenCode is unavailable");
        const directory = await listFolderDirectory(this.listFolder, cwd, requestedPath);

        this.host.emit(
          {
            type: "file_explorer_response",
            payload: {
              cwd,
              path: directory.path,
              mode,
              directory,
              file: null,
              error: null,
              requestId,
            },
          },
          source,
        );
      } else {
        if (request.acceptBinary && this.host.hasBinaryChannel()) {
          await streamExplorerFile(
            { root: cwd, relativePath: requestedPath, maxBytes: request.maxBytes },
            async (file) => {
              await this.host.emitBinary(
                encodeFileTransferFrame({
                  opcode: FileTransferOpcode.FileBegin,
                  requestId,
                  metadata: {
                    mime: file.mimeType,
                    size: file.size,
                    encoding: file.encoding,
                    modifiedAt: file.modifiedAt,
                    revision: file.revision,
                  },
                }),
                source,
              );
              for await (const chunk of file.chunks) {
                await this.host.emitBinary(
                  encodeFileTransferFrame({
                    opcode: FileTransferOpcode.FileChunk,
                    requestId,
                    payload: chunk,
                  }),
                  source,
                );
              }
              await this.host.emitBinary(
                encodeFileTransferFrame({
                  opcode: FileTransferOpcode.FileEnd,
                  requestId,
                }),
                source,
              );
            },
          );
        } else {
          // The pre-check keeps the old error precedence for clients without a binary channel.
          await this.assertPreviewWithinBudget(cwd, requestedPath, request.maxBytes);
          throw new Error("Binary file transfer channel is required");
        }
      }
    } catch (error) {
      const requestedPathError = error instanceof RequestedPathError ? error : null;
      if (requestedPathError) {
        this.logger.debug(
          { cwd, path: requestedPath, mode, code: requestedPathError.code },
          "File explorer target is unavailable",
        );
      } else {
        this.logger.error(
          { err: error, cwd, path: requestedPath },
          "Failed to fulfill file explorer request",
        );
      }
      fail(cwd, getErrorMessage(error), requestedPathError?.code);
    }
  }

  private async assertPreviewWithinBudget(
    cwd: string,
    requestedPath: string,
    maxBytes: number | undefined,
  ): Promise<void> {
    if (!maxBytes) return;
    const file = await getDownloadableFileInfo({ root: cwd, relativePath: requestedPath });
    if (file.size > maxBytes) throw new Error("File is too large to display");
  }

  handleFileUploadRequest(request: FileUploadRequest, ownership: SessionDelivery): void {
    let cancel: (() => Promise<void>) | undefined;
    const operation = ownership.operation(
      (message) =>
        message.type === "file.upload.response" && message.payload.requestId === request.requestId,
      () => cancel?.(),
    );
    cancel = this.fileUploads.beginUpload(request, operation.source, (response) => {
      if (response) operation.emit(response);
      void operation
        .release()
        .catch((error) => this.logger.error({ err: error }, "Upload cleanup failed"));
    });
  }

  async handleFileTransferFrame(frame: FileTransferFrame, source: object): Promise<void> {
    await this.fileUploads.receiveFrame(frame, source);
  }

  async handleFileDownloadTokenRequest(request: FileDownloadTokenRequest): Promise<void> {
    const { cwd, path: requestedPath, requestId } = request;
    const fail = (failureCwd: string, error: string): void =>
      this.host.emit({
        type: "file_download_token_response",
        payload: {
          cwd: failureCwd,
          path: requestedPath,
          token: null,
          fileName: null,
          mimeType: null,
          size: null,
          error,
          requestId,
        },
      });
    if (!cwd.trim()) {
      fail(cwd, "cwd is required");
      return;
    }

    this.logger.debug(
      { cwd, path: requestedPath },
      `Handling file download token request for folder ${cwd} (${requestedPath})`,
    );

    try {
      const info = await getDownloadableFileInfo({
        root: cwd,
        relativePath: requestedPath,
      });

      const entry = this.downloadTokenStore.issueToken({
        path: info.path,
        absolutePath: info.absolutePath,
        fileName: info.fileName,
        mimeType: info.mimeType,
        size: info.size,
        fileId: info.fileId,
      });

      this.host.emit({
        type: "file_download_token_response",
        payload: {
          cwd,
          path: info.path,
          token: entry.token,
          fileName: entry.fileName,
          mimeType: entry.mimeType,
          size: entry.size,
          error: null,
          requestId,
        },
      });
    } catch (error) {
      if (error instanceof RequestedPathError)
        this.logger.debug(
          { cwd, path: requestedPath, code: error.code },
          "Download target is unavailable",
        );
      else
        this.logger.error(
          { err: error, cwd, path: requestedPath },
          "Failed to issue download token",
        );
      fail(cwd, getErrorMessage(error));
    }
  }
}
