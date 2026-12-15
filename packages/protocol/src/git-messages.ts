import type { SessionInboundMessage, SessionOutboundMessage } from "./messages.js";

/** The git request variants of the session inbound union. */
export type GitInboundRequest = Extract<SessionInboundMessage, { type: `git.${string}.request` }>;
export type GitOutboundMessage = Extract<
  SessionOutboundMessage,
  { type: `git.${string}.response` }
>;
