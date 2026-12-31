import { waitFor } from "../../../../../test-utils/bun.js";
import {
  WSOutboundMessageSchema,
  type DaemonPermission,
  type SessionInboundMessage,
  type SessionOutboundMessage,
} from "@hoorse/protocol/messages";

/** A physical application socket, including the daemon's real admission and wire validation. */
export async function openSessionSocket(
  port: number,
  clientId: string = crypto.randomUUID(),
  sessionPermissions?: readonly DaemonPermission[],
  password?: string,
) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const messages: SessionOutboundMessage[] = [];
  socket.addEventListener("message", (event) => {
    if (typeof event.data !== "string") return;
    const frame = WSOutboundMessageSchema.assert(JSON.parse(event.data));
    if (frame.type === "session") messages.push(frame.message);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    socket.send(
      JSON.stringify({
        type: "hello",
        protocolVersion: 2,
        clientId,
        clientType: "cli",
        ...(sessionPermissions ? { sessionPermissions } : {}),
        ...(password ? { auth: { kind: "password", password } } : {}),
      }),
    );
    await waitFor(() => expectInfo(messages));
  } catch (error) {
    socket.close();
    throw error;
  }
  return {
    messages,
    closed: new Promise<void>((resolve) =>
      socket.addEventListener("close", () => resolve(), { once: true }),
    ),
    send(message: SessionInboundMessage) {
      socket.send(JSON.stringify({ type: "session", message }));
    },
    /** Sends a request this protocol version no longer has, as an older app still does. */
    sendRemoved(message: { type: string; requestId: string }) {
      socket.send(JSON.stringify({ type: "session", message }));
    },
    async reply<Type extends SessionOutboundMessage["type"]>(
      type: Type,
      requestId: string,
      options?: { timeout: number },
    ) {
      const find = () =>
        messages.find(
          (message): message is Extract<SessionOutboundMessage, { type: Type }> =>
            message.type === type &&
            "requestId" in message.payload &&
            message.payload.requestId === requestId,
        );
      await waitFor(() => {
        if (!find()) throw new Error(`Waiting for ${type} ${requestId}`);
      }, options);
      const response = find();
      if (!response) throw new Error(`Missing ${type} ${requestId}`);
      return response;
    },
    async close() {
      if (socket.readyState === WebSocket.CLOSED) return;
      const closed = new Promise<void>((resolve) =>
        socket.addEventListener("close", () => resolve(), { once: true }),
      );
      socket.close();
      await closed;
    },
  };
}

function expectInfo(messages: SessionOutboundMessage[]) {
  if (
    !messages.some(
      (message) => message.type === "status" && message.payload.status === "server_info",
    )
  )
    throw new Error("Waiting for application admission");
}
