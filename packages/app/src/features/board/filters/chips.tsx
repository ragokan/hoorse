// The Label and Assignee filter chips (PLAN-v2 §1.5), in the toolbar row of My work and the Project view: each is a
// ghost chip while empty and "Label · 2" filled once set, and opens a menu of checkable facets with their counts. The
// phone's row scrolls sideways. A view with no labels and no assignees to filter by shows no chips.
import { View, type JSX } from "nsh";
import type { BoardFacets } from "@hoorse/protocol/board";
import { isCompact } from "../../../app";
import { useCore } from "../../../core";
import { cx, Icon, Menu, MenuItem, MenuSeparator, Pressable, ScrollArea, sizingClass, UiText, verticalHitSlop } from "../../../ui";
import { boardReaderHost, mineReading } from "../store";
import { TABULAR } from "../project/tab";
import { assigneeRows, labelRows, toggled, type FacetRow } from "./facet-rows";
import { boardFilter, setBoardFilter } from "./state";

function FilterChip(props: {
  name: string;
  /** How many values are picked. */
  picked: number;
  rows: FacetRow[];
  testID: string;
  onToggle: (value: string) => void;
  onClear: () => void;
}): JSX.Element {
  const title = () => (props.picked > 0 ? `${props.name} · ${props.picked}` : props.name);
  return (
    <Menu
      compactMode="sheet"
      sheetTitle={props.name}
      minWidth={240}
      maxHeight={360}
      testID={`${props.testID}-menu`}
      trigger={
        <Pressable
          role="button"
          hasPopup
          accessibilityLabel={props.picked > 0 ? `${props.name}: ${props.picked} picked` : props.name}
          testID={props.testID}
          hitSlop={verticalHitSlop(isCompact() ? 32 : 28)}
          focusRing="inside"
          highlight={props.picked > 0 ? "none" : "interaction"}
          class={cx(
            "shrink-0 flex-row items-center gap-1.5 rounded-(--radius-control) border px-2.5",
            sizingClass("min-h", { touch: 32, pointer: 28 }),
            props.picked > 0 ? "border-border-over-page bg-surface3" : "border-transparent",
          )}
        >
          <UiText control size="sm" weight="medium" color={props.picked > 0 ? "foreground" : "foreground-secondary"} numberOfLines={1}>
            {title()}
          </UiText>
          <Icon name="chevron-down" size={12} color="foreground-muted" />
        </Pressable>
      }
    >
      <Each of={props.rows} key={(row) => row.value}>
        {(row) => (
          <MenuItem
            label={row().label}
            checkColumn
            selected={row().selected}
            keepOpen
            trailing={
              <UiText size="sm" color="foreground-muted" style={TABULAR}>
                {row().count}
              </UiText>
            }
            testID={`${props.testID}-option-${row().value}`}
            onSelect={() => props.onToggle(row().value)}
          />
        )}
      </Each>
      <MenuSeparator />
      <MenuItem label="Clear" disabled={props.picked === 0} testID={`${props.testID}-clear`} onSelect={props.onClear} />
    </Menu>
  );
}

export function BoardFilterChips(props: { view: "mine" | "project"; facets: BoardFacets | null }): JSX.Element | null {
  const core = useCore();
  const filter = () => boardFilter(props.view);
  // "You" in the Assignee menu: the login the reader host read My work with.
  const login = () => {
    const host = boardReaderHost(core);
    return host ? (mineReading(host.id)?.value?.login ?? null) : null;
  };
  const labels = () => labelRows(props.facets?.labels ?? [], filter().labels);
  const assignees = () => assigneeRows(props.facets?.assignees ?? [], filter().assignees, login());
  const chips = () => (
    <>
      <FilterChip
        name="Label"
        picked={filter().labels?.length ?? 0}
        rows={labels()}
        testID="board-filter-label"
        onToggle={(value) => setBoardFilter(props.view, { labels: toggled(filter().labels, value) })}
        onClear={() => setBoardFilter(props.view, { labels: [] })}
      />
      <FilterChip
        name="Assignee"
        picked={filter().assignees?.length ?? 0}
        rows={assignees()}
        testID="board-filter-assignee"
        onToggle={(value) => setBoardFilter(props.view, { assignees: toggled(filter().assignees, value) })}
        onClear={() => setBoardFilter(props.view, { assignees: [] })}
      />
    </>
  );
  return (
    <If when={labels().length > 0 || assignees().length > 0}>
      <If
        when={isCompact()}
        else={
          <View class={props.view === "mine" ? "flex-row items-center gap-2 px-4 pt-3 pb-1 md:px-5" : "flex-row items-center gap-2"} testID="board-filters">
            {chips()}
          </View>
        }
      >
        <ScrollArea horizontal scrollbar={false} class="shrink-0" contentClass="flex-row items-center gap-2 px-3 py-2" testID="board-filters">
          {chips()}
        </ScrollArea>
      </If>
    </If>
  );
}
