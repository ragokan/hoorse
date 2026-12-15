import type {
  KnownStatusPayload,
  SessionInboundMessage,
  SessionOutboundMessage,
} from "./messages.js";

type Request = Extract<SessionInboundMessage, { requestId?: string }>;
export type ReplyType<T extends string> = T extends `${infer P}.request`
  ? `${P}.response`
  : T extends `${infer P}_request`
    ? `${P}_response`
    : `${T}_response`;
type CorrelatedType<M> = M extends { type: infer T; payload: infer P }
  ? "requestId" extends keyof P
    ? T
    : never
  : never;
type StatusReply = Extract<KnownStatusPayload, { requestId: string }>["status"];
type ExceptionalReply = Exclude<
  CorrelatedType<Exclude<SessionOutboundMessage, { type: "status" }>>,
  ReplyType<Request["type"]> | "rpc_error"
>;

// Naming is a protocol convention, not proof. Every nonconforming correlated output
// must declare its originating request; additions to the wire union fail typecheck here.
const exceptions = {
  pong: ["ping"],
} satisfies Record<ExceptionalReply, readonly Request["type"][]>;
const statuses = {
  restart_requested: ["restart_server_request"],
} satisfies Record<StatusReply, readonly Request["type"][]>;

export function replyType(requestType: string): string {
  if (requestType.endsWith(".request")) return `${requestType.slice(0, -8)}.response`;
  if (requestType.endsWith("_request")) return `${requestType.slice(0, -8)}_response`;
  return `${requestType}_response`;
}

export function isReply(
  request: { type: SessionInboundMessage["type"]; requestId?: string },
  message: SessionOutboundMessage,
): boolean {
  if (
    typeof request.requestId !== "string" ||
    !("payload" in message) ||
    !("requestId" in message.payload) ||
    message.payload.requestId !== request.requestId
  )
    return false;
  if (message.type === "rpc_error") return message.payload.requestType === request.type;
  const declared: Readonly<Record<string, readonly string[]>> =
    message.type === "status" ? statuses : exceptions;
  const key = message.type === "status" ? message.payload.status : message.type;
  if (Object.hasOwn(declared, key)) return declared[key].includes(request.type);
  if (message.type === "status") return false;
  return message.type === replyType(request.type);
}
