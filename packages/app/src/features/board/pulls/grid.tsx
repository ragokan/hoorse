// The wide pipeline (mockup 06): a 200 pt repository column, then Draft · Checks failing · Needs review · Changes
// requested · Approved, each at least 180 pt and sharing the rest of the width. It scrolls sideways in its own
// scroller under fixed column headers. A cell shows three mini-cards, then "+ #658 #694 #557", which opens it in place.
import { signal, View, type JSX } from "nsh";
import type { PullStage } from "@hoorse/protocol/board";
import { cx, Icon, Pressable, ScrollArea, StatusDot, UiText, verticalHitSlop } from "../../../ui";
import { TABULAR } from "../project/tab";
import { PullCard } from "./card";
import { cellKey, cellPulls, moreLabel, STAGE_COLUMNS, type PipelineRow, type StageColumn } from "./model";

const REPO_WIDTH = 200;
const STAGE_MIN = 180;
const GAP = 8;
const PADDING = 20;

function StageHeader(props: { column: StageColumn; count: number; width: number }): JSX.Element {
  return (
    <View
      class="h-8 shrink-0 flex-row items-center gap-2 px-1"
      style={{ width: props.width }}
      accessibilityLabel={`${props.column.name} ${props.count}`}
      testID={`pulls-header-${props.column.stage}`}
    >
      <If when={props.column.tone} else={<Icon name="clock" size={13} color="foreground-muted" />}>
        {(tone) => <StatusDot color={tone()} size={8} />}
      </If>
      <UiText size="sm" weight="medium" color="foreground-secondary" numberOfLines={1} class="min-w-0 shrink">
        {props.column.name}
      </UiText>
      <UiText size="xs" color="foreground-muted" style={TABULAR} numberOfLines={1} testID={`pulls-count-${props.column.stage}`}>
        {props.count}
      </UiText>
    </View>
  );
}

/** The neutral initial square of a repository (PLAN-v2 §1.16 #11): no project colour, a repository maps to no folder. */
export function RepoMark(props: { initial: string; size: number }): JSX.Element {
  return (
    <View
      class="shrink-0 items-center justify-center rounded-(--radius-small) bg-surface3"
      style={{ width: props.size, height: props.size }}
    >
      <UiText size="xs" weight="medium" color="foreground-secondary" numberOfLines={1}>
        {props.initial}
      </UiText>
    </View>
  );
}

function RepoCell(props: { row: PipelineRow }): JSX.Element {
  return (
    <View class="shrink-0 flex-row items-start gap-2 px-1 pt-1" style={{ width: REPO_WIDTH }} testID={`pulls-repo-${props.row.repo.repo}`}>
      <RepoMark initial={props.row.initial} size={20} />
      <View class="min-w-0 flex-1 gap-[2px]">
        <UiText size="sm" weight="medium" color="foreground" numberOfLines={1}>
          {props.row.name}
        </UiText>
        <UiText size="xs" color="foreground-muted" numberOfLines={1} testID={`pulls-repo-meta-${props.row.repo.repo}`}>
          {props.row.meta}
        </UiText>
      </View>
    </View>
  );
}

function Cell(props: {
  row: PipelineRow;
  stage: PullStage;
  width: number;
  login: string | null;
  expanded: boolean;
  onExpand: () => void;
  onOpen: (ref: string) => void;
}): JSX.Element {
  const cell = () => cellPulls(props.row.cells[props.stage], props.expanded);
  return (
    <View class="shrink-0 flex-col gap-2" style={{ width: props.width }} testID={`pulls-cell-${props.row.repo.repo}-${props.stage}`}>
      <If
        when={cell().shown.length > 0}
        else={
          <View class="items-center py-3">
            <UiText size="xs" color="foreground-muted">
              —
            </UiText>
          </View>
        }
      >
        <Each of={cell().shown} key={(pull) => pull.item.ref}>
          {(pull) => <PullCard pull={pull()} login={props.login} compact={false} onOpen={props.onOpen} />}
        </Each>
      </If>
      <If when={cell().folded.length > 0}>
        <Pressable
          role="button"
          accessibilityLabel={`Show ${cell().folded.length} more`}
          testID={`pulls-more-${props.row.repo.repo}-${props.stage}`}
          hitSlop={verticalHitSlop(24, "pointer")}
          focusRing="inside"
          class="min-h-[24px] justify-center rounded-(--radius-control) px-1 hover:bg-interaction-highlight active:bg-interaction-highlight"
          onPress={props.onExpand}
        >
          <UiText control size="xs" color="foreground-muted" style={TABULAR} numberOfLines={1}>
            {moreLabel(cell().folded)}
          </UiText>
        </Pressable>
      </If>
    </View>
  );
}

export function PullsGrid(props: {
  rows: PipelineRow[];
  counts: Record<PullStage, number>;
  login: string | null;
  onOpen: (ref: string) => void;
}): JSX.Element {
  const width = signal(0);
  const expanded = signal<ReadonlySet<string>>(new Set());
  const stageWidth = () => {
    const free = width() - 2 * PADDING - REPO_WIDTH - GAP * STAGE_COLUMNS.length;
    return Math.max(STAGE_MIN, Math.floor(free / STAGE_COLUMNS.length));
  };
  const total = () => REPO_WIDTH + STAGE_COLUMNS.length * (stageWidth() + GAP);
  const toggle = (key: string) => {
    const next = new Set(expanded());
    next.add(key);
    expanded.set(next);
  };
  return (
    <View class="min-h-0 flex-1" onLayout={(event) => width.set(event.bounds.size.width)} testID="pulls-grid">
      <ScrollArea horizontal class="min-h-0 flex-1" contentClass="h-full flex-col px-5 pb-4">
        <View class="h-full flex-col" style={{ width: total() }}>
          <View class="flex-row items-center gap-2 pb-1">
            <View style={{ width: REPO_WIDTH }} />
            <Each of={STAGE_COLUMNS as StageColumn[]} key={(column) => column.stage}>
              {(column) => <StageHeader column={column()} count={props.counts[column().stage]} width={stageWidth()} />}
            </Each>
          </View>
          <ScrollArea class="min-h-0 flex-1" contentClass="flex-col">
            <Each of={props.rows} key={(row) => row.repo.repo}>
              {(row) => (
                <View class="flex-row items-start gap-2 border-t border-border-over-page py-2" testID={`pulls-row-${row().repo.repo}`}>
                  <RepoCell row={row()} />
                  <If
                    when={row().empty || row().repo.error}
                    else={
                      <Each of={STAGE_COLUMNS as StageColumn[]} key={(column) => column.stage}>
                        {(column) => (
                          <Cell
                            row={row()}
                            stage={column().stage}
                            width={stageWidth()}
                            login={props.login}
                            expanded={expanded().has(cellKey(row().repo.repo, column().stage))}
                            onExpand={() => toggle(cellKey(row().repo.repo, column().stage))}
                            onOpen={props.onOpen}
                          />
                        )}
                      </Each>
                    }
                  >
                    <View
                      class={cx("justify-center rounded-(--radius-container) bg-interaction-highlight px-3 py-3")}
                      style={{ width: STAGE_COLUMNS.length * stageWidth() + (STAGE_COLUMNS.length - 1) * GAP }}
                      testID={`pulls-line-${row().repo.repo}`}
                    >
                      <UiText size="sm" color="foreground-muted" numberOfLines={2}>
                        {row().repo.error ?? "No open pull requests"}
                      </UiText>
                    </View>
                  </If>
                </View>
              )}
            </Each>
          </ScrollArea>
        </View>
      </ScrollArea>
    </View>
  );
}