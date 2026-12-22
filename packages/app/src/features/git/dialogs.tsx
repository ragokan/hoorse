// Track C's dialogs: the discard confirmation (asked before any discard, from Track B through
// `gitDialogs()`) and the dirty-branch choice (Commit & switch / Stash & switch / Cancel).
//
// The discard confirmation is ui's confirmDialog: it names the paths, says it cannot be undone
// and warns for untracked files (removed from disk). The dirty-branch dialog is a controlled ui
// Dialog (a bottom sheet on phones, a card on wide windows) fed by a small imperative store: the
// branch sheet asks it through `askDirtySwitch` and the registered `gitDialogs().confirmDirtySwitch`
// uses the same store. `register-c.tsx` registers `DirtySwitchHost` as an app-wide overlay so the
// dialog shows above the Changes tab (and above the branch sheet) wherever it was asked from.

import { linkedSignal, signal, View } from "nsh";
import type { SidePanelScope } from "../../app";
import { Button, confirmDialog, Dialog, TextField, UiText } from "../../ui";
import type { DiscardConfirmation, GitDialogs } from "./contracts";
import { commitMessageProblem, type DirtyBranchChoice } from "./branch-logic";
import { folderName } from "../../core";
import { buttonSize } from "./shared";

/** The text the discard confirmation shows: it names the paths, says it cannot be undone and warns
 * when untracked files will be removed from disk. */
export function discardConfirmationMessage(
  input: Pick<DiscardConfirmation, "paths" | "untracked" | "added" | "renamedFrom">,
): { title: string; message: string } {
  const paths = input.paths;
  const untracked = input.untracked === true;
  if (input.renamedFrom !== undefined) {
    return {
      title: "Discard changes?",
      message: `Discard the rename of ${input.renamedFrom} to ${paths[0]}? ${input.renamedFrom} comes back and ${paths[0]} is removed from disk. This cannot be undone.`,
    };
  }
  const warning = untracked ? " Untracked files will be removed from disk." : "";
  if (paths.length === 1) {
    const path = paths[0]!;
    return {
      title: "Discard changes?",
      message: untracked
        ? `Discard changes to ${path}? This untracked file will be removed from disk. This cannot be undone.`
        : input.added
          ? `Discard changes to ${path}? This new file will be removed from disk. This cannot be undone.`
          : `Discard changes to ${path}? This cannot be undone.`,
    };
  }
  // Name the paths (up to four, then a count) so the confirmation says what is being discarded.
  const listed = paths.slice(0, 4).join(", ");
  const more = paths.length > 4 ? ` and ${paths.length - 4} more` : "";
  return {
    title: "Discard changes?",
    message: `Discard changes to ${listed}${more}? This cannot be undone.${warning}`,
  };
}

/** Asks the user to confirm discarding paths; resolves true only on an explicit confirmation. */
export async function confirmDiscard(input: DiscardConfirmation): Promise<boolean> {
  const { title, message } = discardConfirmationMessage(input);
  return confirmDialog({ title, message, confirmLabel: "Discard", cancelLabel: "Cancel", destructive: true });
}

export interface DirtySwitchInput {
  scope: SidePanelScope;
  /** The repository root the branch belongs to; its name labels the dialog. */
  repoRoot: string;
  /** The branch the user picked. */
  branch: string;
  /** The daemon's dirty-tree refusal text, kept plain. */
  reason?: string;
}

export type DirtySwitchAnswer =
  | { choice: "commit"; message: string }
  | { choice: "stash" }
  | { choice: "cancel" };

interface PendingDirty {
  input: DirtySwitchInput;
  resolve: (answer: DirtySwitchAnswer) => void;
}

const pending = signal<PendingDirty | null>(null);

/**
 * Opens the dirty-branch dialog and resolves with the user's choice once they pick one (or close
 * it, which resolves "cancel"). "commit" carries the message they typed for the commit.
 */
export function askDirtySwitch(input: DirtySwitchInput): Promise<DirtySwitchAnswer> {
  return new Promise((resolve) => {
    pending.set({ input, resolve });
  });
}

function settle(answer: DirtySwitchAnswer): void {
  const current = pending();
  if (!current) return;
  pending.set(null);
  current.resolve(answer);
}

/** Asks and cancels any previous unanswered request without a choice (a page leaving). */
export function cancelDirtySwitch(): void {
  settle({ choice: "cancel" });
}

/**
 * The dirty-branch dialog host, mounted once as an app-wide overlay by `register-c.tsx` (and by
 * the dev entry). Renders nothing while no request is pending.
 */
export function DirtySwitchHost() {
  // A new request always starts on the three-way choice with an empty message; an answer takes the dialog
  // back there while it leaves.
  const step = linkedSignal<"choice" | "commit">(() => {
    pending();
    return "choice";
  });
  const message = linkedSignal(() => {
    pending();
    return "";
  });
  const messageError = linkedSignal<string | null>(() => {
    pending();
    return null;
  });
  const close = () => settle({ choice: "cancel" });
  const openCommit = () => {
    message.set("");
    messageError.set(null);
    step.set("commit");
  };
  const submitCommit = () => {
    const problem = commitMessageProblem(message());
    if (problem) {
      messageError.set(problem);
      return;
    }
    settle({ choice: "commit", message: message().trim() });
  };
  const request = () => pending();
  return (
    <Dialog
      open={request() !== null}
      onClose={close}
      title="Uncommitted changes"
      testID="git-dirty-dialog"
      footerAlign="stack"
      footer={
        <If
          when={step() === "choice"}
          else={
            <View class="gap-3">
              <Button variant="default" size={buttonSize()} testID="git-dirty-commit-submit" onPress={submitCommit}>
                {"Commit & switch"}
              </Button>
              <Button variant="secondary" size={buttonSize()} testID="git-dirty-commit-cancel" onPress={close}>
                {"Cancel"}
              </Button>
            </View>
          }
        >
          <Button
            variant="default"
            size={buttonSize()}
            leftIcon="check"
            testID="git-dirty-commit"
            onPress={openCommit}
          >
            {"Commit & switch"}
          </Button>
          <Button
            variant="secondary"
            size={buttonSize()}
            leftIcon="archive"
            testID="git-dirty-stash"
            onPress={() => settle({ choice: "stash" })}
          >
            {"Stash & switch"}
          </Button>
          <Button variant="ghost" size={buttonSize()} testID="git-dirty-cancel" onPress={close}>
            {"Cancel"}
          </Button>
        </If>
      }
    >
      <If when={request()}>
        {(current) => (
          <If
            when={step() === "choice"}
            else={
              <View class="gap-4">
                <UiText size="base" color="foreground-secondary" testID="git-dirty-commit-body">
                  {`Stages and commits every change in ${folderName(current().input.repoRoot)}, then switches to ${current().input.branch}.`}
                </UiText>
                <TextField
                  value={message()}
                  onChange={(value) => {
                    message.set(value);
                    messageError.set(null);
                  }}
                  placeholder="Commit message"
                  accessibilityLabel="Commit message"
                  autoFocus
                  testID="git-dirty-message"
                  onSubmit={submitCommit}
                />
                <If when={messageError()}>
                  <UiText size="sm" color="destructive-text" role="alert" testID="git-dirty-error">
                    {messageError() ?? ""}
                  </UiText>
                </If>
              </View>
            }
          >
            <View class="gap-3">
              <UiText size="base" color="foreground-secondary" testID="git-dirty-body">
                {`Switching to ${current().input.branch} in ${folderName(current().input.repoRoot)} would overwrite uncommitted changes. Commit them first, or stash them and switch.`}
              </UiText>
              <If when={current().input.reason}>
                <UiText size="sm" color="destructive-text" testID="git-dirty-reason">
                  {current().input.reason ?? ""}
                </UiText>
              </If>
              <UiText size="sm" color="foreground-muted">
                {"Stash & switch keeps your changes safe in the stash, including untracked files."}
              </UiText>
            </View>
          </If>
        )}
      </If>
    </Dialog>
  );
}

/** The Track C dialog implementation the contract asks Track B to call. */
export const gitDialogs: GitDialogs = {
  confirmDiscard,
  async confirmDirtySwitch(input) {
    const answer = await askDirtySwitch({ scope: input.scope, repoRoot: input.repoRoot, branch: input.branch });
    const choice: DirtyBranchChoice = answer.choice;
    return choice;
  },
};
