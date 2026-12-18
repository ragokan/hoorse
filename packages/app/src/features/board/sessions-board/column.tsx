// One Sessions board column (wide) or the phone's one list: a header with the column's glyph, name and count, a
// virtualized List of cards, and for Merged the "Archive all N" footer.
import { List, View, type JSX } from "nsh";
import { useCore } from "../../../core";
import { cx, Icon, Pressable, StatusDot, StatusRing, UiText, verticalHitSlop } from "../../../ui";
import { archiveAll } from "./actions";
import { SessionCardView } from "./card";
import { SESSION_COLUMN_TITLES, type SessionCard, type SessionColumn } from "./model";

const TABULAR = { fontVariant: ["tabular-nums" as const] };

/** The glyph before a column's name, as the mockup draws it. */
export function ColumnGlyph(props: { column: SessionColumn }): JSX.Element {
  return (
    <>
      <If when={props.column === "working"}>
        <StatusRing />
      </If>
      <If when={props.column === "needs"}>
        <StatusDot color="status-idle" size={8} />
      </If>
      <If when={props.column === "waiting"}>
        <Icon name="clock" size={13} color="foreground-muted" />
      </If>
      <If when={props.column === "merged"}>
        <Icon name="git-merge" size={13} color="status-merged" />
      </If>
      <If when={props.column === "unlinked"}>
        <Icon name="circle" size={13} color="foreground-muted" />
      </If>
    </>
  );
}

export function SessionColumnView(props: {
  column: SessionColumn;
  cards: SessionCard[];
  readerHostId: string;
  compact: boolean;
  /** false on the phone: the chips carry the column's name and count. */
  header?: boolean;
}): JSX.Element {
  const core = useCore();
  const merged = () => props.column === "merged" && props.cards.length > 1;
  return (
    <View class={cx("min-h-0 flex-col", props.compact ? "flex-1" : "h-full w-[280px] shrink-0")} testID={`sessions-column-${props.column}`}>
      <If when={props.header ?? true}>
        <View class="h-8 flex-row items-center gap-2 px-1">
          <ColumnGlyph column={props.column} />
          <UiText size="sm" weight="medium" color="foreground-secondary" numberOfLines={1} class="min-w-0 shrink">
            {SESSION_COLUMN_TITLES[props.column]}
          </UiText>
          <UiText size="xs" color="foreground-muted" style={TABULAR} testID={`sessions-count-${props.column}`}>
            {props.cards.length}
          </UiText>
        </View>
      </If>
      <If
        when={props.cards.length > 0}
        else={
          <View class="items-center px-2 py-6">
            <UiText size="xs" color="foreground-muted">
              No sessions
            </UiText>
          </View>
        }
      >
        <List
          each={props.cards}
          keyExtractor={(card) => `${card.session.hostId} ${card.session.sessionId}`}
          estimatedItemSize={props.compact ? 168 : 140}
          class="min-h-0 flex-1"
          contentClass={props.compact ? "gap-[10px] px-3 pt-[2px] pb-4" : "gap-2 px-[2px] pt-[2px] pb-4"}
          testID={`sessions-list-${props.column}`}
          footer={
            <If when={merged()}>
              <Pressable
                role="button"
                accessibilityLabel={`Archive all ${props.cards.length}`}
                testID="sessions-archive-all"
                focusRing="inside"
                hitSlop={props.compact ? undefined : verticalHitSlop(30, "pointer")}
                class={cx(
                  "flex-row items-center justify-center gap-2 rounded-(--radius-control) border border-border-over-page hover:bg-interaction-highlight active:bg-interaction-highlight",
                  props.compact ? "min-h-[44px]" : "min-h-[30px]",
                )}
                onPress={() => void archiveAll(core, props.cards.map((card) => card.session))}
              >
                <Icon name="archive" size={13} color="foreground-muted" />
                <UiText control size="xs" color="foreground-muted" numberOfLines={1}>
                  {`Archive all ${props.cards.length}`}
                </UiText>
              </Pressable>
            </If>
          }
        >
          {(card) => <SessionCardView card={card()} readerHostId={props.readerHostId} compact={props.compact} />}
        </List>
      </If>
    </View>
  );
}