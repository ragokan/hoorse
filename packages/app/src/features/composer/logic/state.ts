// What a draft sends, and what the Send button shows.
import type { PreparedPromptFile } from "../../../core";

/** A file in the draft: `part` is what the prompt sends. */
export type ComposerFile = PreparedPromptFile;

export type AlternateSendAction = "queue";

// ---- composer input helpers ----

export type PrimaryActionKind = "send" | "active" | "none";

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
