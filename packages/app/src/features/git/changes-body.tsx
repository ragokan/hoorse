// The Changes tab's visible body: the toolbar (repository switcher when several repos, BranchButton
// and SyncActions from Track C's slots), the branch-mode summary (uncommitted changes and commits
// ahead, each labelled), the file list rail and the diff pane (two panes on wide columns; a
// drill-in on compact sheets), the file actions (stage / unstage / discard with confirmation / open
// file), then the CommitBox and History slots from Track C. The file list and the diff lines are
// virtualized NSH Lists; the repo switcher is the UI Select; the history section comes from Track C.
import { computed, List, signal, View, type JSX } from "nsh";
import type { GitCommit, GitRepo } from "@hoorse/protocol/git";
import type { SidePanelScope } from "../../app";
import type { HostStore } from "../../core";
import {
  Button,
  controlSizing,
  cx,
  IconButton,
  Spinner,
  TOOLTIP_DELAY,
  UiText,
  type IconName,
} from "../../ui";
import {
  BranchButtonSlot,
  CommitBoxSlot,
  HistorySectionSlot,
  SyncActionsSlot,
  type GitChangesContext,
} from "./contracts";
import { DiffView } from "./diff-view";
import { FileList } from "./file-list";
import { RepoSwitcher } from "./repo-switcher";
import { GitToolbarWidth, inSheet, sheetToolProps } from "./shared";
import { filePaths, fileTitle, renamedFrom, type FileGroup, type GitListFile } from "./logic/files";
import type { RepoBranchTotals } from "./logic/repos";
import type { GitFileSection } from "./state";

export interface ChangesBodyProps {
  scope: SidePanelScope;
  host: () => HostStore | undefined;
  online: () => boolean;
  repos: () => GitRepo[];
  repoError: () => string | null;
  notRepo: () => boolean;
  reposLoading: () => boolean;
  truncated: () => boolean;
  /** The number of changed files listed when the status has more; 0 when the list is whole. */
  listedOnly: () => number;
  selectedRoot: () => string | null;
  currentRepo: () => GitRepo | null;
  onSelectRepo: (root: string) => void;
  onRefreshRepos: () => void;
  groups: () => FileGroup[];
  statusLoading: () => boolean;
  statusError: () => string | null;
  onRetryStatus: () => void;
  totals: () => { additions: number; deletions: number; count: number };
  selectedFileKey: () => string | null;
  selectedFile: () => GitListFile | null;
  selectedSection: () => GitFileSection;
  onSelectFile: (section: GitFileSection, file: GitListFile) => void;
  onBack: () => void;
  tree: () => boolean;
  onToggleTree: () => void;
  wide: () => boolean;
  busy: () => boolean;
  stage: (input: { paths?: string[]; all?: boolean }) => Promise<void>;
  unstage: (input: { paths?: string[]; all?: boolean }) => Promise<void>;
  discard: (file: GitListFile) => Promise<void>;
  actionError: () => string | null;
  openFile: () => void;
  root: () => string;
  revision: () => number;
  branchButton: () => unknown;
  syncActions: () => unknown;
  commitBox: () => unknown;
  historySection: () => unknown;
  onOpenCommit: (sha: string) => void;
  ctx: () => GitChangesContext;
  /** The pill's two labelled parts for the selected repository. */
  branchTotals: () => RepoBranchTotals;
  /** The commits ahead (read here too, for the fallback when Track C's history is not registered). */
  commits: () => { baseRef: string | null; commits: readonly GitCommit[]; error: string | null } | null;
}

const TOP_BAR = "shrink-0 flex-row items-center gap-1 border-b border-border bg-surface0 px-2 py-1";
const CENTER = "flex-1 items-center justify-center gap-2 p-4";
const SHEET_EMPTY = "shrink-0 items-center justify-center gap-2 px-4 py-3";

function ToolButton(props: { label: string; icon: IconName; disabled?: boolean; active?: boolean; testID?: string; onPress: () => void }) {
  return (
    <IconButton
      size="small"
      compact={controlSizing() === "touch"}
      icon={props.icon}
      accessibilityLabel={props.label}
      tooltip={props.label}
      tooltipDelay={TOOLTIP_DELAY.toolbar}
      active={props.active}
      disabled={props.disabled}
      {...sheetToolProps()}
      testID={props.testID}
      onPress={props.onPress}
    />
  );
}

/** The pill's numbers explained: uncommitted changes and commits ahead of the base, each labelled
 * with its own files / commits and line counts (the two parts the composer pill adds up). */
function SummaryLine(props: { totals: () => RepoBranchTotals }) {
  // Hidden when there are no commits ahead: a zero row says nothing, and the pill still equals the
  // sum of the parts shown. A computed boolean, not a numeric `<If when>`.
  const hasAhead = computed(() => props.totals().ahead.commits > 0);
  return (
    <View class={cx("shrink-0 gap-0.5 border-b border-border bg-surface0 px-2", inSheet() ? "py-1.5" : "py-2")} testID="git-summary">
      <View class="flex-row items-center gap-2">
        <UiText size="xs" color="foreground-muted" numberOfLines={1} class="shrink">Uncommitted changes</UiText>
        <UiText mono size="xs" color="diff-addition" testID="git-summary-uncommitted-additions">{`+${props.totals().uncommitted.additions}`}</UiText>
        <UiText mono size="xs" color="diff-deletion" testID="git-summary-uncommitted-deletions">{`−${props.totals().uncommitted.deletions}`}</UiText>
        <UiText size="xs" color="foreground-muted" class="ml-auto shrink-0" testID="git-summary-uncommitted">
          {`${props.totals().uncommitted.files} ${props.totals().uncommitted.files === 1 ? "file" : "files"}`}
        </UiText>
      </View>
      <If when={hasAhead()}>
      <View class="flex-row items-center gap-2" testID="git-summary-ahead-row">
        <UiText size="xs" color="foreground-muted" numberOfLines={1} class="shrink">
          {props.totals().ahead.baseRef ? `Commits ahead of ${props.totals().ahead.baseRef}` : "Commits ahead"}
        </UiText>
        <UiText mono size="xs" color="diff-addition">{`+${props.totals().ahead.additions}`}</UiText>
        <UiText mono size="xs" color="diff-deletion">{`−${props.totals().ahead.deletions}`}</UiText>
        <UiText size="xs" color="foreground-secondary" class="ml-auto shrink-0" testID="git-summary-ahead">
          {`${props.totals().ahead.commits} ${props.totals().ahead.commits === 1 ? "commit" : "commits"}`}
        </UiText>
      </View>
      </If>
    </View>
  );
}

/** The compact reading of the commits ahead when Track C's history section is not registered. */
function CommitsFallback(props: { commits: () => { baseRef: string | null; commits: readonly GitCommit[]; error: string | null } | null }) {
  const list = () => props.commits()?.commits ?? [];
  return (
    <View class="h-40 shrink-0 border-t border-border bg-surface0" testID="git-commits-fallback">
      <View class="shrink-0 flex-row items-center gap-2 px-3 py-1.5">
        <UiText size="xs" weight="semibold" color="foreground-muted" tracking="wide">
          {"COMMITS AHEAD"}
        </UiText>
        <UiText size="xs" color="foreground-muted" testID="git-commits-fallback-count">{String(list().length)}</UiText>
        <If when={props.commits()?.baseRef}>
          <UiText size="xs" color="foreground-muted" numberOfLines={1}>
            {`of ${props.commits()?.baseRef}`}
          </UiText>
        </If>
      </View>
      <If when={list().length > 0} else={<UiText size="xs" color="foreground-muted" class="px-3 pb-2">No commits ahead of the base branch.</UiText>}>
        <List
          each={list() as GitCommit[]}
          keyExtractor={(commit) => commit.sha}
          estimatedItemSize={32}
          class="min-h-0 flex-1"
          contentStyle={{ paddingBottom: 8 }}
          testID="git-commits-fallback-list"
        >
          {(commit) => (
            <View class="flex-row items-center gap-2 px-3 py-1" testID={`git-commit-row-${commit().sha}`}>
              <UiText mono size="xs" color="foreground-muted">{commit().shortSha}</UiText>
              <UiText size="sm" color="foreground-secondary" numberOfLines={1} class="min-w-0 flex-1">{commit().subject || "No message"}</UiText>
            </View>
          )}
        </List>
      </If>
    </View>
  );
}

/**
 * A state's message. `oneLine` (the clean tree) is one line in the phone sheet, not a centred block that fills the
 * rest of the tab: "No uncommitted changes" and nothing else. Other states keep their reason.
 */
function EmptyState(props: { title: string; detail?: string; testID?: string; action?: JSX.Element; oneLine?: boolean }) {
  const compact = () => props.oneLine === true && inSheet();
  return (
    <View class={compact() ? SHEET_EMPTY : CENTER} testID={props.testID}>
      <UiText size="sm" color="foreground-muted" class="text-center">{props.title}</UiText>
      <If when={props.detail && !compact()}>
        <UiText size="xs" color="foreground-muted" class="text-center">{props.detail ?? ""}</UiText>
      </If>
      {props.action}
    </View>
  );
}

function RepoStateMessage(props: { online: () => boolean; reposLoading: () => boolean; repoError: () => string | null; notRepo: () => boolean; onRetry: () => void }) {
  type RepoState = "offline" | "loading" | "error" | "notRepo" | "ready";
  const state = computed<RepoState>(() => {
    if (!props.online()) return "offline";
    if (props.reposLoading()) return "loading";
    if (props.repoError()) return "error";
    if (props.notRepo()) return "notRepo";
    return "ready";
  });
  return (
    <>
      <If when={state() === "offline"}>
        <EmptyState title="Host is not connected" detail="Repositories load again when the host is back." testID="git-changes-offline" />
      </If>
      <If when={state() === "loading"}>
        <View class={CENTER} testID="git-repos-loading"><Spinner size={20} color="foreground-muted" /></View>
      </If>
      <If when={state() === "error"}>
        <EmptyState
          title="Could not read repositories"
          detail={props.repoError() ?? ""}
          testID="git-repos-error"
          action={<Button size="sm" variant="outline" onPress={props.onRetry} testID="git-repos-retry">Retry</Button>}
        />
      </If>
      <If when={state() === "notRepo"}>
        <EmptyState title="Not a Git repository" detail="This folder and the folders inside it have no Git repository." testID="git-not-repo" />
      </If>
    </>
  );
}

/** The selected file's Stage / Unstage, Discard and Open file, from the body's own props. */
function FileActions(props: { body: ChangesBodyProps }) {
  const body = props.body;
  const file = () => body.selectedFile();
  const canStage = () => !!file() && body.selectedSection() !== "staged";
  const canUnstage = () => body.selectedSection() === "staged";
  const buttonSize = (): "md" | "sm" => (controlSizing() === "touch" ? "md" : "sm");
  /** Runs `act` on the selected file, if there is one. */
  const onFile = (act: (current: GitListFile) => Promise<void>) => () => {
    const current = file();
    if (current) void act(current);
  };
  return (
    <View class="shrink-0 flex-row flex-wrap items-center gap-1.5 border-t border-border bg-surface0 px-3 py-2" testID="git-file-actions">
      <If when={canStage()}>
        <Button
          size={buttonSize()}
          variant="secondary"
          disabled={body.busy()}
          onPress={onFile((current) => body.stage({ paths: filePaths(current) }))}
          testID="git-stage-file"
        >
          {"Stage"}
        </Button>
      </If>
      <If when={canUnstage()}>
        <Button
          size={buttonSize()}
          variant="secondary"
          disabled={body.busy()}
          onPress={onFile((current) => body.unstage({ paths: filePaths(current) }))}
          testID="git-unstage-file"
        >
          {"Unstage"}
        </Button>
      </If>
      <Button
        size={buttonSize()}
        variant="outline"
        disabled={body.busy()}
        onPress={onFile((current) => body.discard(current))}
        testID="git-discard-file"
      >
        {() => (body.selectedSection() === "untracked" ? "Delete file" : "Discard changes")}
      </Button>
      <Button size={buttonSize()} variant="ghost" onPress={() => body.openFile()} testID="git-open-file">
        {"Open file"}
      </Button>
      <If when={body.busy()}>
        <Spinner size={14} color="foreground-muted" />
      </If>
    </View>
  );
}

export function ChangesBody(props: ChangesBodyProps) {
  const toolbarWidth = signal(9999);
  const hasRepos = () => props.repos().length > 0;
  const showSwitcher = () => props.repos().length > 1;
  const wide = () => props.wide();
  const showDiffOnly = () => !wide() && !!props.selectedFile();
  const statusState = computed<"error" | "loading" | "clean" | "files">(() => {
    if (props.statusError()) return "error";
    if (props.statusLoading()) return "loading";
    return props.groups().length > 0 ? "files" : "clean";
  });

  const listPane = () => (
    <View class={cx("min-h-0", wide() ? "w-[260px] shrink-0 border-r border-border" : "flex-1")} testID="git-list-pane">
      {/* A clean tree in the sheet is one line: the commit box follows it directly. */}
      <View class={statusState() === "clean" && inSheet() ? "shrink-0" : "min-h-0 flex-1"}>
        <If when={statusState() === "error"}>
          <EmptyState
            title="Could not read this repository"
            detail={props.statusError() ?? ""}
            testID="git-status-error"
            action={<Button size="sm" variant="outline" onPress={props.onRetryStatus} testID="git-status-retry">Retry</Button>}
          />
        </If>
        <If when={statusState() === "loading"}>
          <View class={CENTER} testID="git-status-loading"><Spinner size={20} color="foreground-muted" /></View>
        </If>
        <If when={statusState() === "clean"}>
          <EmptyState
            title="No uncommitted changes"
            detail="This repository's working tree is clean."
            testID="git-clean-tree"
            oneLine
          />
        </If>
        <If when={statusState() === "files"}>
          <FileList
            groups={props.groups()}
            selectedKey={props.selectedFileKey}
            tree={props.tree}
            onSelect={props.onSelectFile}
            onStageAll={(section) => {
              const group = props.groups().find((g) => g.section === section);
              // Staging marks a conflict resolved: that is one file at a time, from its own Stage button.
              const paths = group?.files.filter((file) => file.letter !== "U").flatMap(filePaths) ?? [];
              if (paths.length > 0) void props.stage({ paths });
            }}
            onUnstageAll={(section) => {
              const group = props.groups().find((g) => g.section === section);
              if (group && group.files.length > 0) void props.unstage({ paths: group.files.flatMap(filePaths) });
            }}
            busy={props.busy}
          />
        </If>
      </View>
      <If when={props.actionError()}>
        <View class="shrink-0 border-t border-border px-3 py-1.5" testID="git-action-error">
          <UiText size="xs" color="destructive-text">{props.actionError() ?? ""}</UiText>
        </View>
      </If>
      <If when={wide()}>
        <If when={props.selectedFile()}>
        <FileActions body={props} />
        </If>
      </If>
      <If when={props.commitBox()}>
        <View class="shrink-0 border-t border-border">
          <CommitBoxSlot.Outlet {...props.ctx()} />
        </View>
      </If>
      <If
        when={props.historySection()}
        else={<CommitsFallback commits={props.commits} />}
      >
        <View class="shrink-0 border-t border-border">
          <HistorySectionSlot.Outlet {...props.ctx()} onOpenCommit={props.onOpenCommit} />
        </View>
      </If>
    </View>
  );

  const title = () => {
    const current = props.selectedFile();
    return current ? fileTitle(current) : "";
  };

  const diffPane = () => (
    <View class="min-h-0 flex-1" testID="git-diff-pane">
      <If when={!wide()}>
        <View class="shrink-0 flex-row items-center gap-1 border-b border-border bg-surface0 px-1 py-1" testID="git-drill-header">
          <IconButton
            size="small"
            compact={controlSizing() === "touch"}
            icon="chevron-left"
            accessibilityLabel="Back to changed files"
            tooltip="Back to changed files"
            tooltipDelay={TOOLTIP_DELAY.toolbar}
            testID="git-drill-back"
            onPress={props.onBack}
          />
          <UiText size="sm" weight="medium" numberOfLines={1} ellipsizeMode={props.selectedFile()?.originalPath ? "head" : "tail"} class="min-w-0 flex-1" testID="git-drill-title">
            {title()}
          </UiText>
        </View>
      </If>
      <If when={props.selectedFile()}>
        <DiffView
          host={props.host}
          repoRoot={props.root}
          path={() => props.selectedFile()?.path ?? ""}
          originalPath={() => {
            const current = props.selectedFile();
            return current ? renamedFrom(current) : undefined;
          }}
          staged={props.selectedSection() === "staged"}
          revision={props.revision}
          wide={wide}
          showPath={wide}
        />
      </If>
      <If when={wide()}>
        <If when={!props.selectedFile()}>
          <EmptyState
            title="Select a changed file"
            detail="Pick a file on the left to see its diff."
            testID="git-diff-none"
          />
        </If>
      </If>
      <If when={!wide()}>
        <FileActions body={props} />
      </If>
    </View>
  );

  return (
    <View class="min-h-0 flex-1" testID="git-changes-body">
      <GitToolbarWidth.Provider value={toolbarWidth}>
      <View class={TOP_BAR} testID="git-toolbar" onLayout={(e) => toolbarWidth.set(e.bounds.size.width)}>
        <If when={showSwitcher()}>
          <RepoSwitcher
            repos={props.repos()}
            selectedRoot={props.selectedRoot}
            onSelect={props.onSelectRepo}
            onRefresh={props.onRefreshRepos}
          />
        </If>
        <If when={hasRepos()}>
          <If when={!showSwitcher()}>
            <UiText size="sm" weight="medium" numberOfLines={1} class="min-w-0 shrink" testID="git-repo-single">
              {props.currentRepo()?.name ?? ""}
            </UiText>
          </If>
        </If>
        <If when={hasRepos()}>
          <If when={wide()}>
            <ToolButton
              label={props.tree() ? "Show flat list" : "Show file tree"}
              icon="list-tree"
              active={props.tree()}
              testID="git-list-tree-toggle"
              onPress={props.onToggleTree}
            />
          </If>
          <ToolButton label="Refresh" icon="rotate-cw" testID="git-refresh" onPress={props.onRefreshRepos} />
          <View class="min-w-0 flex-1" />
          <If when={props.branchButton()}>
            <BranchButtonSlot.Outlet {...props.ctx()} />
          </If>
          <If when={props.syncActions()}>
            <SyncActionsSlot.Outlet {...props.ctx()} />
          </If>
        </If>
      </View>
      </GitToolbarWidth.Provider>
      <If
        when={hasRepos()}
        else={
          <RepoStateMessage
            online={props.online}
            reposLoading={props.reposLoading}
            repoError={props.repoError}
            notRepo={props.notRepo}
            onRetry={props.onRefreshRepos}
          />
        }
      >
        <If when={props.truncated()}>
          <View class="shrink-0 bg-surface1 px-2 py-1" testID="git-repos-truncated">
            <UiText size="xs" color="foreground-muted">Showing the first repositories found; this folder has more.</UiText>
          </View>
        </If>
        <If when={props.listedOnly() > 0}>
          <View class="shrink-0 bg-surface1 px-2 py-1" testID="git-files-truncated">
            <UiText size="xs" color="foreground-muted">{`Showing the first ${props.listedOnly().toLocaleString("en-US")} changed files; there are more.`}</UiText>
          </View>
        </If>
        <SummaryLine totals={props.branchTotals} />
        <If
          when={wide()}
          else={
            <If when={showDiffOnly()} else={listPane()}>
              {diffPane()}
            </If>
          }
        >
          <View class="min-h-0 flex-1 flex-row" testID="git-wide-layout">
            {listPane()}
            {diffPane()}
          </View>
        </If>
      </If>
    </View>
  );
}
