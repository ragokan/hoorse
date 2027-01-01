import { householdChrome } from "../../../app/layout/household-chrome";
import type { AlternateSendAction } from "./state";

export function resolveSubmitAccessibilityLabel(input: {
  submitButtonAccessibilityLabel: string | undefined;
  canPressLoadingButton: boolean;
  isAgentRunning: boolean;
}): string {
  if (input.submitButtonAccessibilityLabel) return input.submitButtonAccessibilityLabel;
  if (input.canPressLoadingButton) return "Interrupt agent";
  if (input.isAgentRunning) return "Send and steer";
  return "Send message";
}

export function resolveSubmitAccessibilityHint(input: {
  canPressLoadingButton: boolean;
  alternateSendAction: AlternateSendAction | null;
}): string | undefined {
  if (input.canPressLoadingButton || !input.alternateSendAction) return undefined;
  return input.alternateSendAction === "queue" ? "Long press to queue" : "Long press to send now";
}

export function resolveSendTooltipLabel(input: { submitButtonAccessibilityLabel: string | undefined }): string {
  if (input.submitButtonAccessibilityLabel) return input.submitButtonAccessibilityLabel;
  return "Send";
}

/** The input's placeholder, the mockup's at every width (Trustme's household chats say "Message <agent>"). */
export function messagePlaceholder(hostId: string, directory: string | undefined): string {
  return householdChrome().composerPlaceholder(hostId, directory);
}
