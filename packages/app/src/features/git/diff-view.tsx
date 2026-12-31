// The per-file diff body: one bounded patch (`host.git.fileDiff`) on NSH's native DiffView (split side by side on wide
// columns, unified on the phone/compact layout) with wrap, hide-whitespace and collapse controls, plus the states the
// daemon and the host can answer with: loading, error + retry, binary, tooLarge and the empty diff.
import { computed, effect, linkedSignal, resource, signal, untracked, View, type JSX } from "nsh";
import { DiffView as NativeDiffView } from "nsh/base";
import type { GitFileDiff } from "@hoorse/protocol/git";
import { hostReadState, type HostStore } from "../../core";
import {
  appearanceSettings,
  Button,
  codeFontStyle,
  controlSizing,
  cx,
  diffViewClasses,
  IconButton,
  lineHeightOf,
  SegmentedControl,
  Spinner,
  TOOLTIP_DELAY,
  UiText,
} from "../../ui";
import { inSheet } from "./shared";

/** The diff toolbar's icon button (44 pt touch, 28 pt pointer, like the Files toolbar). */
function DiffIconButton(props: { label: string; icon: "list-tree" | "eye-off" | "chevron-down" | "chevron-up"; active?: boolean; testID?: string; onPress: () => void }) {
  return (
    <IconButton
      size="small"
      compact={controlSizing() === "touch"}
      icon={props.icon}
      accessibilityLabel={props.label}
      tooltip={props.label}
      tooltipDelay={TOOLTIP_DELAY.toolbar}
      active={props.active}
      testID={props.testID}
      onPress={props.onPress}
    />
  );
}

export interface DiffViewProps {
  host: () => HostStore | undefined;
  /** Repository root (selected repo). */
  repoRoot: () => string;
  /** Repository-relative path. */
  path: () => string;
  /** A renamed file's earlier path: git reads the change from the two together. */
  originalPath?: () => string | undefined;
  /** The file's staged (index) diff or its worktree diff. */
  staged: boolean;
  /** Reactive behavior flag: refetch and relayout when it changes. */
  revision: () => number;
  /** Wide layout: split view available. Compact: unified only, wrapped, one line-number column. */
  wide: () => boolean;
  /** Show the file path in the toolbar (off where a back row already names it). */
  showPath?: () => boolean;
  testID?: string;
}

export const CENTER = "flex-1 items-center justify-center gap-2 p-4";
const SHEET_EMPTY = "shrink-0 items-center justify-center gap-2 px-4 py-3";
/** One stable object: a fresh inset per render would rebuild the view's parts. */
const CONTENT_INSET = { bottom: 16 };

/**
 * A state's message. `oneLine` (the clean tree) is one line in the phone sheet, not a centred block that fills the
 * rest of the tab: "No uncommitted changes" and nothing else. Other states keep their reason.
 */
export function EmptyState(props: { title: string; detail?: string; testID?: string; action?: JSX.Element; oneLine?: boolean }) {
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

export function DiffView(props: DiffViewProps) {
  const wrap = signal(true);
  const hideWs = signal(false);
  const collapsed = signal(false);
  const showPath = () => props.showPath?.() ?? true;
  // Each memoized: a status reply that leaves them alone does not read the diff a second time.
  const root = computed(() => props.repoRoot());
  const filePath = computed(() => props.path());
  const originalPath = computed(() => props.originalPath?.());
  const staged = computed(() => props.staged);
  const revision = computed(() => props.revision());
  const online = computed(() => hostReadState(props.host()) === "online");
  const source = computed(() => {
    const host = props.host();
    const repo = root();
    const p = filePath();
    if (!host || !repo || !p) return null;
    return { host, repo, p, from: originalPath(), staged: staged(), rev: revision() };
  });
  const load = resource(source, async (target) => {
    const reply = await target.host.git.fileDiff(target.repo, target.p, {
      staged: target.staged,
      ...(target.from ? { originalPath: target.from } : {}),
      ignoreWhitespace: hideWs(),
    });
    return { reply, target };
  });
  // Re-read when hide-whitespace changes (the server re-runs git with --ignore-all-space); the
  // first read is the resource's own, so only a later change refetches.
  let lastHideWs = hideWs();
  effect(() => {
    const next = hideWs();
    if (next === lastHideWs) return;
    lastHideWs = next;
    if (!untracked(load.loading)) untracked(() => load.refetch());
  });
  // Wide layouts start split; compact stays unified. Lines wrap in both: a clipped line cannot be
  // scrolled sideways, so wrapping is the default and the toggle turns it off. The choices are the
  // user's from then on (a mode change — a column widening past 720 or narrowing — resets the split
  // choice to that layout's default). `props.wide` follows the column's width, so only a change of its answer counts.
  const wide = computed(() => props.wide());
  const split = linkedSignal(() => wide());

  // The resource keeps its last answer while it reads: another file's is not shown (its scroll goes with it), and the
  // same file's stays through a refresh.
  const answer = computed(() => {
    const last = load();
    const now = source();
    return last && now && last.target.host === now.host && last.target.repo === now.repo && last.target.p === now.p ? last.reply : null;
  });
  const file = (): GitFileDiff | null => answer()?.file ?? null;
  const loadError = () => {
    const error = load.error();
    if (error) return error instanceof Error ? error.message : String(error);
    return answer()?.error ?? null;
  };
  // The server reads the patch (`--ignore-all-space` while whitespace is hidden), so a patch without a hunk has no lines to show.
  const hasHunks = computed(() => /^@@ /m.test(file()?.patch ?? ""));
  const showSplit = computed(() => split() && props.wide());
  const classes = computed(diffViewClasses);
  type DiffViewState = "collapsed" | "offline" | "loading" | "error" | "empty" | "binary" | "tooLarge" | "noLines" | "diff";
  const view = computed<DiffViewState>(() => {
    if (collapsed()) return "collapsed";
    if (!online()) return "offline";
    if (load.loading() && !answer()) return "loading";
    if (loadError()) return "error";
    if (!answer()) return "loading";
    const current = file();
    if (!current) return "empty";
    if (current.binary === true) return "binary";
    if (current.tooLarge) return "tooLarge";
    if (!hasHunks()) return "noLines";
    return "diff";
  });

  return (
    <View class="min-h-0 flex-1 bg-surface-well" testID={props.testID ?? "git-diff"}>
      <View class="shrink-0 flex-row items-center gap-1 border-b border-border px-2 py-1">
        <View class="min-w-0 flex-1">
          <If when={showPath()}>
            <UiText size="sm" color="foreground" numberOfLines={1} ellipsizeMode={originalPath() ? "head" : "tail"} testID="git-diff-path">
              {originalPath() ? `${originalPath()} → ${filePath()}` : filePath()}
            </UiText>
          </If>
        </View>
        <If when={props.wide()}>
        <SegmentedControl
          size={controlSizing() === "touch" ? "md" : "xs"}
          options={[
            { value: "unified", label: "Unified", testID: "git-diff-unified" },
            { value: "split", label: "Split", disabled: !props.wide(), testID: "git-diff-split" },
          ]}
          value={split() && props.wide() ? "split" : "unified"}
          onChange={(value) => split.set(value === "split")}
          testID="git-diff-mode"
        />
        </If>
        <DiffIconButton label={wrap() ? "Unwrap lines" : "Wrap lines"} icon="list-tree" active={wrap()} testID="git-diff-wrap" onPress={() => wrap.set(!wrap())} />
        <DiffIconButton label={hideWs() ? "Show whitespace" : "Hide whitespace"} icon="eye-off" active={hideWs()} testID="git-diff-hide-whitespace" onPress={() => hideWs.set(!hideWs())} />
        <DiffIconButton label={collapsed() ? "Expand diff" : "Collapse diff"} icon={collapsed() ? "chevron-down" : "chevron-up"} testID="git-diff-collapse" onPress={() => collapsed.set(!collapsed())} />
      </View>
      <If when={view() === "diff"}>
        <View class="min-h-0 flex-1" testID="git-diff-list">
          <NativeDiffView
            class="flex-1"
            patch={file()?.patch ?? ""}
            language={filePath()}
            layout={showSplit() ? "split" : "unified"}
            indicators="classic"
            expandAll
            softWrap={wrap()}
            fontFamily={codeFontStyle().fontFamily}
            fontSize={appearanceSettings().codeFontSize}
            lineHeight={lineHeightOf(appearanceSettings().codeFontSize, "code")}
            contentInset={CONTENT_INSET}
            classes={classes()}
            styles={{ content: { fontWeight: codeFontStyle().fontWeight } }}
            testID={showSplit() ? "git-diff-split-view" : "git-diff-unified-view"}
          />
        </View>
      </If>
      <If when={view() === "collapsed"}>
        <View class={CENTER} testID="git-diff-collapsed">
          <UiText size="sm" color="foreground-muted">{"Diff collapsed · tap the chevron to expand"}</UiText>
        </View>
      </If>
      <If when={view() === "offline"}>
        <EmptyState title="Host is not connected" detail="The diff loads again when the host is back." testID="git-diff-offline" />
      </If>
      <If when={view() === "loading"}>
        <View class={CENTER} testID="git-diff-loading"><Spinner size={20} color="foreground-muted" /></View>
      </If>
      <If when={view() === "error"}>
        <EmptyState
          title="Could not load the diff"
          detail={loadError() ?? ""}
          testID="git-diff-error"
          action={
            <Button size="sm" variant="outline" onPress={() => load.refetch()} disabled={load.loading()} testID="git-diff-error-retry">
              {load.loading() ? "Retrying…" : "Retry"}
            </Button>
          }
        />
      </If>
      <If when={view() === "empty"}>
        <EmptyState title="Select a changed file" detail="Pick a file on the left to see its diff." testID="git-diff-empty" />
      </If>
      <If when={view() === "binary"}>
        <EmptyState title="Binary file" detail="Binary files have no text diff." testID="git-diff-binary" />
      </If>
      <If when={view() === "tooLarge"}>
        <EmptyState title="Diff too large" detail="This file's changes are over the size limit (512 KiB or 4000 lines)." testID="git-diff-too-large" />
      </If>
      <If when={view() === "noLines"}>
        <EmptyState title="No text changes" detail="This file has no diff lines in this view." testID="git-diff-no-lines" />
      </If>
    </View>
  );
}
