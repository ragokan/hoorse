// One Project Status column (wide) or the phone's one visible column: a header with the Status dot, name
// and count under the current filter, and a virtualized List of cards with a "Show N more" footer that
// expands the column whole. An empty wide column folds to a 36 pt strip.
import { List, View, type JSX } from "nsh";
import { Pressable, StatusDot, UiText, cx, verticalHitSlop } from "../../../ui";
import type { BoardSession } from "../sessions";
import { ProjectCard } from "./card";
import { columnSlug, statusColor, type ProjectColumnModel } from "./model";
import { TABULAR } from "./tab";

export function ProjectColumn(props: {
  hostId: string;
  column: ProjectColumnModel;
  login: string | null;
  sessions: () => ReadonlyMap<string, BoardSession[]>;
  compact: boolean;
  /** false on the phone: the chips carry the column name and count. */
  header?: boolean;
  onOpenItem: (ref: string) => void;
  onExpand: (option: string | null) => void;
}): JSX.Element {
  const c = () => props.column;
  const slug = () => columnSlug(c().column.name);
  const showHeader = () => props.header ?? true;
  const thin = () => !props.compact && showHeader() && c().count === 0;
  return (
    <If
      when={thin()}
      else={
        <View
          class={cx("min-h-0 flex-col", props.compact ? "flex-1" : "h-full w-[280px] shrink-0")}
          testID={`project-column-${slug()}`}
        >
          <If when={showHeader()}>
            <View class="h-8 flex-row items-center gap-2 px-1">
              <StatusDot color={statusColor(c().column.color)} size={8} />
              <UiText size="sm" weight="medium" color="foreground-secondary" numberOfLines={1} class="min-w-0 shrink">
                {c().column.name}
              </UiText>
              <UiText
                size="xs"
                color="foreground-muted"
                style={TABULAR}
                numberOfLines={1}
                testID={`project-count-${slug()}`}
              >
                {c().count}
              </UiText>
            </View>
          </If>
          <If
            when={c().items.length > 0}
            else={
              <View class="items-center px-2 py-6">
                <UiText size="xs" color="foreground-muted">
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
                    onPress={() => props.onExpand(c().column.option)}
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
      }
    >
      <View
        class="h-full w-[36px] shrink-0 items-center gap-2 rounded-(--radius-container) bg-interaction-highlight py-3"
        accessibilityLabel={`${c().column.name} ${c().count}`}
        testID={`project-column-${slug()}`}
      >
        <StatusDot color={statusColor(c().column.color)} size={7} />
        <UiText size="xs" color="foreground-muted" style={TABULAR} numberOfLines={1}>
          {c().count}
        </UiText>
      </View>
    </If>
  );
}