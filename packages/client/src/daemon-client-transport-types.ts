export interface DaemonTransport {
  /** Resolves once a paced write has drained enough for the next one. */
  send: (data: string | Uint8Array | ArrayBuffer) => void | Promise<void>;
  close: (code?: number, reason?: string) => void;
  /** A host channel acknowledges a frame to a paced destination once its handlers settle. */
  onMessage: (handler: (data: unknown, isBinary: boolean) => void | Promise<void>) => () => void;
  onOpen: (handler: () => void) => () => void;
  onClose: (handler: (event?: unknown) => void) => () => void;
  onError: (handler: (event?: unknown) => void) => () => void;
}

export type DaemonTransportFactory = (options: {
  url: string;
  headers?: Record<string, string>;
  protocols?: string[];
}) => DaemonTransport;

export type WebSocketFactory = (
  url: string,
  options?: { headers?: Record<string, string>; protocols?: string[] },
) => WebSocketLike;

export interface WebSocketLike {
  bufferedAmount?: number;
  readyState: number;
  send: (data: string | Uint8Array | ArrayBuffer) => void;
  close: (code?: number, reason?: string) => void;
  binaryType?: string;
  // Method syntax keeps these bivariant, so sockets that type the event name (DOM, `ws`) fit.
  addEventListener?(event: string, listener: (event: unknown) => void): void;
  removeEventListener?(event: string, listener: (event: unknown) => void): void;
}
