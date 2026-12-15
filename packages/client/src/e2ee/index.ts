/**
 * End-to-end encryption for backup routes. docs/security.md#encrypted-routes owns the rules.
 * Import from `@hoorse/client/e2ee`. Nothing here picks a crypto implementation: every caller
 * passes its `E2eePrimitives`. The JavaScript one is `@hoorse/client/e2ee/noble`, kept out of
 * this entry so the iOS and Android bundles never import it.
 */
export {
  createEncryptedTransportFactory,
  E2EE_CLOSE_CODE,
  E2EE_DAEMON_HANDSHAKE_CLOSE_CODE,
  E2EE_DAEMON_RECORD_CLOSE_CODE,
  E2EE_HANDSHAKE_FAILED,
  E2EE_RANDOMNESS_UNAVAILABLE,
  E2EE_RECORD_REJECTED,
  E2EE_WS_PATH,
} from "./transport.js";
export {
  decodeDaemonPublicKey,
  deriveE2eePublicKey,
  encodeDaemonPublicKey,
  generateE2eeKeyPair,
  type E2eeKeyPair,
} from "./keys.js";
export {
  acceptE2eeHandshake,
  E2EE_HANDSHAKE_MESSAGE_BYTES,
  E2eeChannel,
  maxSealedPlaintextBytes,
  sealedByteLength,
  startE2eeHandshake,
  type E2eeFrame,
} from "./channel.js";
export { NoiseProtocolError } from "./noise/index.js";
export { type E2eePrimitives } from "./primitives.js";
export { failedE2eeKnownAnswer } from "./known-answers.js";
