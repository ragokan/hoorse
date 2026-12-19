// One Project Status column (wide) or the phone's one visible column: a header with the Status dot, name
// and count under the current filter, and a virtualized List of cards with a "Show N more" footer that
// expands the column whole. An empty column keeps its width, name and count, and says "No items".
import { List, View, type JSX } from "nsh";
import { IconButton, Menu, MenuItem, Pressable, StatusDot, UiText, cx, textRole, verticalHitSlop } from "../../../ui";
import { openRepositoryUrl } from "../../work/actions";
import type { BoardSession } from "../sessions";
import { ProjectCard } from "./card";
import { columnMenu, columnSlug, statusColor, type ProjectColumnModel } from "./model";
import { TABULAR } from "../../work/text";

export function ProjectColumn(props: {
  hostId: string;
  column: ProjectColumnModel;
  login: string | null;
  sessions: () => ReadonlyMap<string, BoardSession[]>;
  compact: boolean;
  /** false on the phone: the chips carry the column name and count. */
  header?: boolean;
  onOpenItem: (ref: string) => void;
  onExpand: (expand: readonly string[]) => void;
  /** The project's GitHub page, for the column menu's Open on GitHub. */
  projectUrl?: string | undefined;
}): JSX.Element {
  const c = () => props.column;
  const slug = () => columnSlug(c().column.name);
  const showHeader = () => props.header ?? true;
  return (
    <View
      class={cx("min-h-0 flex-col", props.compact ? "flex-1" : "h-full w-[280px] shrink-0")}
      testID={`project-column-${slug()}`}
    >
      <If when={showHeader()}>
        <View class="h-8 flex-row items-center gap-2 px-1">
          <StatusDot color={statusColor(c().column.color)} size={8} />
          <UiText size="picker" weight="medium" color="foreground-secondary" numberOfLines={1} class="min-w-0 shrink" testID={`project-name-${slug()}`}>
            {c().column.name}
          </UiText>
          <UiText
            size="sm"
            color="foreground-muted"
            style={TABULAR}
            numberOfLines={1}
            testID={`project-count-${slug()}`}
          >
            {c().count}
          </UiText>
          <View class="min-w-0 flex-1" />
          <Menu
            compactMode="sheet"
            align="end"
            testID={`project-column-menu-${slug()}`}
            trigger={<IconButton icon="dots" accessibilityLabel={`${c().column.name} actions`} hasPopup testID={`project-column-more-${slug()}`} />}
          >
            <Each of={columnMenu(c())} key={(entry) => entry.id}>
              {(entry) => (
                <MenuItem
                  label={entry().label}
                  testID={`project-column-${entry().id}-${slug()}`}
                  onSelect={() => {
                    if (entry().id === "show-all") props.onExpand(c().expand);
                    else if (props.projectUrl) openRepositoryUrl(props.projectUrl);
                  }}
                />
              )}
            </Each>
          </Menu>
        </View>
      </If>
      <If
        when={c().items.length > 0}
        else={
          <View class="items-center px-2 pt-6" testID={`project-empty-${slug()}`}>
            <UiText {...textRole("meta")} color="foreground-muted">
              No items
            </UiText>
          </View>
        }
      >
        <List
          each={c().items}
          keyExtractor={(entry) => entry.id}
          estimatedItemSize={props.compact ? 176 : 148}
          class="min-h-0 flex-1"
          contentClass={props.compact ? "gap-[10px] px-3 pt-[2px] pb-4" : "gap-2 px-[2px] pt-[2px] pb-4"}
          testID={`project-list-${slug()}`}
          footer={
            <If when={c().hidden > 0}>
              <Pressable
                role="button"
                accessibilityLabel={`Show ${c().hidden} more in ${c().column.name}`}
                testID={`project-more-${slug()}`}
                focusRing="inside"
                hitSlop={props.compact ? undefined : verticalHitSlop(30, "pointer")}
                class={cx(
                  "items-center justify-center rounded-(--radius-control) border border-border-over-page hover:bg-interaction-highlight active:bg-interaction-highlight",
                  props.compact ? "min-h-[44px]" : "min-h-[30px]",
                )}
                onPress={() => props.onExpand(c().expand)}
              >
                <UiText control size="xs" color="foreground-muted" numberOfLines={1}>
                  {`Show ${c().hidden} more`}
                </UiText>
              </Pressable>
            </If>
          }
        >
          {(entry) => (
            <ProjectCard
              hostId={props.hostId}
              entry={entry()}
              login={props.login}
              sessions={props.sessions}
              compact={props.compact}
              onOpenItem={props.onOpenItem}
            />
          )}
        </List>
      </If>
    </View>
  );
}