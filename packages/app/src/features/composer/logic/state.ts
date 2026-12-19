// What Enter, Mod+Enter, Alt+Enter, a press and a long press on Send do, and how a submitted or queued draft empties the input.
import type { PreparedPromptFile } from "../../../core";

/** A file in the draft: `part` is what the prompt sends. */
export type ComposerFile = PreparedPromptFile;

/** What a submit hands the owner. */
export interface MessagePayload {
  text: string;
  attachments: readonly ComposerFile[];
  cwd: string;
}

interface SendActionContext {
  isAgentRunning: boolean;
  onQueue: ((payload: MessagePayload) => void) | undefined;
  handleSendMessage: () => void;
  handleQueueMessage: () => void;
}

/** Enter and the default Send: a send while a turn runs steers it (the send is forced). */
export function runDefaultSendAction(ctx: Pick<SendActionContext, "handleSendMessage">): void {
  ctx.handleSendMessage();
}

export type AlternateSendAction = "queue";

/**
 * What Command/Ctrl+Enter and a long-press on Send do instead of the default send: queue the draft while a turn
 * runs. Null while no turn is running, where they send as Enter does.
 */
export function resolveAlternateSendAction(ctx: Pick<SendActionContext, "isAgentRunning" | "onQueue">): AlternateSendAction | null {
  return ctx.isAgentRunning && ctx.onQueue ? "queue" : null;
}

export function runAlternateSendAction(ctx: SendActionContext): void {
  if (resolveAlternateSendAction(ctx) === "queue") ctx.handleQueueMessage();
  else ctx.handleSendMessage();
}

export type MessageInputEnterAction = "alternate-send" | "default-send" | "queue-first";

export interface MessageInputEnterContext {
  submitOnEnter: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey?: boolean;
  onQueueFirst?: (payload: MessagePayload) => boolean;
  isAgentRunning: boolean;
  onQueue: ((payload: MessagePayload) => void) | undefined;
}

export function resolveMessageInputEnterAction(ctx: MessageInputEnterContext): MessageInputEnterAction | null {
  if (!ctx.submitOnEnter) return null;
  if (ctx.shiftKey) return null;
  const hasModifier = ctx.metaKey || ctx.ctrlKey;
  if (ctx.altKey) {
    if (hasModifier) return null;
    if (ctx.isAgentRunning && ctx.onQueueFirst) return "queue-first";
  }
  if (hasModifier && ctx.isAgentRunning && ctx.onQueue) return "alternate-send";
  return "default-send";
}

/** Mod+Enter on an empty composer while a turn runs promotes the next queued prompt (steerNextQueuedPrompt). */
export function shouldSteerNextQueued(input: {
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isAgentRunning: boolean;
  isSubmitLoading: boolean;
  disabled: boolean;
  text: string;
  canSteerNextQueued: boolean;
}): boolean {
  const shortcut = input.metaKey && !input.shiftKey && !input.altKey;
  const available = input.isAgentRunning && !input.isSubmitLoading && !input.disabled;
  return shortcut && available && !input.text.trim() && input.canSteerNextQueued;
}

// ---- composer input helpers ----

export type PrimaryActionKind = "send" | "active" | "none";

export function hasSendableComposerContent(input: {
  hasText: boolean;
  attachments: readonly unknown[];
  hasExternalContent: boolean;
}): boolean {
  return input.hasText || input.attachments.length > 0 || input.hasExternalContent;
}

export function resolvePrimaryActionKind(input: {
  hasSendableContent: boolean;
  allowEmptySubmit: boolean;
  isAgentRunning: boolean;
  isSubmitLoading: boolean;
}): PrimaryActionKind {
  if (input.hasSendableContent || input.allowEmptySubmit) return "send";
  if (input.isAgentRunning) return "active";
  if (input.isSubmitLoading) return "send";
  return "none";
}

export function computeSendButtonState(input: {
  disabled: boolean;
  isSubmitDisabled: boolean;
  isSubmitLoading: boolean;
  hasLoadingPress: boolean;
}) {
  const canPressLoadingButton = input.isSubmitLoading && input.hasLoadingPress;
  const isSendButtonDisabled =
    input.disabled || (!canPressLoadingButton && (input.isSubmitDisabled || input.isSubmitLoading));
  return { canPressLoadingButton, isSendButtonDisabled };
}

/** A reason Send is unavailable replaces its hint and tooltip, and the shortcut that cannot run. */
export function resolveSendCopy(input: {
  isSendButtonDisabled: boolean;
  submitDisabledReason: string | undefined;
  hint: string | undefined;
  tooltipLabel: string;
}) {
  const blocked = input.isSendButtonDisabled ? input.submitDisabledReason : undefined;
  return {
    blocked,
    hint: blocked ?? input.hint,
    tooltipLabel: blocked ?? input.tooltipLabel,
    sendKeys: blocked ? null : ["Enter"],
  };
}
