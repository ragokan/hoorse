// Session notifications (completion, failure, permission, question): the shared protocol module,
// guarded. That module builds an `Intl.Segmenter` when it loads,
// which NSH lacks, so `./intl` installs a fallback first.
//
// These are declarations, not `export { … } from` re-exports, on purpose. The dev bundle (`nsh dev`,
// `nsh run`) resolves an import through a re-exporting module to the module that defines it, so
// importers of a re-export would load the protocol module directly and skip this file's `./intl`
// import. A declaration is a binding of this module: every importer requires this module, and
// this module requires `./intl` first, in every bundle kind and for every entry.
// Keep it that way, and import these from core, never from "@hoorse/protocol/session-notification".
//
// `readSessionAttention(event)` reads an attention event; `buildSessionNotification({ serverId,
// attention, session, assistantText })` builds the local notification (title, body, data);
// `sessionAssistantPreview(page, eventID)` picks a completion's reply text from a newest-first
// message page (HostStore.completionPreview reads it; HostStore.sessionNotification does all three).
import "./intl";
import * as protocol from "@hoorse/protocol/session-notification";

export const buildSessionNotification = protocol.buildSessionNotification;
export const buildSessionPushNotification = protocol.buildSessionPushNotification;
export const readSessionAttention = protocol.readSessionAttention;
export const sessionAssistantPreview = protocol.sessionAssistantPreview;
export const SessionSettlement = protocol.SessionSettlement;
export type { SessionAttention } from "@hoorse/protocol/session-notification";
