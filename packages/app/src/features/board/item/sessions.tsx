// The sessions working on an item: every session whose Work record links its ref (`sessionsByRef`), each with its project's colour,
// title, status glyph and age, the newest open need under it, and Open session; and New session from the item.
import { computed, signal, View, type Accessor, type JSX } from "nsh";
import type { BoardItem } from "@hoorse/protocol/board";
import { navigate } from "../../../app";
import { describeCompactTimeAgo, folderName, nowMinute, projectColorKey, projectIdentityKey, resolveHostProjectPresentations, useCore } from "../../../core";
import { Alert, Button, Icon, Pressable, ProjectIcon, StatusGlyph, UiText, controlSizing, cx } from "../../../ui";
import { TABULAR, WorkText } from "../../work/text";
import { boardLine } from "../line";
import { ItemActionsMenu } from "../actions/menu";
import { startSession, useStartTarget } from "../actions/start";
import { sessionsByRef, spansFolders, type BoardSession } from "../sessions";
import { Card, CardHead } from "./pull";
import { newestNeed } from "./format";

/** The repository of a canonical `owner/repo#123` ref. */
export function repoOfRef(ref: string): string {
  const at = ref.lastIndexOf("#");
  return at >= 0 ? ref.slice(0, at) : ref;
}

const CHIP_ICON = 16;

/** A session's line: its project's mark (only when the Board's sessions span folders), title, status glyph and age. */
function SessionChip(props: { session: BoardSession; tile: boolean }): JSX.Element {
  const core = useCore();
  const session = () => props.session;
  const name = () => folderName(session().folder);
  const color = () => resolveHostProjectPresentations(core.hosts()).get(projectColorKey(name()))?.color;
  const bucket = () => core.host(session().hostId)?.sessionBucket(session().sessionId) ?? "unknown";
  return (
    <View class="min-h-[28px] flex-1 flex-row items-center gap-[8px]" testID={`board-session-${session().sessionId}`}>
      <If when={props.tile}>
        <View testID={`board-session-tile-${session().sessionId}`}>
          <ProjectIcon initial={name().charAt(0).toUpperCase() || "?"} identityKey={projectIdentityKey(name())} color={color()} iconDataUri={null} size={CHIP_ICON} />
        </View>
      </If>
      <WorkText size={boardLine("primary")} color="foreground" numberOfLines={1} class="min-w-0 flex-1" testID={`board-session-title-${session().sessionId}`}>
        {session().title}
      </WorkText>
      <StatusGlyph bucket={bucket()} size={13} />
      <WorkText size={boardLine("secondary")} color="foreground-muted" numberOfLines={1} class="shrink-0" style={TABULAR}>
        {describeCompactTimeAgo(session().updated, nowMinute()).label}
      </WorkText>
    </View>
  );
}

/** The session's newest open need: the yellow dot and its title, and on the phone which session raised it. */
function NeedLine(props: { session: BoardSession; compact: boolean }): JSX.Element {
  const need = () => newestNeed(props.session.needs);
  return (
    <If when={need()}>
      {(value) => (
        <View class="mt-[4px] flex-row items-start gap-[8px] rounded-(--radius-control) bg-status-pill-idle-tint px-[10px] py-[8px]" testID="board-session-need">
          <View class="mt-[6px] size-[6px] shrink-0 rounded-(--radius-round) bg-accent" />
          <View class="min-w-0 flex-1 flex-col">
            <WorkText size={boardLine("secondary")} color="foreground" numberOfLines={3}>
              {value().title}
            </WorkText>
            <If when={props.compact}>
              <WorkText size={boardLine("secondary")} color="foreground-muted" numberOfLines={1}>
                {`from ${props.session.title}`}
              </WorkText>
            </If>
          </View>
        </View>
      )}
    </If>
  );
}

export interface ItemSessions {
  sessions: Accessor<BoardSession[]>;
  /** The Board's linked sessions span two or more folders: rows show their folder's tile. */
  tiles: Accessor<boolean>;
  /** Opens a session (the sheet closes first). */
  open(session: BoardSession): void;
  /** The "New session from #n" button: it starts in the mapped folder, or opens the item menu's "Start session in…" when none is known. */
  newSession(variant?: "outline" | "default"): JSX.Element;
  /** Why starting a session failed; stays until the next try (design.md: a failure stays visible). */
  failure: Accessor<string | null>;
}

/** The item's sessions and the New session button. Call it in a component body. */
export function createItemSessions(input: {
  hostId: () => string;
  item: () => BoardItem;
  /** Runs a jump after the surface the page is in has closed (the phone sheet); none: the jump runs at once. */
  leave?: (go: () => void) => void;
}): ItemSessions {
  const core = useCore();
  const index = computed(() => sessionsByRef(core));
  const sessions = computed(() => index().get(input.item().ref.toLowerCase()) ?? []);
  const tiles = computed(() => spansFolders(index()));
  const leave = (go: () => void) => (input.leave ? input.leave(go) : go());
  const open = (session: BoardSession) => leave(() => navigate({ kind: "session", hostId: session.hostId, sessionId: session.sessionId }));
  const target = useStartTarget(input.hostId(), repoOfRef(input.item().ref));
  const starting = signal(false);
  const failure = signal<string | null>(null);
  const start = async () => {
    const folder = target().folder;
    if (!folder || starting()) return;
    starting.set(true);
    failure.set(null);
    try {
      const { sessionId } = await startSession({ hostId: input.hostId(), folder, item: input.item(), host: core.host(input.hostId()) });
      leave(() => navigate({ kind: "session", hostId: input.hostId(), sessionId }));
    } catch (error) {
      failure.set(error instanceof Error ? error.message : String(error));
    } finally {
      starting.set(false);
    }
  };
  const button = (variant: "outline" | "default", pressable: boolean) => (
    <Button
      variant={variant}
      leftIcon="plus"
      loading={starting()}
      accessibilityLabel={`New session from #${input.item().number}`}
      testID="board-new-session"
      onPress={pressable ? () => void start() : undefined}
    >
      {`New session from #${input.item().number}`}
    </Button>
  );
  const newSession = (variant: "outline" | "default" = "outline") => (
    <If when={target().folder} else={<ItemActionsMenu hostId={input.hostId()} item={input.item()} mode="press">{button(variant, false)}</ItemActionsMenu>}>
      {button(variant, true)}
    </If>
  );
  return { sessions, tiles, open, newSession, failure };
}

/** An inline failure, with the page: Start session's refusal stays until the next try. */
export function StartFailure(props: { failure: Accessor<string | null> }): JSX.Element {
  return (
    <If when={props.failure()}>
      {(message) => <Alert variant="error" description={message()} testID="board-start-error" />}
    </If>
  );
}

/**
 * The wide page's Sessions card. With exactly one session, Open session is the card's primary button beside New session; with
 * several each has its own Open session and New session follows alone.
 */
export function SessionsCard(props: { model: ItemSessions }): JSX.Element {
  const model = () => props.model;
  const single = () => model().sessions().length === 1;
  return (
    <Card testID="board-sessions">
      <CardHead title="Sessions" note={String(model().sessions().length)} icon={<Icon name="bot" size={14} color="foreground-muted" />} />
      <Each of={model().sessions()} key={(session) => `${session.hostId}\0${session.sessionId}`}>
        {(session) => (
          <View class="flex-col pb-[6px]">
            <SessionChip session={session()} tile={model().tiles()} />
            <NeedLine session={session()} compact={false} />
            <If when={!single()}>
              <View class="mt-[8px] flex-row">
                <Button variant="outline" accessibilityLabel={`Open session ${session().title}`} testID={`board-open-session-${session().sessionId}`} onPress={() => model().open(session())}>
                  Open session
                </Button>
              </View>
            </If>
          </View>
        )}
      </Each>
      <View class="mt-[8px] flex-row flex-wrap gap-[6px]">
        <If when={single()}>
          <Button variant="default" accessibilityLabel="Open session" testID="board-open-session" onPress={() => model().open(model().sessions()[0]!)}>
            Open session
          </Button>
        </If>
        {model().newSession()}
      </View>
      <StartFailure failure={model().failure} />
    </Card>
  );
}

/**
 * The phone sheet's sessions: each one a 44 pt row that opens it, with its newest need under it (the sheet's Open session button
 * opens the newest).
 */
export function SessionRows(props: { model: ItemSessions }): JSX.Element {
  const model = () => props.model;
  return (
    <If when={model().sessions().length > 0}>
      <Card testID="board-sessions">
        <Each of={model().sessions()} key={(session) => `${session.hostId}\0${session.sessionId}`}>
          {(session) => (
            <View class="flex-col pb-[4px]">
              <Pressable
                class={cx("flex-row items-center rounded-(--radius-small) active:bg-interaction-highlight", controlSizing() === "touch" ? "min-h-[44px]" : "min-h-[28px]")}
                focusRing="inside"
                accessibilityLabel={`Open session ${session().title}`}
                testID={`board-open-session-${session().sessionId}`}
                onPress={() => model().open(session())}
              >
                <SessionChip session={session()} tile={model().tiles()} />
              </Pressable>
              <NeedLine session={session()} compact />
            </View>
          )}
        </Each>
      </Card>
    </If>
  );
}
