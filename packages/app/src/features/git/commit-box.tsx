// Commit box: the message field and the three commit actions for the selected repository.
// Commit commits what is staged (disabled until something is staged); Stage all & Commit stages
// every change first; Commit & push commits (staging everything first when nothing is staged yet)
// and pushes the branch. Every host.git.* call takes its directory from `props.selectedRepoRoot`.
// A refusal is shown inline with the daemon's own error text; a success clears the message and
// raises a success line and a toast.

import { computed, linkedSignal, resource, signal, View } from "nsh";
import { Alert, Button, Icon, TextField, toast, UiText } from "../../ui";
import type { GitChangesContext } from "./contracts";
import { commitMessageProblem, type CommitPending } from "./branch-logic";
import { isConflict } from "./logic/files";
import { errorMessage, folderName } from "../../core";
import {
  bumpGitRevision,
  buttonSize,
  gitRevision,
  gitSource,
  hostOnline,
  inSheet,
  matchesSource,
  useGitEvents,
  WORKTREE_REFRESH,
} from "./shared";

/** The two secondary commit buttons share a row at the compact control height (32 pt, press area 44) in the sheet. */
const secondarySize = (): "md" | "sm" => (inSheet() ? "sm" : buttonSize());

export function CommitBox(props: GitChangesContext) {
  const tick = useGitEvents(props, { writes: WORKTREE_REFRESH });
  const source = computed(() => gitSource(props, tick));
  const status = resource(source, async (src) => ({
    source: src,
    answer: await src.host.git.status(src.root),
  }));
  const read = computed(() => matchesSource(status(), props)?.answer ?? null);
  /** A refusal comes back in the payload's `error` (resolved, not thrown); a transport failure in `status.error()`. */
  const readError = () => (status.error() !== undefined ? errorMessage(status.error()) : (read()?.error ?? null));
  // A computed: it answers to a change of the repository, not to every change of what the selection reads.
  const root = computed(() => props.selectedRepoRoot());
  const repo = () => folderName(root());

  const pending = signal<CommitPending>("none");
  // The selected repository is the only target: a message, error or success from the previous
  // selection must not carry over to the new one.
  const message = linkedSignal(() => {
    root();
    return "";
  });
  const error = linkedSignal<string | null>(() => {
    root();
    return null;
  });
  const online = computed(() => hostOnline(props.host()));
  // A disconnect makes a success line stale ("Committed" while offline reads as if the host answered);
  // an error stays so the daemon's refusal text is still readable until the next attempt.
  const success = linkedSignal<string | null>(() => {
    root();
    online();
    return null;
  });

  const files = () => read()?.files ?? [];
  // The daemon reports a conflicted file as staged; it is not ready to commit.
  const stagedCount = () => files().filter((file) => file.staged && !isConflict(file)).length;
  const conflictCount = () => files().filter(isConflict).length;
  const conflictReason = () =>
    `${conflictCount()} conflicted ${conflictCount() === 1 ? "file: resolve and stage it" : "files: resolve and stage each one"} first`;
  const dirtyCount = () => files().length;
  const busy = () => pending() !== "none";
  const loaded = () => read() !== null && readError() === null;
  const hasMessage = () => commitMessageProblem(message()) === null;
  const branch = () => read()?.branch ?? null;
  const detached = () => read()?.detached === true;
  // What "Stash & switch" left behind on this branch. Re-read after the app's own Git work and a
  // change of branch, not on every status refresh.
  const stashBranch = computed(() => branch());
  const stashSource = computed(() => {
    const host = props.host();
    const at = stashBranch();
    if (!props.active() || !host || !at || !hostOnline(host)) return null;
    return { host, root: root(), branch: at, key: gitRevision() };
  });
  const stash = resource(stashSource, async (src) => ({
    source: src,
    answer: await src.host.git.stash(src.root, { action: "find" }),
  }));
  const stashEntry = () => {
    const found = stash();
    if (!found || found.source.root !== root() || found.source.branch !== branch()) return null;
    return online() ? (found.answer.entry ?? null) : null;
  };
  const pushReady = () => !detached() && branch() !== null;

  const canCommit = () => online() && loaded() && !busy() && hasMessage() && stagedCount() > 0;
  // Stage all would commit the conflict markers, and so would Commit & push with nothing staged.
  const canStageAll = () => online() && loaded() && !busy() && hasMessage() && dirtyCount() > 0 && conflictCount() === 0;
  const canPush = () =>
    online() && loaded() && !busy() && hasMessage() && dirtyCount() > 0 && pushReady() &&
    (conflictCount() === 0 || stagedCount() > 0);

  const restore = async () => {
    const host = props.host();
    const repoRoot = root();
    const entry = stashEntry();
    if (!host || !repoRoot || !entry || busy()) return;
    error.set(null);
    success.set(null);
    pending.set("restore");
    try {
      const popped = await host.git.stash(repoRoot, { action: "pop", entry });
      bumpGitRevision();
      props.onRepoChanged();
      if (root() !== repoRoot) return;
      if (popped.error) error.set(popped.error);
      else success.set("Restored stashed changes");
    } catch (err) {
      if (root() === repoRoot) error.set(errorMessage(err));
    } finally {
      pending.set("none");
    }
  };

  const run = async (mode: Exclude<CommitPending, "none" | "restore">) => {
    const host = props.host();
    const repoRoot = root();
    if (!host || !repoRoot || busy()) return;
    const messageProblem = commitMessageProblem(message());
    if (messageProblem) {
      error.set(messageProblem);
      return;
    }
    if (mode === "commit" && stagedCount() === 0) {
      error.set("Nothing is staged for commit.");
      return;
    }
    if (mode !== "commit" && dirtyCount() === 0) {
      error.set("No changes to commit.");
      return;
    }
    if (mode === "push" && !pushReady()) {
      error.set("Cannot push a detached HEAD");
      return;
    }
    error.set(null);
    success.set(null);
    pending.set(mode);
    const messageUsed = message().trim();
    // The lines under the box are the selected repository's: a result that lands after switching away
    // is not shown there. A failure still is, in a toast that names its repository.
    const selected = () => root() === repoRoot;
    const refuse = (text: string) => {
      if (selected()) error.set(text);
      else toast.show(`${folderName(repoRoot)}: ${text}`, { variant: "error", durationMs: 3200, testID: "git-commit-failed-toast" });
    };
    const finish = (text: string) => {
      bumpGitRevision();
      props.onRepoChanged();
      if (!selected()) return;
      success.set(text);
      toast.show(text, { variant: "success", testID: "git-commit-toast" });
    };
    try {
      // Stage all & Commit always stages every change; Commit & push stages everything only when
      // nothing is staged yet, so a partial staging stays as it was.
      const needsStageAll = mode === "stage-all" || (mode === "push" && stagedCount() === 0);
      if (needsStageAll) {
        const staged = await host.git.stage(repoRoot, { all: true });
        if (staged.error) {
          refuse(staged.error);
          return;
        }
      }
      const committed = await host.git.commit(repoRoot, { message: messageUsed });
      if (committed.error) {
        refuse(committed.error);
        return;
      }
      const sha = committed.sha ? committed.sha.slice(0, 7) : null;
      if (mode === "push") {
        const pushed = await host.git.sync(repoRoot, "push");
        if (!pushed.ok || pushed.error) {
          // The commit itself landed: clear the message and refresh every read, then report the
          // push failure plainly without hiding that the commit succeeded.
          message.set("");
          bumpGitRevision();
          props.onRepoChanged();
          refuse(pushed.error ?? "Push failed after the commit was made.");
          return;
        }
        message.set("");
        finish(`Committed${sha ? " " + sha : ""} and pushed${pushed.summary ? " · " + pushed.summary : ""}`);
        return;
      }
      message.set("");
      finish(`Committed${sha ? " " + sha : ""}`);
    } catch (err) {
      refuse(errorMessage(err));
    } finally {
      pending.set("none");
    }
  };

  return (
    <View class={`bg-surface0 px-3 md:px-4 ${inSheet() ? "gap-2 py-2" : "gap-3 py-3"}`} testID="git-commit-box">
      {/* The sheet's toolbar, just above, already names the repository and its branch. */}
      <If when={!inSheet()}>
      <View class="flex-row items-center gap-1.5" testID="git-commit-repo-row">
        <Icon name="folder-git-2" size="xs" color="foreground-muted" />
        <UiText
          size="sm"
          color="foreground-muted"
          numberOfLines={1}
          class="max-w-1/2"
          testID="git-commit-repo"
          accessibilityLabel={`Repository ${repo()}`}
        >
          {repo()}
        </UiText>
        <If when={loaded()}>
          <UiText size="sm" color="foreground-muted" numberOfLines={1} class="min-w-0 shrink" testID="git-commit-target">
            {`· ${branch() ?? "detached HEAD"}`}
          </UiText>
        </If>
      </View>
      </If>
      <If when={!online()}>
        <Alert variant="default" size="sm" description="Host is not connected" testID="git-commit-offline" />
      </If>
      <If when={online() && readError()}>
        <UiText size="sm" color="destructive-text" role="alert" testID="git-commit-status-error">
          {readError() ?? ""}
        </UiText>
      </If>
      <If when={stashEntry()}>
        <View class="flex-row items-center gap-1.5" testID="git-stash-row">
          <Icon name="archive" size="sm" color="foreground-muted" />
          <UiText size="sm" color="foreground-secondary" numberOfLines={1} class="min-w-0 flex-1">
            {"Stashed changes"}
          </UiText>
          <Button
            variant="outline"
            size={secondarySize()}
            loading={pending() === "restore"}
            disabled={busy()}
            accessibilityHint={`Put the changes stashed when you left ${branch() ?? "this branch"} back into ${repo()}`}
            testID="git-stash-restore"
            onPress={() => void restore()}
          >
            {"Restore"}
          </Button>
        </View>
      </If>
      <TextField
        value={message()}
        onChange={(value) => {
          message.set(value);
          error.set(null);
          success.set(null);
        }}
        placeholder="Commit message"
        accessibilityLabel="Commit message"
        multiline
        // Two lines in the sheet; the field grows with the text.
        style={inSheet() ? { minHeight: 64 } : undefined}
        disabled={busy() || !online()}
        testID="git-commit-message"
      />
      <If when={error()}>
        <UiText size="sm" color="destructive-text" role="alert" testID="git-commit-error">
          {error() ?? ""}
        </UiText>
      </If>
      <If when={success()}>
        <View class="flex-row items-center gap-1.5" testID="git-commit-success-row">
          <Icon name="circle-check" size="sm" color="status-success" />
          <UiText size="sm" color="status-success" testID="git-commit-success">
            {success() ?? ""}
          </UiText>
        </View>
      </If>
      <View class="gap-2">
        <Button
          variant="default"
          size={buttonSize()}
          loading={pending() === "commit"}
          disabled={!canCommit()}
          accessibilityLabel={`Commit to ${repo()}`}
          accessibilityHint={
            !hasMessage()
              ? "Type a commit message first"
              : stagedCount() === 0
                ? "Stage a file before committing"
                : `Commit ${stagedCount()} staged ${stagedCount() === 1 ? "file" : "files"} to ${repo()}`
          }
          testID="git-commit-submit"
          onPress={() => void run("commit")}
        >
          {pending() === "commit" ? "Committing..." : "Commit"}
        </Button>
        <View class="flex-row flex-wrap gap-2">
          <Button
            variant="secondary"
            size={secondarySize()}
            loading={pending() === "stage-all"}
            disabled={!canStageAll()}
            class="grow"
            accessibilityHint={
              conflictCount() > 0
                ? conflictReason()
                : !hasMessage()
                  ? "Type a commit message first"
                  : read()?.truncated
                    ? "Stage all changed files, listed or not, and commit"
                    : `Stage all ${dirtyCount()} changed ${dirtyCount() === 1 ? "file" : "files"} and commit`
            }
            testID="git-commit-stage-all"
            onPress={() => void run("stage-all")}
          >
            {pending() === "stage-all" ? "Staging..." : "Stage all & Commit"}
          </Button>
          <Button
            variant="outline"
            size={secondarySize()}
            loading={pending() === "push"}
            disabled={!canPush()}
            leftIcon="upload"
            class="grow"
            accessibilityHint={
              conflictCount() > 0 && stagedCount() === 0
                ? conflictReason()
                : !hasMessage()
                ? "Type a commit message first"
                : !pushReady()
                  ? "Cannot push a detached HEAD"
                  : `Commit and push ${branch() ?? ""} in ${repo()}`
            }
            testID="git-commit-push"
            onPress={() => void run("push")}
          >
            {pending() === "push" ? "Pushing..." : "Commit & push"}
          </Button>
        </View>
      </View>
      <If when={dirtyCount() > 0 && !busy()}>
        <UiText size="sm" color="foreground-muted" testID="git-commit-summary">
          {`${dirtyCount()} changed ${dirtyCount() === 1 ? "file" : "files"} · ${stagedCount()} staged`}
        </UiText>
      </If>
      <If when={conflictCount() > 0}>
        <UiText size="sm" color="status-warning" testID="git-commit-conflicts">
          {conflictReason()}
        </UiText>
      </If>
    </View>
  );
}
