// A commit's full diff: the files of one commit, opened from the Commits section. Header: a Back
// control (44 pt touch, 28 pt pointer) to the working changes, the commit's short SHA and file
// count. Every file's bounded patch is flattened into one flat row array rendered by NSH's
// virtualized List (plain array, stable keys, viewport="parent" inside one Scroll) so a 4000-line
// commit mounts only the visible rows. Uses the contract's CommitDiffProps: the read comes from
// `repoRoot()` and `sha()`, never the session folder.

import { List, Scroll, computed, resource, View } from "nsh";
import { Button, IconButton, Spinner, UiText, type ColorToken } from "../../ui";
import type { GitFileChangeKind, GitFileDiff } from "@hoorse/protocol/git";
import type { CommitDiffProps } from "./contracts";
import { errorMessage, folderName } from "../../core";
import { fileChangeLabel, fileChangeLetter, gitSource, hostOnline, useGitEvents } from "./shared";

/** One flat row of the commit viewer: every field is present so a recycled List cell reads it directly. */
export interface CommitDiffRow {
  key: string;
  kind: "file" | "line" | "binary" | "tooLarge";
  /** File rows: the path; line rows leave it empty. */
  path: string;
  /** File rows: what the row reads, `old → new` for a rename. */
  title: string;
  statusLabel: string;
  statusLetter: string;
  additions: number;
  deletions: number;
  line: string;
  rowClass: string;
  textColor: ColorToken;
}

const MAX_PATCH_LINES = 4000;

export interface PatchLineStyle {
  rowClass: string;
  textColor: ColorToken;
}

/**
 * The ink for one patch line: add/remove fills, hunk header on surface2, file headers muted. `+++` and `---` name the
 * file only before its first hunk; in one they are a changed line that starts with `++` or `--`.
 */
export function patchLineStyle(line: string, inHunk: boolean): PatchLineStyle {
  if (line.startsWith("@@")) return { rowClass: "bg-surface2", textColor: "foreground-secondary" };
  if (!inHunk && (line.startsWith("+++") || line.startsWith("---"))) return { rowClass: "", textColor: "foreground-muted" };
  if (line.startsWith("+")) return { rowClass: "bg-diff-add-line", textColor: "diff-addition" };
  if (line.startsWith("-")) return { rowClass: "bg-diff-remove-line", textColor: "diff-deletion" };
  if (line.startsWith("\\")) return { rowClass: "", textColor: "foreground-muted" };
  return { rowClass: "", textColor: "foreground" };
}

function fileRow(file: GitFileDiff, kind: CommitDiffRow["kind"]): CommitDiffRow {
  return {
    key: `${kind}:${file.path}`,
    kind,
    path: file.path,
    title: file.originalPath ? `${file.originalPath} → ${file.path}` : file.path,
    statusLabel: fileChangeLabel(file.status as GitFileChangeKind),
    statusLetter: fileChangeLetter(file.status as GitFileChangeKind),
    additions: file.additions,
    deletions: file.deletions,
    line: "",
    rowClass: "",
    textColor: "foreground",
  };
}

/** Splits bounded patches into display rows, keeping every patch under the daemon's own 4000-line cap. */
export function commitDiffRows(files: readonly GitFileDiff[]): CommitDiffRow[] {
  const rows: CommitDiffRow[] = [];
  files.forEach((file, fileIndex) => {
    rows.push(fileRow(file, "file"));
    if (file.binary) {
      rows.push(fileRow(file, "binary"));
      return;
    }
    if (file.tooLarge) {
      rows.push(fileRow(file, "tooLarge"));
      return;
    }
    if (!file.patch) return;
    const lines = file.patch.split("\n");
    const bounded = lines.length > MAX_PATCH_LINES ? lines.slice(0, MAX_PATCH_LINES) : lines;
    const last = bounded.length - 1;
    let inHunk = false;
    for (let index = 0; index < bounded.length; index++) {
      const line = bounded[index]!;
      if (index === last && line === "") continue;
      inHunk ||= line.startsWith("@@");
      const style = patchLineStyle(line, inHunk);
      rows.push({
        key: `line:${fileIndex}:${index}`,
        kind: "line",
        path: "",
        title: "",
        statusLabel: "",
        statusLetter: "",
        additions: 0,
        deletions: 0,
        line: line || " ",
        rowClass: style.rowClass,
        textColor: style.textColor,
      });
    }
  });
  return rows;
}

export function CommitDiff(props: CommitDiffProps) {
  const readCtx = { host: props.host, selectedRepoRoot: props.repoRoot, active: props.active };
  const tick = useGitEvents(readCtx);
  const source = computed(() => {
    const src = gitSource(readCtx, tick);
    const sha = props.sha();
    if (!src || !sha) return null;
    return { ...src, sha };
  });
  const read = resource(source, async (src) => ({
    source: src,
    answer: await src.host.git.commitDiff(src.root, src.sha),
  }));
  const current = computed(() => {
    const answer = read();
    if (!answer) return null;
    const host = props.host();
    const src = source();
    if (!src || !host) return null;
    return answer.source.host === src.host && answer.source.root === src.root && answer.source.sha === src.sha
      ? answer.answer
      : null;
  });
  const files = computed<GitFileDiff[]>(() => current()?.files ?? []);
  const rows = computed<CommitDiffRow[]>(() => commitDiffRows(files()));
  const repo = () => folderName(props.repoRoot());
  const online = () => hostOnline(props.host());
  const loading = computed(() => online() && read.loading() && files().length === 0);
  const failed = computed(
    () => online() && !loading() && files().length === 0 && (read.error() !== undefined || Boolean(current()?.error)),
  );
  const failure = computed(() => (read.error() !== undefined ? errorMessage(read.error()) : (current()?.error ?? "")));
  const empty = computed(() => online() && !loading() && !failed() && current() !== null && files().length === 0);

  return (
    <View class="min-h-0 flex-1 bg-surface0" testID="git-commit-diff">
      <View
        class="flex-row items-center gap-2 border-b border-border bg-surface0 px-2 py-1.5 md:px-3"
        testID="git-commit-diff-header"
      >
        <IconButton
          icon="arrow-left"
          size="large"
          accessibilityLabel="Back to changes"
          tooltip="Back to changes"
          testID="git-commit-diff-back"
          onPress={props.onBack}
        />
        <View class="min-w-0 flex-1 gap-0.5">
          <UiText size="base" weight="medium" numberOfLines={1} testID="git-commit-diff-title">
            {`Commit ${props.sha().slice(0, 7)} · ${repo()}`}
          </UiText>
          <If when={files().length > 0}>
            <UiText
              size="sm"
              color="foreground-muted"
              numberOfLines={1}
              testID="git-commit-diff-summary"
            >
              {`${files().length} ${files().length === 1 ? "file" : "files"} changed`}
            </UiText>
          </If>
        </View>
      </View>
      <If when={current()?.truncated}>
        <UiText size="sm" color="foreground-muted" class="px-3 py-2 md:px-4" testID="git-commit-diff-truncated">
          {"The diff was truncated: some files are not shown."}
        </UiText>
      </If>
      <If when={!online()}>
        <UiText size="sm" color="foreground-muted" class="p-4" testID="git-commit-diff-offline">
          {"Host is not connected"}
        </UiText>
      </If>
      <If when={loading()}>
        <View class="flex-row items-center gap-2 p-4" testID="git-commit-diff-loading">
          <Spinner size={16} color="foreground-muted" />
          <UiText size="sm" color="foreground-muted">{"Loading commit..."}</UiText>
        </View>
      </If>
      <If when={failed()}>
        <View class="gap-2 p-4">
          <UiText size="sm" color="destructive-text" role="alert" testID="git-commit-diff-error">
            {failure()}
          </UiText>
          <Button variant="outline" size="sm" testID="git-commit-diff-retry" onPress={() => read.refetch()}>
            {"Retry"}
          </Button>
        </View>
      </If>
      <If when={empty()}>
        <UiText size="sm" color="foreground-muted" class="p-4" testID="git-commit-diff-empty">
          {"This commit changed no files."}
        </UiText>
      </If>
      <If when={rows().length > 0}>
        <Scroll class="min-h-0 flex-1" testID="git-commit-diff-scroll">
          <List
            viewport="parent"
            each={rows()}
            keyExtractor={(row) => row.key}
            estimatedItemSize={24}
            testID="git-commit-diff-list"
          >
            {(row) => <CommitDiffLine row={row()} />}
          </List>
        </Scroll>
      </If>
    </View>
  );
}

function CommitDiffLine(props: { row: CommitDiffRow }) {
  const row = () => props.row;
  return (
    <If
      when={row().kind === "line"}
      else={
        <If
          when={row().kind === "file"}
          else={
            <View
              class="bg-surface-well px-3 py-2 md:px-4"
              testID={row().kind === "binary" ? `git-commit-binary-${row().path}` : `git-commit-toolarge-${row().path}`}
            >
              <UiText
                size="sm"
                color="foreground-muted"
                testID={row().kind === "binary" ? "git-commit-binary-text" : "git-commit-toolarge-text"}
              >
                {row().kind === "binary" ? "Binary file" : "Diff too large to show here. It was not loaded."}
              </UiText>
            </View>
          }
        >
          <View
            class="flex-row items-center gap-2 border-t border-b border-border bg-surface1 px-3 py-2 md:px-4"
            testID={`git-commit-file-${row().path}`}
          >
            <View class="w-4 items-center justify-center rounded-(--radius-legacy-2) bg-surface3">
              <UiText size="xs" weight="medium" color="foreground-secondary">
                {row().statusLetter}
              </UiText>
            </View>
            <UiText
              mono
              size="sm"
              numberOfLines={1}
              ellipsizeMode="head"
              class="min-w-0 flex-1"
              accessibilityLabel={`${row().statusLabel} ${row().title}`}
            >
              {row().title}
            </UiText>
            <UiText mono size="sm" color="diff-addition">{`+${row().additions}`}</UiText>
            <UiText mono size="sm" color="diff-deletion">{`-${row().deletions}`}</UiText>
          </View>
        </If>
      }
    >
      <View class={row().rowClass} testID="git-commit-patch-line-row">
        <UiText mono size="code" color={row().textColor} numberOfLines={0} selectable testID="git-commit-patch-line">
          {row().line}
        </UiText>
      </View>
    </If>
  );
}
