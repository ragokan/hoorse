// The composer feature (features.md §6). See README.md.
export { Composer, type ComposerProps } from "./Composer";
/** A one-off session error, shown in its mounted composer. Actions can use `runSessionAction` directly. */
export { failSessionAction as showComposerError } from "../../app";
export { MessageInput, type MessageInputHandle, type MessageInputProps } from "./ui/message-input";
export { useComposerDock } from "./ui/dock";
export { AgentControls, type AgentControlsModel } from "./ui/agent-controls";
export { createCompletions, type CompletionsState } from "./completions";
export { attachFolderPath, attachmentController } from "./attachments";
export { newSessionAgentControls, sessionAgentControls } from "./controls";
export { agentControlContributions, useAgentControlPalette } from "./palette-actions";
export { registerComposerActions } from "./actions";
export { attachComposerEditor, attachComposerFile, insertComposerCommand, insertComposerTrigger, openComposerModelPicker } from "./insert-command";
export { CLIENT_COMMAND_NAMES } from "./logic/client-commands";
export {
  type ComposerDraft,
  type NewDraftSetup,
  draftKey,
  flushComposerDrafts,
  newSessionDraft,
  openComposerDraft,
  prepareNewSessionDraft,
  resetComposerDrafts,
  sessionDraft,
  draftForAttachment,
} from "./draft";
export { MESSAGE_PLACEHOLDER } from "./logic/labels";
export { composerTrackControlClearance, composerTrackRailHeight, composerTrackTailClearance } from "./tracks/bar";
