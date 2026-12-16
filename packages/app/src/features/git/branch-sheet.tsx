// Branch button and branch sheet: the toolbar trigger (branch glyph and current branch name, a
// 28 pt pointer / 44 pt touch control) and the sheet it opens (a bottom sheet on phones, a card on
// wide windows). The sheet lists the selected repository's local branches in NSH's virtualized
// List with a search field, the current branch first and checked, and a Create branch flow with
// validation. Picking another branch switches to it; a dirty-tree refusal asks Commit & switch /
// Stash & switch / Cancel through Track C's dirty-branch dialog and carries out the answer.
// Every host.git.* call passes `props.selectedRepoRoot()` as its directory, never the session
// folder, and the sheet's title names the repository.

import { List, computed, effect, resource, signal, untracked, View } from "nsh";
import {
  Alert,
  Button,
  Dialog,
  Icon,
  Pressable,
  SearchInput,
  Spinner,
  TextField,
  toast,
  UiText,
} from "../../ui";
import type { BranchButtonProps } from "./contracts";
import {
  branchNameProblem,
  enterCreateMode,
  exitCreateMode,
  filterBranches,
  initialBranchSheetState,
  isDirtyRefusal,
  suggestedBranchName,
  type BranchRow,
  type BranchSheetState,
} from "./branch-logic";
import { askDirtySwitch, cancelDirtySwitch } from "./dialogs";
import {
  bumpGitRevision,
  buttonSize,
  errorText,
  gitSource,
  hostOnline,
  matchesSource,
  repoName,
  ROW_MIN_HEIGHT_CLASS,
  inSheet,
  SHEET_ROW_SLOP,
  toolbarRowMinHeight,
  useGitEvents,
} from "./shared";

/** The branch trigger: a quiet toolbar control showing the branch glyph and the current branch name. */
export function BranchButton(props: BranchButtonProps) {
  const tick = useGitEvents(props);
  const source = computed(() => gitSource(props, tick));
  const branches = resource(source, async (src) => ({
    source: src,
    answer: await src.host.git.branches(src.root, { limit: 500 }),
  }));
  const read = computed(() => matchesSource(branches(), props)?.answer ?? null);
  const open = signal(false);
  const current = () => read()?.current ?? null;
  const repo = () => repoName(props.selectedRepoRoot());
  // Only a successful read with no current branch means a detached HEAD; a failed or pending read
  // keeps the neutral "Branch" label instead of claiming a state we do not know.
  const label = () => {
    const branch = current();
    if (branch) return branch;
    const answer = read();
    return answer !== null && !answer.error ? "Detached" : "Branch";
  };
  const close = () => {
    cancelDirtySwitch();
    open.set(false);
  };
  return (
    <>
      <Pressable
        role="button"
        highlight="interaction"
        class={`${toolbarRowMinHeight()} min-w-0 max-w-[200px] shrink flex-row items-center gap-1.5 rounded-(--radius-small) px-2`}
        hitSlop={inSheet() ? SHEET_ROW_SLOP : undefined}
        accessibilityLabel={`Branch ${label()} in ${repo()}`}
        accessibilityHint="Opens the branch list to switch or create a branch"
        testID="git-branch-button"
        onPress={() => open.set(true)}
      >
        <Icon name="git-branch" size="sm" color="foreground-muted" />
        <UiText
          size="sm"
          weight="medium"
          color="foreground-secondary"
          numberOfLines={1}
          class="min-w-0 shrink"
          testID="git-branch-button-label"
        >
          {label()}
        </UiText>
        <Icon name="chevron-down" size="xs" color="foreground-muted" />
      </Pressable>
      <If when={open()}>
        <BranchSheet
          scope={props.scope}
          host={props.host}
          selectedRepoRoot={props.selectedRepoRoot}
          active={props.active}
          onRepoChanged={props.onRepoChanged}
          tick={tick}
          onClose={close}
        />
      </If>
    </>
  );
}

export interface BranchSheetProps {
  scope: BranchButtonProps["scope"];
  host: BranchButtonProps["host"];
  selectedRepoRoot: () => string;
  active: () => boolean;
  onRepoChanged: () => void;
  tick: () => number;
  onClose: () => void;
}

/** The branch picker: search, switch, and the create form. */
export function BranchSheet(props: BranchSheetProps) {
  const ctx = { host: props.host, selectedRepoRoot: props.selectedRepoRoot, active: props.active };
  const source = computed(() => gitSource(ctx, props.tick));
  const branches = resource(source, async (src) => ({
    source: src,
    answer: await src.host.git.branches(src.root, { limit: 500 }),
  }));
  const read = computed(() => matchesSource(branches(), ctx)?.answer ?? null);
  /** A refusal comes back in the payload's `error` (resolved, not thrown); a transport failure in `branches.error()`. */
  const readError = () => (branches.error() !== undefined ? errorText(branches.error()) : (read()?.error ?? null));
  const rows = computed<BranchRow[]>(() => (read()?.branches ?? []) as BranchRow[]);
  const repo = () => repoName(props.selectedRepoRoot());
  const online = () => hostOnline(props.host());
  const state = signal<BranchSheetState>(initialBranchSheetState(null));
  const switching = signal<string | null>(null);
  // Seed the draft once the repository's answer arrives, and start fresh whenever the selected
  // repository changes (a new draft for the new repository, no stale error from the old one).
  let seededRoot: string | null = null;
  let seeded = false;
  effect(() => {
    const root = props.selectedRepoRoot();
    if (root !== seededRoot) {
      seededRoot = root;
      seeded = false;
    }
    if (seeded) return;
    const answer = read();
    if (answer === null) return;
    seeded = true;
    untracked(() => {
      state.set(initialBranchSheetState(answer.current ?? null));
      switching.set(null);
    });
  });
  const visible = computed<BranchRow[]>(() => filterBranches(rows(), state().query));
  const creating = () => state().mode === "create";
  const nameProblem = () => (creating() ? branchNameProblem(state().createName) : null);
  const canCreate = () => creating() && nameProblem() === null && !state().pending && online();
  const loaded = () => read() !== null && readError() === null;
  const failed = computed(() => online() && readError() !== null && rows().length === 0);
  const loading = computed(() => online() && !loaded() && readError() === null);
  // No branches at all, or only the pinned current branch matches the search (the current branch
  // always stays visible so the user can see where they are).
  const empty = computed(() => online() && loaded() && rows().length === 0);
  const noMatches = computed(
    () => online() && loaded() && rows().some((row) => !row.current) && !visible().some((row) => !row.current),
  );

  const setError = (text: string | null) => state.update((s) => ({ ...s, error: text, pending: false }));

  const finish = (text: string) => {
    props.onRepoChanged();
    bumpGitRevision();
    toast.show(text, { variant: "success", testID: "git-branch-toast" });
    props.onClose();
  };

  /** One checkout attempt: done, dirty (switch refused for uncommitted changes), or a plain refusal. */
  const attemptCheckout = async (host: NonNullable<ReturnType<BranchButtonProps["host"]>>, root: string, branch: string, create: boolean) => {
    const answer = await host.git.checkoutBranch(root, create ? { branch, create: true } : { branch });
    if (!answer.error) return { done: true as const, branch: answer.branch ?? branch };
    if (!create && isDirtyRefusal(answer.reason)) return { dirty: true as const, reason: answer.error };
    return { done: false as const, error: answer.error };
  };

  const runSwitch = async (
    host: NonNullable<ReturnType<BranchButtonProps["host"]>>,
    root: string,
    branch: string,
    create: boolean,
  ) => {
    const first = await attemptCheckout(host, root, branch, create);
    if (first.done) {
      finish(`Switched to ${first.branch}`);
      return;
    }
    if (!first.dirty) {
      setError(first.error);
      return;
    }
    // Dirty tree: Ask Commit & switch / Stash & switch / Cancel, then carry out the answer.
    const answer = await askDirtySwitch({
      scope: props.scope,
      repoRoot: root,
      branch,
      reason: first.reason,
    });
    if (answer.choice === "cancel") {
      setError(null);
      return;
    }
    let via: string;
    if (answer.choice === "commit") {
      const staged = await host.git.stage(root, { all: true });
      if (staged.error) {
        setError(staged.error);
        return;
      }
      const committed = await host.git.commit(root, { message: answer.message });
      if (committed.error) {
        setError(committed.error);
        return;
      }
      via = "Committed and switched to";
    } else {
      const stashed = await host.git.stash(root, { action: "push", message: `hoorse: switch to ${branch}` });
      if (stashed.error) {
        setError(stashed.error);
        return;
      }
      via = "Stashed changes and switched to";
    }
    // The repository changed: refresh every Track C read before the retry so the branch list and
    // status are current even if the retry refuses.
    bumpGitRevision();
    props.onRepoChanged();
    const switched = await attemptCheckout(host, root, branch, false);
    if (switched.done) {
      finish(`${via} ${switched.branch}`);
      return;
    }
    setError(("error" in switched ? switched.error : null) ?? ("dirty" in switched ? switched.reason : null) ?? "Could not switch branch.");
  };

  /** Switch to `branch`; a dirty refusal opens the dirty-branch dialog and acts on the answer. */
  const switchTo = async (branch: string, create = false) => {
    const host = props.host();
    const root = props.selectedRepoRoot();
    if (!host || !root || state().pending || switching()) return;
    state.update((s) => ({ ...s, error: null, pending: true }));
    switching.set(branch);
    try {
      await runSwitch(host, root, branch, create);
    } catch (err) {
      setError(errorText(err));
    } finally {
      switching.set(null);
      state.update((s) => ({ ...s, pending: false }));
    }
  };

  const createBranch = async () => {
    const name = state().createName.trim();
    const problem = branchNameProblem(name);
    if (problem) return setError(problem);
    if (rows().some((row) => row.name === name)) return setError(`Branch ${name} already exists.`);
    await switchTo(name, true);
  };

  const close = () => {
    if (state().pending || switching()) return;
    props.onClose();
  };

  return (
    <Dialog
      open
      onClose={close}
      title={`Branches in ${repo()}`}
      subtitle={read()?.current ? `Current: ${read()!.current}` : "Choose a branch to switch or create one"}
      maxWidth={520}
      height={560}
      scroll={false}
      flush
      dismissible={!state().pending}
      testID="git-branch-sheet"
      search={
        <If when={!creating()}>
          <SearchInput
            variant="sheet"
            value={state().query}
            onChange={(event) => state.update((s) => ({ ...s, query: event.value, error: null }))}
            placeholder="Search branches"
            accessibilityLabel="Search branches"
            testID="git-branch-search"
            autoFocus={false}
            onEscape={close}
          />
        </If>
      }
      footer={
        <View class="flex-row items-center gap-2">
          <If
            when={!creating()}
            else={
              <>
                <Button
                  variant="default"
                  size={buttonSize()}
                  class="grow"
                  loading={state().pending}
                  disabled={!canCreate()}
                  testID="git-branch-create-submit"
                  onPress={() => void createBranch()}
                >
                  {"Create & switch"}
                </Button>
                <Button
                  variant="secondary"
                  size={buttonSize()}
                  disabled={state().pending}
                  testID="git-branch-create-cancel"
                  onPress={() => state.update((s) => ({ ...exitCreateMode(s), createName: suggestedBranchName(read()?.current ?? null) }))}
                >
                  {"Cancel"}
                </Button>
              </>
            }
          >
            <Button
              variant="outline"
              size={buttonSize()}
              leftIcon="plus"
              class="grow"
              disabled={!online() || state().pending}
              testID="git-branch-create"
              onPress={() => state.update((s) => enterCreateMode(s, read()?.current ?? null))}
            >
              {"Create new branch"}
            </Button>
            <Button variant="secondary" size={buttonSize()} disabled={state().pending} testID="git-branch-close" onPress={close}>
              {"Done"}
            </Button>
          </If>
        </View>
      }
    >
      <If when={!online()}>
        <View class="px-6 pt-4">
          <Alert variant="default" size="sm" description="Host is not connected" testID="git-branch-offline" />
        </View>
      </If>
      <If when={state().error}>
        <View class="px-6 pt-4">
          <UiText size="sm" color="destructive-text" role="alert" testID="git-branch-error">
            {state().error ?? ""}
          </UiText>
        </View>
      </If>
      <If
        when={creating()}
        else={
          <View class="min-h-0 flex-1">
            <If when={loading()}>
              <View class="flex-row items-center gap-2 px-6 py-4" testID="git-branch-loading">
                <Spinner size={16} color="foreground-muted" />
                <UiText size="sm" color="foreground-muted">{"Loading branches..."}</UiText>
              </View>
            </If>
            <If when={failed()}>
              <View class="gap-2 px-6 py-4">
                <UiText size="sm" color="destructive-text" role="alert" testID="git-branch-error-state">
                  {readError() ?? ""}
                </UiText>
                <Button variant="outline" size="sm" testID="git-branch-retry" onPress={() => branches.refetch()}>
                  {"Retry"}
                </Button>
              </View>
            </If>
            <If when={visible().length > 0}>
              <List
                each={visible()}
                keyExtractor={(branch) => branch.name}
                estimatedItemSize={56}
                class="min-h-0 flex-1"
                testID="git-branch-list"
                contentStyle={{ paddingBottom: 8 }}
              >
                {(branch) => (
                  <BranchRowView
                    name={branch().name}
                    current={branch().current}
                    subject={branch().subject}
                    switching={switching}
                    pending={state().pending}
                    online={online()}
                    onPress={() => void switchTo(branch().name)}
                  />
                )}
              </List>
            </If>
            <If when={empty()}>
              <View class="px-6 py-6">
                <UiText size="sm" color="foreground-muted" testID="git-branch-empty">
                  {"No branches in this repository yet."}
                </UiText>
              </View>
            </If>
            <If when={noMatches()}>
              <View class="px-6 py-4">
                <UiText size="sm" color="foreground-muted" testID="git-branch-empty">
                  {"No other branches match your search."}
                </UiText>
              </View>
            </If>
          </View>
        }
      >
        <View class="gap-3 px-6 py-4">
          <UiText size="sm" color="foreground-muted">
            {`The new branch starts from ${read()?.current ?? "the current HEAD"} and switches to it.`}
          </UiText>
          <TextField
            value={state().createName}
            onChange={(value) => state.update((s) => ({ ...s, createName: value, error: null }))}
            placeholder="Branch name"
            accessibilityLabel="New branch name"
            autoFocus
            disabled={state().pending}
            testID="git-branch-create-input"
            onSubmit={() => void createBranch()}
          />
          <If when={state().createName.trim().length > 0 && nameProblem()}>
            <UiText size="sm" color="destructive-text" testID="git-branch-create-problem">
              {nameProblem() ?? ""}
            </UiText>
          </If>
          <If when={state().pending}>
            <View class="flex-row items-center gap-2" testID="git-branch-create-pending">
              <Spinner size={14} color="foreground-muted" />
              <UiText size="sm" color="foreground-muted">{"Switching..."}</UiText>
            </View>
          </If>
        </View>
      </If>
    </Dialog>
  );
}

function BranchRowView(props: {
  name: string;
  current: boolean;
  subject?: string;
  switching: () => string | null;
  pending: boolean;
  online: boolean;
  onPress: () => void;
}) {
  const isSwitching = () => props.switching() === props.name;
  return (
    <Pressable
      role="button"
      highlight="interaction"
      class={`flex-row items-center gap-3 px-6 py-3 ${ROW_MIN_HEIGHT_CLASS}`}
      disabled={props.current || props.pending || !props.online}
      accessibilityLabel={`${props.name}${props.current ? ", current branch" : ""}`}
      accessibilityHint={props.current ? "Current branch" : `Switch to ${props.name}`}
      testID={`git-branch-row-${props.name}`}
      onPress={() => {
        if (props.current) return;
        props.onPress();
      }}
    >
      <View class="w-4 items-center justify-center">
        <If when={isSwitching()}>
          <Spinner size={14} color="foreground-muted" />
        </If>
        <If when={!isSwitching() && props.current}>
          <Icon name="check" size="sm" color="foreground" />
        </If>
      </View>
      <View class="min-w-0 flex-1 gap-0.5">
        <UiText size="base" weight={props.current ? "medium" : "normal"} numberOfLines={1} testID={`git-branch-name-${props.name}`}>
          {props.name}
        </UiText>
        <If when={props.subject}>
          <UiText size="sm" color="foreground-muted" numberOfLines={1}>
            {props.subject ?? ""}
          </UiText>
        </If>
      </View>
      <If when={props.current}>
        <UiText size="xs" color="foreground-muted">{"Current"}</UiText>
      </If>
      <If when={isSwitching()}>
        <UiText size="xs" color="foreground-muted" testID={`git-branch-switching-${props.name}`}>
          {"Switching..."}
        </UiText>
      </If>
    </Pressable>
  );
}
