// The per-file diff body: parses one bounded patch (`host.git.fileDiff`) into a virtualized
// NSH List of rows (a hunk header, then its lines: unified on the phone/compact layout, split side
// by side on wide columns) with wrap, hide-whitespace and collapse controls, plus the states the
// daemon and the host can answer with: loading, error + retry, binary, tooLarge and the empty diff.
import { computed, effect, List, resource, signal, untracked, View } from "nsh";
import type { GitFileDiff } from "@hoorse/protocol/git";
import { hostReadState, type HostStore } from "../../core";
import {
  Button,
  controlSizing,
  cx,
  IconButton,
  SegmentedControl,
  Spinner,
  TOOLTIP_DELAY,
  UiText,
  type ColorToken,
} from "../../ui";
import { parsePatch, splitDisplayRows, unifiedDisplayRows, type DiffDisplayRow, type DiffRow } from "./logic/diff";
import { hideWhitespace } from "./logic/whitespace";

/** The diff toolbar's icon button (44 pt touch, 28 pt pointer, like the Files toolbar). */
function DiffIconButton(props: { label: string; icon: "list-tree" | "eye-off" | "chevron-down" | "chevron-up" | "rotate-cw"; active?: boolean; disabled?: boolean; testID?: string; onPress: () => void }) {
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

const CENTER = "flex-1 items-center justify-center gap-2 p-4";
const DIFF_ROW_KEY = (row: DiffDisplayRow) => row.key;

/** One side of a split row: its line number and text (a missing side is a blank cell). */
function SplitCell(props: { row: DiffRow | null; side: "old" | "new"; wrap: boolean }) {
  const bg = () => {
    const current = props.row;
    if (!current) return "";
    if (current.kind === "add") return "bg-diff-add-line";
    if (current.kind === "del") return "bg-diff-remove-line";
    return "";
  };
  const fg = (): ColorToken => {
    const current = props.row;
    if (!current || current.kind === "note") return "foreground-muted";
    if (current.kind === "add") return "diff-addition";
    if (current.kind === "del") return "diff-deletion";
    return "foreground";
  };
  return (
    <View class={cx("min-w-0 flex-1 flex-row", bg())}>
      <View class="w-10 shrink-0 items-end pr-2">
        <UiText mono size="code" color="foreground-muted" testID={props.side === "old" ? "diff-old-line" : "diff-new-line"}>
          {props.row?.kind === "note" ? "" : String((props.side === "old" ? props.row?.oldLine : props.row?.newLine) ?? "")}
        </UiText>
      </View>
      <View class="min-w-0 flex-1 pr-2">
        <UiText mono size="code" color={fg()} numberOfLines={props.wrap ? undefined : 1} ellipsizeMode="clip" selectable>
          {props.row?.text ?? ""}
        </UiText>
      </View>
    </View>
  );
}

/** A unified diff line: line numbers, marker and text. Compact widths have one number column
 * (the new side's number; the old side's for a deletion) so the code keeps the width. */
function UnifiedRow(props: { row: DiffRow; wrap: boolean; compact: boolean }) {
  const marker = () => (props.row.kind === "add" ? "+" : props.row.kind === "del" ? "−" : props.row.kind === "context" ? " " : "");
  const fg = (): ColorToken => {
    if (props.row.kind === "add") return "diff-addition";
    if (props.row.kind === "del") return "diff-deletion";
    if (props.row.kind === "note") return "foreground-muted";
    return "foreground";
  };
  const bg = () => (props.row.kind === "add" ? "bg-diff-add-line" : props.row.kind === "del" ? "bg-diff-remove-line" : "");
  const single = () => (props.row.kind === "note" ? "" : String((props.row.kind === "del" ? props.row.oldLine : props.row.newLine) ?? ""));
  return (
    <View class={cx("flex-row", bg())} testID="git-diff-line">
      <If when={props.compact}>
        <View class="w-9 shrink-0 items-end pr-1.5">
          <UiText mono size="code" color="foreground-muted" testID="diff-line-number">{single()}</UiText>
        </View>
      </If>
      <If when={!props.compact}>
        <View class="w-10 shrink-0 items-end pr-2">
          <UiText mono size="code" color="foreground-muted" testID="diff-old-line">
            {props.row.kind === "note" ? "" : String(props.row.oldLine ?? "")}
          </UiText>
        </View>
        <View class="w-10 shrink-0 items-end pr-2">
          <UiText mono size="code" color="foreground-muted" testID="diff-new-line">
            {props.row.kind === "note" ? "" : String(props.row.newLine ?? "")}
          </UiText>
        </View>
      </If>
      <View class={props.compact ? "w-4 shrink-0 items-center" : "w-6 shrink-0 items-center"}>
        <UiText mono size="code" color={fg()}>{marker()}</UiText>
      </View>
      <View class="min-w-0 flex-1 pr-2">
        <UiText
          mono
          size="code"
          color={fg()}
          selectable
          numberOfLines={props.wrap ? undefined : 1}
          ellipsizeMode="clip"
        >
          {props.row.text}
        </UiText>
      </View>
    </View>
  );
}

/** One flattened diff row: hunk header (full width), a unified line, or a split pair. The three
 * variants are separate flat `<If>`s over one computed kind: a nested chain of <If>s kept stale
 * branches on screen when the row kind changed while a cell was recycled. */
function DiffRowView(props: { row: DiffDisplayRow; wrap: boolean; wide: boolean }) {
  const kind = () => props.row.kind;
  const line = (): DiffRow | null => {
    const current = props.row;
    return current.kind === "line" ? current.row : null;
  };
  const splitOld = (): DiffRow | null => {
    const current = props.row;
    return current.kind === "split" ? current.old : null;
  };
  const splitNew = (): DiffRow | null => {
    const current = props.row;
    return current.kind === "split" ? current.new : null;
  };
  const header = () => {
    const current = props.row;
    return current.kind === "hunk" ? current.hunk.header : "";
  };
  return (
    <View testID="git-diff-row">
      <If when={kind() === "hunk"}>
        <View class="flex-row items-center bg-surface2 px-2 py-0.5">
          <UiText mono size="code" color="foreground-muted" testID="git-diff-hunk">
            {header()}
          </UiText>
        </View>
      </If>
      <If when={kind() === "split"}>
        <View class="flex-row" testID="git-diff-split-row">
          <View class="min-w-0 flex-1 flex-row">
            <SplitCell row={splitOld()} side="old" wrap={props.wrap} />
          </View>
          <View class="w-px bg-border" />
          <View class="min-w-0 flex-1 flex-row">
            <SplitCell row={splitNew()} side="new" wrap={props.wrap} />
          </View>
        </View>
      </If>
      <If when={line()}>{(row) => <UnifiedRow row={row()} wrap={props.wrap} compact={!props.wide} />}</If>
    </View>
  );
}

function DiffState(props: { title: string; detail?: string; testID?: string; onRetry?: () => void; retrying?: boolean }) {
  return (
    <View class={CENTER} testID={props.testID}>
      <UiText size="sm" color="foreground-muted" class="text-center">{props.title}</UiText>
      <If when={props.detail}>
        <UiText size="xs" color="foreground-muted" class="text-center">{props.detail ?? ""}</UiText>
      </If>
      <If when={props.onRetry}>
        <Button size="sm" variant="outline" onPress={() => props.onRetry?.()} disabled={props.retrying} testID={props.testID ? props.testID + "-retry" : undefined}>
          {props.retrying ? "Retrying…" : "Retry"}
        </Button>
      </If>
    </View>
  );
}

export function DiffView(props: DiffViewProps) {
  const wrap = signal(true);
  const hideWs = signal(false);
  const split = signal(false);
  const collapsed = signal(false);
  const revision = signal(0);
  const showPath = () => props.showPath?.() ?? true;
  const root = () => props.repoRoot();
  const filePath = () => props.path();
  const online = computed(() => hostReadState(props.host()) === "online");
  const source = computed(() => {
    const host = props.host();
    const repo = root();
    const p = filePath();
    if (!host || !repo || !p) return null;
    return { host, repo, p, staged: props.staged, rev: props.revision() + revision() };
  });
  const load = resource(source, async (target) => {
    const reply = await target.host.git.fileDiff(target.repo, target.p, { staged: target.staged, ignoreWhitespace: hideWs() });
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
  // choice to that layout's default).
  let lastWide: boolean | undefined;
  effect(() => {
    const value = props.wide();
    if (value === lastWide) return;
    lastWide = value;
    split.set(value);
  });

  const file = (): GitFileDiff | null => load()?.reply.file ?? null;
  const loadError = () => {
    const error = load.error();
    if (error) return error instanceof Error ? error.message : String(error);
    return load()?.reply.error ?? null;
  };
  const parsed = computed(() => {
    const current = file();
    if (!current?.patch) return null;
    const raw = parsePatch(current.patch);
    return hideWs() ? hideWhitespace(raw) : raw;
  });
  const rows = computed<DiffDisplayRow[]>(() => {
    const p = parsed();
    if (!p) return [];
    return split() && props.wide() ? splitDisplayRows(p) : unifiedDisplayRows(p);
  });
  type DiffViewState = "collapsed" | "offline" | "loading" | "error" | "empty" | "binary" | "tooLarge" | "noLines" | "diff";
  const view = computed<DiffViewState>(() => {
    if (collapsed()) return "collapsed";
    if (!online()) return "offline";
    if (load.loading() && !load()) return "loading";
    if (loadError()) return "error";
    if (!load()) return "loading";
    const current = file();
    if (!current) return "empty";
    if (current.binary === true) return "binary";
    if (current.tooLarge) return "tooLarge";
    if (rows().length === 0) return "noLines";
    return "diff";
  });

  return (
    <View class="min-h-0 flex-1 bg-surface-well" testID={props.testID ?? "git-diff"}>
      <View class="shrink-0 flex-row items-center gap-1 border-b border-border px-2 py-1">
        <View class="min-w-0 flex-1">
          <If when={showPath()}>
            <UiText size="sm" color="foreground" numberOfLines={1} testID="git-diff-path">{filePath()}</UiText>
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
        <DiffIconButton label="Refresh diff" icon="rotate-cw" testID="git-diff-refresh" onPress={() => revision.set(untracked(revision) + 1)} />
      </View>
      <If when={view() === "diff"}>
        <List
          each={rows()}
          keyExtractor={DIFF_ROW_KEY}
          estimatedItemSize={20}
          class="min-h-0 flex-1"
          contentStyle={{ paddingBottom: 16 }}
          testID="git-diff-list"
        >
          {(row) => <DiffRowView row={row()} wrap={wrap()} wide={props.wide()} />}
        </List>
      </If>
      <If when={view() === "collapsed"}>
        <View class={CENTER} testID="git-diff-collapsed">
          <UiText size="sm" color="foreground-muted">{"Diff collapsed · tap the chevron to expand"}</UiText>
        </View>
      </If>
      <If when={view() === "offline"}>
        <DiffState title="Host is not connected" detail="The diff loads again when the host is back." testID="git-diff-offline" />
      </If>
      <If when={view() === "loading"}>
        <View class={CENTER} testID="git-diff-loading"><Spinner size={20} color="foreground-muted" /></View>
      </If>
      <If when={view() === "error"}>
        <DiffState
          title="Could not load the diff"
          detail={loadError() ?? ""}
          testID="git-diff-error"
          onRetry={() => load.refetch()}
          retrying={load.loading()}
        />
      </If>
      <If when={view() === "empty"}>
        <DiffState title="Select a changed file" detail="Pick a file on the left to see its diff." testID="git-diff-empty" />
      </If>
      <If when={view() === "binary"}>
        <DiffState title="Binary file" detail="Binary files have no text diff." testID="git-diff-binary" />
      </If>
      <If when={view() === "tooLarge"}>
        <DiffState title="Diff too large" detail="This file's changes are over the size limit (512 KiB or 4000 lines)." testID="git-diff-too-large" />
      </If>
      <If when={view() === "noLines"}>
        <DiffState title="No text changes" detail="This file has no diff lines in this view." testID="git-diff-no-lines" />
      </If>
    </View>
  );
}
