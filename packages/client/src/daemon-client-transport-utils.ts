import type { DaemonTransport } from "./daemon-client-transport-types.js";

function copyArrayBufferViewToBuffer(data: ArrayBufferView): ArrayBuffer {
  const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const out = new Uint8Array(view.byteLength);
  out.set(view);
  return out.buffer;
}

export interface TransportMessage {
  data: string | ArrayBuffer;
  isBinary: boolean;
}

export function extractTransportMessage(event: unknown, nodeIsBinary?: boolean): TransportMessage {
  const raw =
    event && typeof event === "object" && "data" in event
      ? (event as { data: unknown }).data
      : event;
  const isBinary = nodeIsBinary ?? typeof raw !== "string";
  if (!isBinary) {
    return { data: decodeMessageData(raw) ?? String(raw ?? ""), isBinary: false };
  }
  if (raw instanceof ArrayBuffer) return { data: raw, isBinary: true };
  if (ArrayBuffer.isView(raw)) {
    return { data: copyArrayBufferViewToBuffer(raw), isBinary: true };
  }
  return { data: String(raw ?? ""), isBinary: true };
}

export function describeTransportClose(event?: unknown): string {
  if (!event) {
    return "Transport closed";
  }
  if (event instanceof Error) {
    return event.message;
  }
  if (typeof event === "string") {
    return event;
  }
  if (typeof event === "object") {
    const record = event as { reason?: unknown; message?: unknown; code?: unknown };
    if (typeof record.reason === "string" && record.reason.trim().length > 0) {
      return record.reason.trim();
    }
    if (typeof record.message === "string" && record.message.trim().length > 0) {
      return record.message.trim();
    }
    if (typeof record.code === "number") {
      return `Transport closed (code ${record.code})`;
    }
  }
  return "Transport closed";
}

export function describeTransportError(event?: unknown): string {
  if (!event) {
    return "Transport error";
  }
  if (event instanceof Error) {
    return event.message;
  }
  if (typeof event === "string") {
    return event;
  }
  if (typeof event === "object") {
    const record = event as { message?: unknown };
    if (typeof record.message === "string" && record.message.trim().length > 0) {
      return record.message.trim();
    }
  }
  return "Transport error";
}

export function decodeMessageData(data: unknown): string | null {
  if (data === null || data === undefined) {
    return null;
  }
  if (typeof data === "string") {
    return data;
  }
  // ignoreBOM keeps a leading byte-order mark in the text, as Buffer's utf8 decode did before.
  if (typeof ArrayBuffer !== "undefined" && data instanceof ArrayBuffer) {
    if (typeof TextDecoder !== "undefined") {
      return new TextDecoder("utf-8", { ignoreBOM: true }).decode(data);
    }
  }
  if (ArrayBuffer.isView(data)) {
    const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (typeof TextDecoder !== "undefined") {
      return new TextDecoder("utf-8", { ignoreBOM: true }).decode(view);
    }
  }
  if (typeof (data as { toString?: () => string }).toString === "function") {
    return (data as { toString: () => string }).toString();
  }
  return null;
}

/** A message bigger than the connection carries. Nothing was sent, and the connection stays up. */
export class DaemonMessageTooLargeError extends Error {
  constructor(
    readonly size: number,
    readonly limit: number,
  ) {
    const toMiB = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1);
    super(
      `Message is too large to send (${toMiB(size)} MiB). The limit is ${toMiB(limit)} MiB, so send fewer or smaller attachments.`,
    );
    this.name = "DaemonMessageTooLargeError";
  }
}

/** The four listener sets a host transport fires, and the DaemonTransport subscriptions over them. */
export function createTransportListeners() {
  const opens = new Set<() => void>();
  const closes = new Set<(event?: unknown) => void>();
  const errors = new Set<(event?: unknown) => void>();
  const messages = new Set<(data: unknown, isBinary: boolean) => void | Promise<void>>();
  const subscribe: Pick<DaemonTransport, "onOpen" | "onClose" | "onError" | "onMessage"> = {
    onOpen(handler) {
      opens.add(handler);
      return () => opens.delete(handler);
    },
    onClose(handler) {
      closes.add(handler);
      return () => closes.delete(handler);
    },
    onError(handler) {
      errors.add(handler);
      return () => errors.delete(handler);
    },
    onMessage(handler) {
      messages.add(handler);
      return () => messages.delete(handler);
    },
  };
  return { opens, closes, errors, messages, subscribe };
}
