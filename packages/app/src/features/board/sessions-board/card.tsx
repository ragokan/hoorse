// A Sessions board card (the mockup's `.sc`): the session's project mark, title, status glyph and age; up to three
// linked items (kind glyph in its state colour, #n, title, the checks figure or the state word), then "+N more"; what a
// Waiting session waits on; its newest need in the yellow box; and the column's actions. The top line and the need box
// open the session; a link row opens its item on the Board. A running session without a link is drawn faint.
import { signal, View, type JSX } from "nsh";
import { describeCompactTimeAgo, folderName, nowMinute, projectColorKey, projectIdentityKey, resolveHostProjectPresentations, useCore } from "../../../core";
import { Button, ContextMenu, controlSizing, cx, Icon, MenuItem, MenuSeparator, Pressable, ProjectIcon, StatusGlyph, UiText } from "../../../ui";
import { WorkText, workLineSize } from "../../work/text";
import { newestNeed } from "../item/format";
import { ChecksFigure, kindGlyph } from "../mine/row";
import { archiveSession, linkItem, markDone, openItemOnBoard, openSession } from "./actions";
import { LinkMenu } from "./link-menu";
import { canMarkDone, type SessionCard, type SessionLink } from "./model";

/** Link rows a card shows before "+N more". */
export const CARD_LINK_ROWS = 3;
const TABULAR = { fontVariant: ["tabular-nums" as const] };

function stateWord(link: SessionLink): string | null {
  const state = link.item?.state;
  if (state === "merged") return "Merged";
  if (state === "closed") return link.item?.kind === "issue" ? "Done" : "Closed";
  return null;
}

function LinkRow(props: { card: SessionCard; link: SessionLink; touch: boolean }): JSX.Element {
  const core = useCore();
  const linking = signal(false);
  const glyph = () => (props.link.item ? kindGlyph(props.link.item) : { name: props.link.kind === "pr" ? ("git-pull-request" as const) : ("circle-dot" as const), color: "foreground-muted" as const });
  const title = () => props.link.title || (props.link.item === null ? "Not found on GitHub" : "");
  const link = async () => {
    const item = props.link.item;
    if (!item || linking()) return;
    linking.set(true);
    await linkItem(core, props.card.session, { ref: props.link.ref, kind: item.kind, title: item.title });
    linking.set(false);
  };
  return (
    <View class="flex-col" testID={`sessions-link-${props.card.session.sessionId}-${props.link.key}`}>
    <View class={cx("flex-row items-center", props.touch ? "min-h-[44px]" : "min-h-[28px]")}>
      <Pressable
        role="button"
        accessibilityLabel={`Open #${props.link.number} on the Board`}
        focusRing="inside"
        class="min-w-0 flex-1 flex-row items-center gap-[7px] self-stretch rounded-(--radius-small)"
        onPress={() => openItemOnBoard(props.link.ref)}
      >
        <Icon name={glyph().name} size={14} color={glyph().color} />
        <WorkText size={workLineSize("secondary", props.touch)} color="foreground-muted" style={TABULAR}>{`#${props.link.number}`}</WorkText>
        <WorkText size={workLineSize("secondary", props.touch)} color="foreground-secondary" numberOfLines={1} class="min-w-0 flex-1">
          {title()}
        </WorkText>
        <If when={props.link.item?.kind === "pr" && !stateWord(props.link) ? props.link.item.checks : undefined}>
          {(checks) => <ChecksFigure checks={checks()} />}
        </If>
        <If when={stateWord(props.link)}>
          {(word) => (
            <WorkText size={workLineSize("secondary", props.touch)} color="foreground-muted" class="shrink-0">
              {word()}
            </WorkText>
          )}
        </If>
      </Pressable>
    </View>
      {/* A title ref: where it came from, and Link to make it a Work link, on its own line so the item's title keeps the row. */}
      <If when={props.link.fromTitle}>
        <View class="flex-row items-center gap-2 pl-[21px]">
          <WorkText size={workLineSize("secondary", props.touch)} color="foreground-muted" numberOfLines={1} class="min-w-0 flex-1">
            From the title
          </WorkText>
        <Button
          variant="ghost"
          size="xs"
          leftIcon="link-2"
          loading={linking()}
          disabled={!props.link.item}
          accessibilityLabel={`Link #${props.link.number}`}
          testID={`sessions-title-link-${props.card.session.sessionId}-${props.link.key}`}
          onPress={() => void link()}
        >
          Link
        </Button>
        </View>
      </If>
    </View>
  );
}

export function SessionCardView(props: { card: SessionCard; readerHostId: string; compact: boolean }): JSX.Element {
  const core = useCore();
  const touch = () => props.compact || controlSizing() === "touch";
  const session = () => props.card.session;
  const column = () => props.card.column;
  const host = () => core.host(session().hostId);
  const name = () => folderName(session().folder);
  const color = () => resolveHostProjectPresentations(core.hosts()).get(projectColorKey(name()))?.color;
  const bucket = () => host()?.sessionBucket(session().sessionId) ?? "unknown";
  const age = () => (session().running ? "now" : describeCompactTimeAgo(session().updated, nowMinute()).label);
  const links = () => props.card.links.slice(0, CARD_LINK_ROWS);
  const more = () => props.card.links.length - CARD_LINK_ROWS;
  const need = () => newestNeed(session().needs);
  const faint = () => session().running && props.card.links.length === 0;
  const linkOpen = signal(false);
  const buttonSize = () => (touch() ? "md" : "sm");
  const id = () => session().sessionId;

  const unlinked = () => props.card.links.length === 0;
  const actions = () => column() === "needs" || column() === "waiting" || column() === "merged" || unlinked();
  /** Link… at its button on an unlinked card; on a linked one the context menu opens it at the card's corner. */
  const linkMenu = (trigger: JSX.Element) => (
    <LinkMenu session={session()} readerHostId={props.readerHostId} open={linkOpen()} onOpenChange={(open) => linkOpen.set(open)} trigger={trigger} />
  );

  const menu = (
    <>
      <MenuItem label="Open" icon="message-square" testID={`sessions-menu-open-${id()}`} onSelect={() => openSession(session())} />
      <MenuItem label="Link…" icon="link-2" testID={`sessions-menu-link-${id()}`} onSelect={() => linkOpen.set(true)} />
      <MenuItem label="Archive" icon="archive" testID={`sessions-menu-archive-${id()}`} onSelect={() => void archiveSession(core, session())} />
      <If when={links().length > 0}>
        <MenuSeparator />
        <Each of={links()} key={(link) => link.key}>
          {(link) => <MenuItem label={`Open #${link().number} on the Board`} icon="square-kanban" onSelect={() => openItemOnBoard(link().ref)} />}
        </Each>
      </If>
    </>
  );

  return (
    <ContextMenu items={menu} testID={`sessions-card-menu-${id()}`}>
      <View
        class={cx(
          "flex-col gap-1 rounded-(--radius-container) border",
          faint() ? "border-border-over-page bg-transparent" : "border-border-over-page bg-surface1",
          props.compact ? "px-3.5 py-2" : "px-3 pt-1 pb-3",
        )}
        testID={`sessions-card-${id()}`}
      >
        <Pressable
          role="button"
          accessibilityLabel={`Open ${session().title}`}
          focusRing="inside"
          class={cx("flex-row items-center gap-2 rounded-(--radius-small)", touch() ? "min-h-[44px]" : "min-h-[28px]")}
          testID={`sessions-card-open-${id()}`}
          onPress={() => openSession(session())}
        >
          <ProjectIcon initial={name().charAt(0).toUpperCase() || "?"} identityKey={projectIdentityKey(name())} color={color()} iconDataUri={null} size={16} />
          <WorkText size={workLineSize("primary", touch())} color={faint() ? "foreground-secondary" : "foreground"} numberOfLines={1} class="min-w-0 flex-1">
            {session().title}
          </WorkText>
          <StatusGlyph bucket={bucket()} size={13} />
          <UiText size="xs" color="foreground-muted" style={TABULAR} numberOfLines={1} class="shrink-0">
            {age()}
          </UiText>
        </Pressable>
        <If
          when={props.card.links.length > 0}
          else={
            <WorkText size={workLineSize("secondary", touch())} color="foreground-muted">
              No issue or pull request linked
            </WorkText>
          }
        >
          <View class="flex-col">
            <Each of={links()} key={(link) => link.key}>
              {(link) => <LinkRow card={props.card} link={link()} touch={touch()} />}
            </Each>
            <If when={more() > 0}>
              <WorkText size={workLineSize("secondary", touch())} color="foreground-muted" class="pl-[21px]">{`+${more()} more`}</WorkText>
            </If>
          </View>
        </If>
        <If when={props.card.waitsOn}>
          {(text) => (
            <WorkText size={workLineSize("secondary", touch())} color="foreground-muted" numberOfLines={1} testID={`sessions-waits-${id()}`}>
              {text()}
            </WorkText>
          )}
        </If>
        <If when={need()}>
          {(value) => (
            <Pressable
              role="button"
              accessibilityLabel={`Open ${session().title}: ${value().title}`}
              focusRing="inside"
              class={cx("flex-row items-start gap-2 rounded-(--radius-control) bg-status-pill-idle-tint px-[10px] py-2", touch() ? "min-h-[44px]" : "min-h-[28px]")}
              testID={`sessions-need-${id()}`}
              onPress={() => openSession(session())}
            >
              <View class="mt-[6px] size-[6px] shrink-0 rounded-(--radius-round) bg-accent" />
              <WorkText size={workLineSize("secondary", touch())} color="foreground" numberOfLines={3} class="min-w-0 flex-1">
                {value().title}
              </WorkText>
            </Pressable>
          )}
        </If>
        <If when={!unlinked()}>
          <View class="absolute right-3 bottom-3">{linkMenu(<View class="size-px" testID={`sessions-link-anchor-${id()}`} />)}</View>
        </If>
        <If when={actions()}>
        <View class="flex-row flex-wrap items-center gap-[6px] pt-[2px]">
          <If when={column() === "needs"}>
            <Button variant="default" size={buttonSize()} testID={`sessions-open-${id()}`} onPress={() => openSession(session())}>
              Open
            </Button>
            <If when={canMarkDone(session())}>
              <Button variant="outline" size={buttonSize()} testID={`sessions-done-${id()}`} onPress={() => void markDone(core, session())}>
                Mark done
              </Button>
            </If>
          </If>
          <If when={column() === "waiting"}>
            <Button variant="outline" size={buttonSize()} testID={`sessions-open-${id()}`} onPress={() => openSession(session())}>
              Open
            </Button>
          </If>
          <If when={column() === "merged"}>
            <Button variant="outline" size={buttonSize()} leftIcon="archive" testID={`sessions-archive-${id()}`} onPress={() => void archiveSession(core, session())}>
              Archive
            </Button>
          </If>
          <If when={unlinked()}>
            {linkMenu(
              <Button variant="ghost" size={buttonSize()} leftIcon="link-2" testID={`sessions-link-button-${id()}`}>
                Link…
              </Button>,
            )}
          </If>
        </View>
        </If>
      </View>
    </ContextMenu>
  );
}