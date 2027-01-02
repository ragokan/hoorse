// Sync actions: the Changes toolbar's ahead/behind readout and its Push, Pull and overflow menu
// (Fetch, Refresh). The Changes tab's repo row already shows the repository name, so the readout
// keeps it in its accessible names ("↑2 ↓1 in aurora", "Sync aurora") without repeating it on
// screen. Pull is fast-forward only and push never forces: the daemon refuses both and this UI
// offers neither. A repository with no commits reads "No commits yet" and offers no Push. A missing upstream reads "Not published" in the readout (Push's tooltip and hint say it publishes to origin); a detached HEAD is explained inline; when an action fails
// the daemon's own text is shown. Every host.git.* call passes `props.selectedRepoRoot()` as its
// directory, never the session folder.

import { computed, linkedSignal, resource, signal, View } from "nsh";
import { Button, controlSizing, IconButton, Menu, MenuItem, toast, TOOLTIP_DELAY, UiText } from "../../ui";
import type { GitChangesContext } from "./contracts";
import { canPush, NO_COMMITS, syncCounts } from "./branch-logic";
import { errorMessage, folderName } from "../../core";
import {
  bumpGitRevision,
  buttonSize,
  sheetToolProps,
  gitSource,
  GitToolbarWidth,
  hostOnline,
  matchesSource,
  useGitEvents,
  WORKTREE_REFRESH,
} from "./shared";

type SyncKind = "fetch" | "pull" | "push";

const VERB: Record<SyncKind, string> = { fetch: "Fetched", pull: "Pulled", push: "Pushed" };

/** Below this toolbar width Push and Pull become icon buttons, so the repo and branch names fit. */
const COMPACT_TOOLBAR_WIDTH = 560;

export function SyncActions(props: GitChangesContext) {
  const toolbarWidth = GitToolbarWidth();
  const tick = useGitEvents(props, { writes: WORKTREE_REFRESH });
  const source = computed(() => gitSource(props, tick));
  const status = resource(source, async (src) => ({
    source: src,
    answer: await src.host.git.status(src.root),
  }));
  const read = computed(() => matchesSource(status(), props)?.answer ?? null);
  /** A refusal comes back in the payload's `error` (resolved, not thrown); a transport failure in `status.error()`. */
  const readError = () => (status.error() !== undefined ? errorMessage(status.error()) : (read()?.error ?? null));
  const pending = signal<SyncKind | null>(null);
  const menuOpen = signal(false);
  // A sync result belongs to the repository it ran in; switching selection starts clean. A computed
  // answers to a change of the repository, not to every change of what the selection reads.
  const selectedRoot = computed(() => props.selectedRepoRoot());
  const error = linkedSignal<string | null>(() => {
    selectedRoot();
    return null;
  });
  const online = computed(() => hostOnline(props.host()));
  // A disconnect makes a success line stale; an error stays readable until the next attempt.
  const success = linkedSignal<string | null>(() => {
    selectedRoot();
    online();
    return null;
  });

  const touch = () => controlSizing() === "touch";
  // Icon-only Push/Pull on a phone and in a narrow side panel; labelled buttons on a wide one.
  const compactIcons = () => touch() || toolbarWidth() < COMPACT_TOOLBAR_WIDTH;
  // A long inline notice must not widen the toolbar row and squeeze the repo and branch names.
  const statusTextClass = () => (!compactIcons() ? "" : touch() ? "max-w-[170px]" : "max-w-[240px]");
  const repo = () => folderName(props.selectedRepoRoot());
  const ahead = () => read()?.ahead ?? 0;
  const behind = () => read()?.behind ?? 0;
  const counts = () => syncCounts(ahead(), behind());
  const branch = () => read()?.branch ?? null;
  const detached = () => read()?.detached === true;
  const upstream = () => read()?.upstream ?? null;
  const unborn = () => read()?.unborn === true;
  const operation = () => read()?.operation ?? null;
  const busy = () => pending() !== null;
  const loaded = () => read() !== null && readError() === null;

  /** Why Push cannot run right now, or null when it can. Shown as the button's disabled reason. */
  const pushBlocked = (): string | null => {
    if (!online()) return "Host is not connected";
    if (readError()) return "The repository status could not be read";
    if (!loaded()) return "Reading the repository...";
    return canPush({ branch: branch(), detached: detached(), operations: operation(), unborn: unborn() }).reason ?? null;
  };
  /** Why Pull cannot run right now, or null when it can (fast-forward only, so it needs an upstream). */
  const pullBlocked = (): string | null => {
    if (!online()) return "Host is not connected";
    if (readError()) return "The repository status could not be read";
    if (!loaded()) return "Reading the repository...";
    if (detached() || !branch()) return "Cannot pull a detached HEAD";
    if (operation()) return `Finish the in-progress ${operation()} first`;
    if (!upstream()) {
      return unborn() ? NO_COMMITS : `${branch() ?? "This branch"} has no upstream branch yet. Push first to publish it.`;
    }
    return null;
  };
  const operationLabel = () => {
    const op = operation();
    return op ? `${op[0]!.toUpperCase()}${op.slice(1)}` : "";
  };
  const noUpstream = () => loaded() && branch() !== null && !detached() && upstream() === null;
  /** Why a branch with nothing to compare reads as it does: it is not "up to date" with nothing. */
  const unpublished = () => (loaded() && unborn() ? NO_COMMITS : noUpstream() ? "Not published" : "");
  /** The readout: counts, else why there are none to have, else up to date. */
  const readout = () => counts() || unpublished() || (touch() ? "✓" : "Up to date");
  const readoutName = () => counts() || unpublished() || "Up to date";
  const pushLabel = () =>
    noUpstream() ? `Publish ${branch() ?? ""} in ${repo()} to origin` : `Push ${branch() ?? ""} in ${repo()}`;

  const run = async (kind: SyncKind) => {
    const host = props.host();
    const repoRoot = props.selectedRepoRoot();
    if (!host || !repoRoot || busy()) return;
    error.set(null);
    success.set(null);
    pending.set(kind);
    // The lines under the buttons are the selected repository's; a toast names its own.
    const selected = () => selectedRoot() === repoRoot;
    const fail = (text: string) => {
      if (selected()) error.set(text);
      else toast.show(`${folderName(repoRoot)}: ${text}`, { variant: "error", durationMs: 3200, testID: "git-sync-failed-toast" });
    };
    try {
      const answer = await host.git.sync(repoRoot, kind);
      if (!answer.ok || answer.error) {
        fail(answer.error ?? `${kind[0]!.toUpperCase()}${kind.slice(1)} failed.`);
        return;
      }
      const text = `${VERB[kind]} ${folderName(repoRoot)}${answer.summary ? " · " + answer.summary : ""}`;
      if (selected()) success.set(text);
      toast.show(text, { variant: "success", testID: "git-sync-toast" });
      bumpGitRevision();
      props.onRepoChanged();
    } catch (err) {
      fail(errorMessage(err));
    } finally {
      pending.set(null);
    }
  };

  return (
    <View
      class={`min-w-0 shrink gap-1 ${compactIcons() ? (touch() ? "max-w-[188px]" : "max-w-[250px]") : ""}`}
      testID="git-sync-actions"
      accessibilityLabel={`Sync ${repo()}`}
    >
      <View class={`flex-row items-center justify-end ${touch() ? "gap-1" : "gap-1.5"}`}>
        <If when={loaded()}>
          <UiText
            mono
            size="sm"
            color={ahead() > 0 || behind() > 0 ? "foreground-secondary" : "foreground-muted"}
            numberOfLines={1}
            class="min-w-0 shrink"
            accessibilityLabel={`${readoutName()} in ${repo()}`}
            testID="git-sync-counts"
          >
            {readout()}
          </UiText>
        </If>
        <If when={compactIcons()}>
          <IconButton
            icon="arrow-up"
            size="large"
            {...sheetToolProps()}
            color="foreground-secondary"
            accessibilityLabel={pushLabel()}
            tooltip={pushLabel()}
            tooltipDelay={TOOLTIP_DELAY.toolbar}
            disabled={busy() || pushBlocked() !== null}
            testID="git-sync-push"
            onPress={() => void run("push")}
          />
          <IconButton
            icon="arrow-down"
            size="large"
            {...sheetToolProps()}
            color="foreground-secondary"
            accessibilityLabel={`Pull ${branch() ?? ""} in ${repo()}`}
            tooltip={`Pull ${branch() ?? ""} in ${repo()} (fast-forward only)`}
            tooltipDelay={TOOLTIP_DELAY.toolbar}
            disabled={busy() || pullBlocked() !== null}
            testID="git-sync-pull"
            onPress={() => void run("pull")}
          />
        </If>
        <If when={!compactIcons()}>
          <Button
            variant="secondary"
            size={buttonSize()}
            leftIcon="arrow-up"
            loading={pending() === "push"}
            disabled={busy() || pushBlocked() !== null}
            accessibilityHint={pushBlocked() ?? (noUpstream() ? pushLabel() : `Push ${branch() ?? ""} in ${repo()} to ${upstream() ?? "origin"}`)}
            testID="git-sync-push"
            onPress={() => void run("push")}
          >
            {pending() === "push" ? "Pushing..." : "Push"}
          </Button>
          <Button
            variant="outline"
            size={buttonSize()}
            leftIcon="arrow-down"
            loading={pending() === "pull"}
            disabled={busy() || pullBlocked() !== null}
            accessibilityHint={pullBlocked() ?? `Pull ${branch() ?? ""} in ${repo()} (fast-forward only)`}
            testID="git-sync-pull"
            onPress={() => void run("pull")}
          >
            {pending() === "pull" ? "Pulling..." : "Pull"}
          </Button>
        </If>
        <Menu
          open={menuOpen()}
          onOpenChange={(next) => menuOpen.set(next)}
          trigger={
            <IconButton
              icon="dots-vertical"
              size="large"
              {...sheetToolProps()}
              accessibilityLabel={`More sync actions in ${repo()}`}
              tooltip={`More sync actions in ${repo()}`}
              tooltipDelay={TOOLTIP_DELAY.toolbar}
              active={menuOpen()}
              disabled={busy() || !online()}
              testID="git-sync-overflow"
            />
          }
          align="end"
          width={220}
          compactMode="sheet"
          sheetTitle={`Sync ${repo()}`}
          testID="git-sync-menu"
          contentTestID="git-sync-menu-content"
        >
          <MenuItem
            label="Fetch"
            icon="refresh-cw"
            description={`Fetch ${repo()} from its remote`}
            pending={pending() === "fetch"}
            disabled={busy() || !online()}
            testID="git-sync-fetch"
            onSelect={() => void run("fetch")}
          />
          <MenuItem
            label="Refresh"
            icon="rotate-cw"
            description="Re-read status and ahead/behind"
            disabled={busy()}
            testID="git-sync-refresh"
            onSelect={() => {
              bumpGitRevision();
              status.refetch();
            }}
          />
        </Menu>
      </View>
      <If when={!online()}>
        <UiText size="sm" color="foreground-muted" class={statusTextClass()} testID="git-sync-offline">
          {"Host is not connected"}
        </UiText>
      </If>
      <If when={loaded() && operation() && !error() && !readError()}>
        <UiText size="sm" color="destructive-text" numberOfLines={2} class={statusTextClass()} testID="git-sync-operation">
          {`${operationLabel()} in progress. Finish it before you push or pull.`}
        </UiText>
      </If>
      <If when={loaded() && (detached() || !branch()) && !error() && !readError()}>
        <UiText size="sm" color="foreground-muted" numberOfLines={2} class={statusTextClass()} testID="git-sync-detached">
          {"Detached HEAD. Switch to a branch to push or pull."}
        </UiText>
      </If>
      <If when={error() || readError()}>
        <UiText size="sm" color="destructive-text" role="alert" numberOfLines={3} class={statusTextClass()} testID="git-sync-error">
          {error() ?? readError() ?? ""}
        </UiText>
      </If>
      <If when={!error() && !readError() && success()}>
        <UiText size="sm" color="status-success" numberOfLines={2} class={statusTextClass()} testID="git-sync-success">
          {success() ?? ""}
        </UiText>
      </If>
    </View>
  );
}
