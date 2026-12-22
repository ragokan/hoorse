// Commits: the changes panel's history section — the commits ahead of the base ref for the
// selected repository. Tapping a commit calls `onOpenCommit(sha)` so the tab shows its diff.
// The rows are an NSH List over a plain array with the commit SHA as key (virtualized, rendering
// only the rows near the viewport). Every host.git.* call takes `selectedRepoRoot()` as its
// directory, never the session folder, and the heading names the repository.

import { List, Scroll, computed, resource, signal, View } from "nsh";
import { Collapsible } from "nsh/base";
import { Button, Icon, Pressable, Spinner, UiText } from "../../ui";
import { describeCompactTimeAgo } from "../../core/time";
import type { GitCommit } from "@hoorse/protocol/git";
import type { HistorySectionProps } from "./contracts";
import { errorMessage, folderName } from "../../core";
import {
  gitSource,
  HISTORY_REFRESH,
  inSheet,
  hostOnline,
  matchesSource,
  noteHistoryAnswer,
  ROW_MIN_HEIGHT_CLASS,
  useGitEvents,
} from "./shared";

function commitTime(date: string): string {
  const parsed = Date.parse(date);
  if (!Number.isFinite(parsed)) return date;
  return describeCompactTimeAgo(parsed).label;
}

export function HistorySection(props: HistorySectionProps) {
  const tick = useGitEvents(props, { writes: HISTORY_REFRESH, history: true });
  const source = computed(() => gitSource(props, tick));
  const commits = resource(source, async (src) => {
    const answer = await src.host.git.commits(src.root, { limit: 100 });
    noteHistoryAnswer(src.host, answer);
    return { source: src, answer };
  });
  const read = computed(() => matchesSource(commits(), props)?.answer ?? null);
  /** A refusal comes back in the payload's `error` (resolved, not thrown); a transport failure in `commits.error()`. */
  const readError = () => (commits.error() !== undefined ? errorMessage(commits.error()) : (read()?.error ?? null));
  const list = computed<GitCommit[]>(() => (read()?.commits ?? []) as GitCommit[]);
  const repo = () => folderName(props.selectedRepoRoot());
  const expanded = signal(true);
  const online = () => hostOnline(props.host());
  const loading = computed(() => online() && readError() === null && commits.loading() && list().length === 0 && read() === null);
  const failed = computed(() => online() && readError() !== null && list().length === 0);
  const empty = computed(() => online() && readError() === null && read() !== null && !commits.loading() && list().length === 0);

  return (
    <View class="bg-surface0" testID="git-history-section">
      <Collapsible
        open={expanded()}
        content={
          <>
            <If when={!online()}>
              <UiText size="sm" color="foreground-muted" class="px-3 pb-2 md:px-4" testID="git-history-offline">
                {"Host is not connected"}
              </UiText>
            </If>
            <If when={failed()}>
              <View class="flex-row items-center gap-2 px-3 pb-2 md:px-4">
                <UiText size="sm" color="destructive-text" numberOfLines={2} class="min-w-0 flex-1" role="alert" testID="git-history-error">
                  {readError() ?? ""}
                </UiText>
                <Button variant="outline" size="sm" testID="git-history-retry" onPress={() => commits.refetch()}>
                  {"Retry"}
                </Button>
              </View>
            </If>
            {/* The heading's "0 ahead of main" says it already; the sheet keeps the room for the files above. */}
            <If when={empty() && !inSheet()}>
              <UiText size="sm" color="foreground-muted" class="px-3 pb-3 md:px-4" testID="git-history-empty">
                {`No commits ahead of ${read()?.baseRef ?? "the base branch"} in ${repo()}.`}
              </UiText>
            </If>
            <If when={list().length > 0}>
              <Scroll class={inSheet() ? "max-h-[176px]" : "max-h-[360px]"} testID="git-history-scroll">
                <List
                  viewport="parent"
                  each={list()}
                  keyExtractor={(commit) => commit.sha}
                  estimatedItemSize={56}
                  testID="git-history-list"
                >
                  {(commit) => <CommitRow commit={commit()} onPress={() => props.onOpenCommit(commit().sha)} />}
                </List>
              </Scroll>
            </If>
          </>
        }
      >
        <Pressable
          role="button"
          highlight="interaction"
          class={`flex-row items-center gap-2 px-3 py-2 md:px-4 ${ROW_MIN_HEIGHT_CLASS}`}
          accessibilityLabel={`Commits in ${repo()}, ${list().length} ahead of ${read()?.baseRef ?? "base"}`}
          accessibilityHint={expanded() ? "Collapse commits" : "Expand commits"}
          testID="git-history-toggle"
          onPress={() => expanded.update((value) => !value)}
        >
          <Icon name={expanded() ? "chevron-down" : "chevron-right"} size="sm" color="foreground-muted" />
          <UiText
            size="sm"
            weight="medium"
            color="foreground-secondary"
            numberOfLines={1}
            class="shrink-0"
            testID="git-history-heading"
          >
            {`Commits in ${repo()}`}
          </UiText>
          <If when={read()}>
            <UiText size="sm" color="foreground-muted" numberOfLines={1} class="min-w-0 shrink" testID="git-history-count">
              {`${list().length} ahead of ${read()?.baseRef ?? "base"}`}
            </UiText>
          </If>
          <View class="min-w-0 flex-1" />
          <If when={loading()}>
            <Spinner size={14} color="foreground-muted" />
          </If>
        </Pressable>
      </Collapsible>
    </View>
  );
}

function CommitRow(props: { commit: GitCommit; onPress: () => void }) {
  const fileCount = () => props.commit.files?.length ?? 0;
  const hasMeta = () => fileCount() > 0 || !props.commit.isOnRemote;
  return (
    <Pressable
      role="button"
      highlight="interaction"
      class={`flex-row items-start gap-2.5 px-3 py-2 md:px-4 ${ROW_MIN_HEIGHT_CLASS}`}
      accessibilityLabel={`Commit ${props.commit.shortSha}: ${props.commit.subject || "No message"} by ${props.commit.authorName}`}
      accessibilityHint="Opens the commit diff"
      testID={`git-commit-row-${props.commit.sha}`}
      onPress={props.onPress}
    >
      <View class="w-[10px] items-center pt-1.5">
        <View class="h-[10px] w-[10px] rounded-(--radius-round) border-2 border-accent bg-surface0" />
      </View>
      <View class="min-w-0 flex-1 gap-0.5">
        <UiText size="base" numberOfLines={1} testID={`git-commit-subject-${props.commit.sha}`}>
          {props.commit.subject || "No message"}
        </UiText>
        <UiText size="sm" color="foreground-muted" numberOfLines={1}>
          {`${props.commit.authorName} · ${commitTime(props.commit.authorDate)} · ${props.commit.shortSha}`}
        </UiText>
        <If when={hasMeta()}>
          <View class="flex-row items-center gap-2">
            <If when={fileCount() > 0}>
              <UiText size="xs" color="foreground-muted" testID={`git-commit-files-${props.commit.sha}`}>
                {`${fileCount()} ${fileCount() === 1 ? "file" : "files"}`}
              </UiText>
            </If>
            <If when={!props.commit.isOnRemote}>
              <UiText size="xs" color="foreground-muted" testID={`git-commit-local-${props.commit.sha}`}>
                {"Local"}
              </UiText>
            </If>
          </View>
        </If>
      </View>
      <View class="pt-1">
        <Icon name="chevron-right" size="sm" color="foreground-muted" />
      </View>
    </Pressable>
  );
}
