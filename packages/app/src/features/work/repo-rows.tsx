// The Repository / Repositories section rows: a folder of checkouts (shown checkouts, then the
// commit). The PR row and checkout rows open the repository's branch PR (openCheckout: the Git tab seam, else the PR URL).
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §9.4
import { signal, View, type JSX } from "nsh";
import { WORKTREE_COLLAPSED, worktreeMarks, worktreesLabel, type CheckoutState, type LinkedWorktree, type RepoState, type WorkStateResponse } from "@hoorse/protocol/work";
import { Icon, Pressable, UiText, cx } from "../../ui";
import { branchPrStatus, diffParts, middleTruncate, moreCheckoutsLabel, moreWorktreesLabel, trackingSuffix, uncommittedLabel } from "./format";
import { LinkRowStatusValue } from "./link-row";

const TABULAR = { fontVariant: ["tabular-nums" as const] };

function DiffCounts(props: { added: string; removed: string }): JSX.Element {
  return (
    <View class="shrink-0 flex-row items-center gap-[5px]">
      <UiText size="xs" color="status-pill-success" style={TABULAR}>
        {props.added}
      </UiText>
      <UiText size="xs" color="status-pill-danger" style={TABULAR}>
        {props.removed}
      </UiText>
    </View>
  );
}

/** One checkout (two lines): name, branch line (middle-truncated, with its ahead/behind suffix), change counts. */
function CheckoutRow(props: { checkout: CheckoutState; touch: boolean; onPress: () => void }): JSX.Element {
  const checkout = () => props.checkout;
  const touch = () => props.touch;
  const branchLine = () => `${checkout().branch ? middleTruncate(checkout().branch!, 15) : "detached HEAD"}${trackingSuffix(checkout().ahead, checkout().behind)}`;
  const counts = () => diffParts(checkout().files, checkout().added, checkout().removed);
  return (
    <Pressable
      class={cx("flex-row items-center gap-[8px] rounded-(--radius-legacy-7) px-[8px] hover:bg-interaction-highlight active:bg-interaction-highlight", touch() ? "min-h-[52px] py-[6px]" : "min-h-[40px] py-[4px]")}
      focusRing="inside"
      accessibilityLabel={checkout().name}
      testID={`work-checkout-${checkout().name}`}
      onPress={() => props.onPress()}
    >
      <View class="w-[14px] shrink-0 items-center justify-center">
        <Icon name="git-branch" size={14} color="foreground-muted" />
      </View>
      <View class="min-w-0 flex-1 flex-col">
        <UiText size={touch() ? "base" : "sm"} color="foreground-unselected" numberOfLines={1}>
          {checkout().name}
        </UiText>
        <UiText size="xs" color="foreground-muted" numberOfLines={1} testID={`work-checkout-branch-${checkout().name}`}>
          {branchLine()}
        </UiText>
        <If when={checkout().worktrees}>
          {(count) => (
            <UiText size="xs" color="foreground-muted" numberOfLines={1} testID={`work-checkout-worktrees-${checkout().name}`}>
              {worktreesLabel(count())}
            </UiText>
          )}
        </If>
      </View>
      <If when={counts()}>{(value) => <DiffCounts added={value().added} removed={value().removed} />}</If>
    </Pressable>
  );
}

/** One of a repository's other worktrees, indented under it: its folder name and what it has (files, ahead), and its branch when that is not the folder's name. */
function WorktreeRow(props: { worktree: LinkedWorktree; touch: boolean }): JSX.Element {
  const worktree = () => props.worktree;
  const marks = () => worktreeMarks(worktree());
  const branch = () => (worktree().branch === worktree().name ? null : (worktree().branch ? middleTruncate(worktree().branch!, 22) : "detached HEAD"));
  return (
    <View class={cx("flex-col justify-center pl-[30px] pr-[8px]", props.touch ? "min-h-[36px] py-[2px]" : "min-h-[24px]")} testID={`work-worktree-${worktree().name}`}>
      <View class="flex-row items-center gap-[8px]">
        <UiText size={props.touch ? "sm" : "xs"} color="foreground-unselected" numberOfLines={1} class="min-w-0 flex-1">
          {worktree().name}
        </UiText>
        <If when={marks()}>
          {(value) => (
            <UiText size="xs" color="foreground-muted" numberOfLines={1} class="shrink-0" style={TABULAR}>
              {value()}
            </UiText>
          )}
        </If>
      </View>
      <If when={branch()}>
        {(value) => (
          <UiText size="xs" color="foreground-muted" numberOfLines={1} testID={`work-worktree-branch-${worktree().name}`}>
            {value()}
          </UiText>
        )}
      </If>
    </View>
  );
}

/** A repository's worktrees: the first few, then a toggle ("N more worktrees") unfolding the listed rest. */
function WorktreeRows(props: { checkout: CheckoutState; touch: boolean; open: boolean; onToggle: () => void }): JSX.Element {
  const list = () => props.checkout.worktreeList ?? [];
  const total = () => props.checkout.worktrees ?? list().length;
  const folded = () => Math.max(0, total() - WORKTREE_COLLAPSED);
  const visible = () => (props.open ? list() : list().slice(0, WORKTREE_COLLAPSED));
  const unlisted = () => Math.max(0, total() - list().length);
  return (
    <View class="flex-col">
      <Each of={visible()} key={(worktree) => worktree.path}>
        {(worktree) => <WorktreeRow worktree={worktree()} touch={props.touch} />}
      </Each>
      <If when={folded() > 0 && list().length > WORKTREE_COLLAPSED}>
        <MoreRow label={moreWorktreesLabel(folded())} open={props.open} touch={props.touch} indent testID={`work-worktrees-more-${props.checkout.name}`} onPress={props.onToggle} />
      </If>
      <If when={props.open && unlisted() > 0}>
        <UiText size="xs" color="foreground-muted" numberOfLines={1} class="pl-[30px] pr-[8px]" testID={`work-worktrees-unlisted-${props.checkout.name}`}>
          {`+ ${unlisted()} not listed`}
        </UiText>
      </If>
    </View>
  );
}

/** One of the "N more checkouts": a one-line row with the name and its branch in muted text. */
function OtherCheckoutRow(props: { name: string; branch: string | null; worktrees?: number }): JSX.Element {
  return (
    <View class="min-h-[28px] flex-row items-center gap-[8px] rounded-(--radius-legacy-7) px-[8px]" testID={`work-checkout-other-${props.name}`}>
      <View class="w-[14px] shrink-0 items-center justify-center">
        <Icon name="git-branch" size={14} color="foreground-muted" />
      </View>
      <UiText size="sm" color="foreground-unselected" numberOfLines={1} class="min-w-0 flex-1">
        {props.name}
      </UiText>
      <UiText size="xs" color="foreground-muted" numberOfLines={1} class="shrink-0">
        {[props.branch, props.worktrees ? worktreesLabel(props.worktrees) : null].filter(Boolean).join(" · ")}
      </UiText>
    </View>
  );
}

/** A "N more …" toggle row with its chevron (more checkouts, more worktrees). */
function MoreRow(props: { label: string; open: boolean; touch: boolean; testID: string; indent?: boolean; onPress: () => void }): JSX.Element {
  return (
    <Pressable
      class={cx("flex-row items-center gap-[8px] rounded-(--radius-legacy-7) px-[8px] hover:bg-interaction-highlight active:bg-interaction-highlight", props.indent && "pl-[30px]", props.touch ? "min-h-[44px]" : "min-h-[28px]")}
      focusRing="inside"
      accessibilityLabel={props.label}
      testID={props.testID}
      onPress={() => props.onPress()}
    >
      <View class="w-[14px] shrink-0 items-center justify-center">
        <Icon name={props.open ? "chevron-down" : "chevron-right"} size={14} color="foreground-muted" />
      </View>
      <UiText size={props.touch ? "base" : "sm"} color="foreground-muted" numberOfLines={1} class="min-w-0 flex-1">
        {props.label}
      </UiText>
    </Pressable>
  );
}

function Glyph(props: { name: "git-branch" | "git-pull-request" | "git-commit-horizontal" | "diff" }): JSX.Element {
  return (
    <View class="w-[14px] shrink-0 items-center justify-center">
      <Icon name={props.name} size={14} color="foreground-muted" />
    </View>
  );
}

const ROW = "flex-row items-center gap-[8px] rounded-(--radius-legacy-7) px-[8px]";

/** The work tree's PR row: muted "No pull request yet", or "#681 title" with its checks status. */
function TreePrRow(props: { checkout: CheckoutState; state: WorkStateResponse | null; touch: boolean; onPress: () => void }): JSX.Element {
  const pr = () => props.checkout.pr ?? null;
  return (
    <Pressable
      class={cx(ROW, "hover:bg-interaction-highlight active:bg-interaction-highlight", props.touch ? "min-h-[44px]" : "min-h-[28px]")}
      focusRing="inside"
      accessibilityLabel={pr() ? `Pull request #${pr()!.number}` : "No pull request yet"}
      testID="work-tree-pr"
      onPress={() => props.onPress()}
    >
      <Glyph name="git-pull-request" />
      <If
        when={pr()}
        else={
          <UiText size={props.touch ? "base" : "sm"} color="foreground-muted" numberOfLines={1} class="min-w-0 flex-1">
            No pull request yet
          </UiText>
        }
      >
        {(value) => (
          <>
            <View class="min-w-0 flex-1 flex-row items-baseline gap-[6px]">
              <UiText size="sm" color="foreground-muted" style={TABULAR} numberOfLines={1}>
                {`#${value().number}`}
              </UiText>
              <UiText size="sm" color="foreground-unselected" numberOfLines={1} class="min-w-0 flex-1">
                {value().title ?? props.state?.links[value().ref]?.title ?? "Pull request"}
              </UiText>
            </View>
            <LinkRowStatusValue status={branchPrStatus(value(), props.state?.links[value().ref])} stale={props.state?.links[value().ref]?.stale === true} />
          </>
        )}
      </If>
    </Pressable>
  );
}

/** The work tree's four rows: branch, uncommitted changes, PR, last commit. */
export function TreeRows(props: { checkout: CheckoutState; state: WorkStateResponse | null; touch: boolean; onOpenPr: () => void }): JSX.Element {
  const checkout = () => props.checkout;
  const touch = () => props.touch;
  const counts = () => diffParts(checkout().files, checkout().added, checkout().removed);
  const last = () => checkout().last;
  const worktreesOpen = signal(false);
  const row = () => cx(ROW, touch() ? "min-h-[44px]" : "min-h-[28px]");
  return (
    <View class="flex-col">
      <View class={row()} testID="work-tree-branch">
        <Glyph name="git-branch" />
        <UiText size={touch() ? "base" : "sm"} color="foreground-unselected" mono numberOfLines={1} class="min-w-0 flex-1">
          {checkout().branch ?? "detached HEAD"}
        </UiText>
        <UiText size="xs" color="foreground-muted" mono style={TABULAR} numberOfLines={1} class="shrink-0">
          {`↑${checkout().ahead} ↓${checkout().behind}`}
        </UiText>
      </View>
      <View class={row()} testID="work-tree-diff">
        <Glyph name="diff" />
        <UiText size={touch() ? "base" : "sm"} color={checkout().files > 0 ? "foreground-unselected" : "foreground-muted"} numberOfLines={1} class="min-w-0 flex-1">
          {uncommittedLabel(checkout().files)}
        </UiText>
        <If when={counts()}>{(value) => <DiffCounts added={value().added} removed={value().removed} />}</If>
      </View>
      <TreePrRow checkout={checkout()} state={props.state} touch={touch()} onPress={props.onOpenPr} />
      <If when={last()}>
        {(commit) => (
          <View class={row()} testID="work-tree-commit">
            <Glyph name="git-commit-horizontal" />
            <UiText size={touch() ? "base" : "sm"} color="foreground-unselected" numberOfLines={1} class="min-w-0 flex-1">
              {commit().subject}
            </UiText>
            <UiText size="xs" color="foreground-muted" mono numberOfLines={1} class="shrink-0" testID="work-tree-sha">
              {commit().sha.slice(0, 7)}
            </UiText>
          </View>
        )}
      </If>
      <If when={checkout().worktrees}>
        {(count) => (
          <>
            <View class={row()} testID="work-tree-worktrees">
              <Glyph name="git-branch" />
              <UiText size={touch() ? "base" : "sm"} color="foreground-muted" numberOfLines={1} class="min-w-0 flex-1">
                {worktreesLabel(count(), true)}
              </UiText>
            </View>
            <WorktreeRows checkout={checkout()} touch={touch()} open={worktreesOpen()} onToggle={() => worktreesOpen.set(!worktreesOpen())} />
          </>
        )}
      </If>
    </View>
  );
}

/** The Repository section's rows: a work tree's four rows, or the checkouts plus the unfolded rest. */
export function RepoRows(props: {
  repo: () => RepoState;
  state: () => WorkStateResponse | null;
  touch: () => boolean;
  moreOpen: () => boolean;
  onToggleMore: () => void;
  onOpenRepository: (checkout: CheckoutState) => void;
}): JSX.Element {
  const worktreesUnfolded = signal<ReadonlySet<string>>(new Set());
  const worktreesOpen = (key: string) => worktreesUnfolded().has(key);
  const toggleWorktrees = (key: string) => {
    const next = new Set(worktreesUnfolded());
    if (!next.delete(key)) next.add(key);
    worktreesUnfolded.set(next);
  };
  const tree = () => {
    const value = props.repo();
    return value.kind === "tree" ? value.checkout : null;
  };
  const checkouts = () => {
    const value = props.repo();
    return value.kind === "checkouts" ? value : null;
  };
  return (
    <If when={tree()} else={
      <If when={checkouts()}>
        {(value) => (
          <View class="flex-col">
            <Each of={value().shown} key={(checkout) => checkout.path}>
              {(checkout) => (
                <View class="flex-col">
                  <CheckoutRow checkout={checkout()} touch={props.touch()} onPress={() => props.onOpenRepository(checkout())} />
                  <WorktreeRows checkout={checkout()} touch={props.touch()} open={worktreesOpen(checkout().path)} onToggle={() => toggleWorktrees(checkout().path)} />
                </View>
              )}
            </Each>
            <If when={value().others.length > 0}>
              <MoreRow label={moreCheckoutsLabel(value().others.length)} open={props.moreOpen()} touch={props.touch()} testID="work-more-checkouts" onPress={props.onToggleMore} />
              <If when={props.moreOpen()}>
                <Each of={value().others} key={(other) => other.path}>
                  {(other) => <OtherCheckoutRow name={other().name} branch={other().branch} worktrees={other().worktrees} />}
                </Each>
              </If>
            </If>
          </View>
        )}
      </If>
    }>
      {(checkout) => (
        <TreeRows checkout={checkout()} state={props.state()} touch={props.touch()} onOpenPr={() => props.onOpenRepository(checkout())} />
      )}
    </If>
  );
}
