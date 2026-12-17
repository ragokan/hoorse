// The composer feature (features.md §6). See README.md.
export { Composer } from "./Composer";
/** A one-off session error, shown in its mounted composer. Actions can use `runSessionAction` directly. */
export { MessageInput, type MessageInputHandle } from "./ui/message-input";
export { useComposerDock } from "./ui/dock";
export { AgentControls } from "./ui/agent-controls";
export { createCompletions } from "./completions";
export { attachFolderPath, attachmentController } from "./attachments";
export { newSessionAgentControls, sessionAgentControls } from "./controls";
export { useAgentControlPalette } from "./palette-actions";
export { registerComposerActions } from "./actions";
export { insertComposerCommand } from "./insert-command";
export { CLIENT_COMMAND_NAMES } from "./logic/client-commands";
export {
  flushComposerDrafts,
  newSessionDraft,
  prepareNewSessionDraft,
  draftForAttachment,
} from "./draft";
export { MESSAGE_PLACEHOLDER } from "./logic/labels";
export { composerTrackControlClearance, composerTrackRailHeight, composerTrackTailClearance } from "./tracks/bar";
export { createSessionTasks, type SessionTasks } from "./tracks/session-tasks";
