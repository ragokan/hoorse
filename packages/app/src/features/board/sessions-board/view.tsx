// The Sessions board (PLAN-v2 §1.4, mockup screen 03): every connected host's root sessions in columns by where the
// work they link stands: Working, Needs you, Waiting, Merged (archive?) and, with Show unlinked, Not linked. Wide: 280 pt
// columns that scroll sideways; the phone: column chips over one list. The folder filter is in memory only, as History's;
// Show unlinked is a device setting.
import { computed, signal, View, type JSX } from "nsh";
import { usePageShown } from "../../../app";
import { folderName, nowMinute, useCore } from "../../../core";
import { cx, DropdownTrigger, Icon, Pressable, ScrollArea, Select, UiText, verticalHitSlop } from "../../../ui";
import { BOARD_OUTDATED, boardGhNote } from "../api";
import { BoardChips } from "../chips";
import { filterSessions } from "../filters/apply";
import { BoardNothingMatches } from "../filters/empty";
import { debouncedBoardFilter } from "../filters/state";
import { boardPrefs, updateBoardPrefs } from "../prefs";
import { SessionColumnView } from "./column";
import { placeSessions, SESSION_COLUMNS, type SessionColumn, type SessionColumns } from "./model";
import { useSessionsBoard } from "./store";

const ALL = "all";
/** The folder filter: one host's folder, or all (null). In memory only: folders come and go. */
const folderChoice = signal<{ hostId: string; folder: string } | null>(null);
const choiceValue = (hostId: string, folder: string) => `${hostId}\n${folder}`;

const CHIP_TONES: Partial<Record<SessionColumn, "status-dot-running" | "status-idle" | "foreground-muted" | "status-merged">> = {
  working: "status-dot-running",
  needs: "status-idle",
  waiting: "foreground-muted",
  merged: "status-merged",
};
const PHONE_NAMES: Record<SessionColumn, string> = { working: "Working", needs: "Needs you", waiting: "Waiting", merged: "Merged", unlinked: "Not linked" };

function FolderFilter(props: { folders: { hostId: string; hostName: string; folder: string }[]; compact: boolean; multiHost: boolean }): JSX.Element {
  const chosen = () => {
    const choice = folderChoice();
    return choice && props.folders.some((entry) => entry.hostId === choice.hostId && entry.folder === choice.folder) ? choice : null;
  };
  const label = () => (chosen() ? folderName(chosen()!.folder) : "All folders");
  const options = () => [
    { value: ALL, label: "All folders" },
    ...props.folders.map((entry) => ({
      value: choiceValue(entry.hostId, entry.folder),
      label: folderName(entry.folder),
      ...(props.multiHost ? { group: entry.hostName } : {}),
    })),
  ];
  return (
    <Select
      title="Folder"
      popupMinWidth={240}
      accessibilityLabel={`Folder: ${label()}`}
      testID="sessions-folder-menu"
      value={chosen() ? choiceValue(chosen()!.hostId, chosen()!.folder) : ALL}
      options={options()}
      optionTestID={(value) => (value === ALL ? "sessions-folder-all" : `sessions-folder-${value.slice(value.indexOf("\n") + 1)}`)}
      onChange={(value) => {
        if (value === ALL) return folderChoice.set(null);
        const at = value.indexOf("\n");
        folderChoice.set({ hostId: value.slice(0, at), folder: value.slice(at + 1) });
      }}
      trigger={
        <View role="button" accessibilityLabel={`Folder: ${label()}`} testID="sessions-folder-trigger">
          <DropdownTrigger label={label()} size={props.compact ? "md" : "sm"} leading={<Icon name="folder" size={14} color="foreground-muted" />} />
        </View>
      }
    />
  );
}

function ShowUnlinked(props: { compact: boolean }): JSX.Element {
  const on = () => boardPrefs().showUnlinked;
  return (
    <Pressable
      role="switch"
      accessibilityLabel="Show unlinked"
      accessibilityState={{ checked: on() }}
      testID="sessions-show-unlinked"
      focusRing="inside"
      hitSlop={verticalHitSlop(props.compact ? 44 : 32, props.compact ? "touch" : "pointer")}
      class={cx(
        "flex-row items-center gap-[6px] rounded-(--radius-control) border px-3",
        props.compact ? "min-h-[44px]" : "min-h-[32px]",
        on() ? "border-border-accent bg-surface3" : "border-border-over-page bg-transparent hover:bg-interaction-highlight",
      )}
      onPress={() => updateBoardPrefs({ showUnlinked: !on() })}
    >
      <Icon name={on() ? "eye" : "eye-off"} size={14} color={on() ? "foreground" : "foreground-muted"} />
      <UiText control size="sm" weight="medium" color={on() ? "foreground" : "foreground-secondary"} numberOfLines={1}>
        Show unlinked
      </UiText>
    </Pressable>
  );
}

export function SessionsView(props: { hostId: string; compact: boolean }): JSX.Element {
  const core = useCore();
  const shown = usePageShown();
  const data = useSessionsBoard(core, () => props.hostId, shown);
  const selected = signal<SessionColumn | null>(null);

  const showUnlinked = () => boardPrefs().showUnlinked;
  const items = () => data.reading()?.value?.items ?? null;
  const placed = computed((): SessionColumns => placeSessions(data.inputs(), items(), { showUnlinked: showUnlinked(), now: nowMinute(), allowed: data.allowed() }));
  const folders = computed(() => {
    const seen = new Map<string, { hostId: string; hostName: string; folder: string }>();
    for (const card of Object.values(placed()).flat()) {
      const key = choiceValue(card.session.hostId, card.session.folder);
      if (!seen.has(key)) seen.set(key, { hostId: card.session.hostId, hostName: core.host(card.session.hostId)?.name() ?? card.session.hostId, folder: card.session.folder });
    }
    return [...seen.values()].sort((a, b) => a.hostName.localeCompare(b.hostName) || folderName(a.folder).localeCompare(folderName(b.folder)));
  });
  const multiHost = () => new Set(folders().map((entry) => entry.hostId)).size > 1;
  const columns = computed((): SessionColumns => {
    const choice = folderChoice();
    const text = debouncedBoardFilter("sessions").text ?? "";
    const out = {} as SessionColumns;
    for (const column of SESSION_COLUMNS) {
      const cards = placed()[column].filter((card) => !choice || (card.session.hostId === choice.hostId && card.session.folder === choice.folder));
      out[column] = [...filterSessions(cards, text)];
    }
    return out;
  });
  const visible = () => SESSION_COLUMNS.filter((column) => column !== "unlinked" || showUnlinked());
  const total = () => visible().reduce((sum, column) => sum + columns()[column].length, 0);
  // A search that leaves none of the cards there were says so, not that no session links anything.
  const searchedOut = () => total() === 0 && !!debouncedBoardFilter("sessions").text?.trim() && visible().some((column) => placed()[column].length > 0);
  const active = (): SessionColumn => {
    const chosen = selected();
    if (chosen && visible().includes(chosen)) return chosen;
    return visible().find((column) => columns()[column].length > 0) ?? "working";
  };

  const reading = () => data.reading();
  const note = () => {
    const current = reading();
    if (current?.failure?.kind === "outdated") return BOARD_OUTDATED;
    const gh = current?.value?.gh;
    if (gh && gh !== "ok") return boardGhNote(gh, core.host(props.hostId)?.name() ?? props.hostId);
    if (current?.failure) return `Couldn't read the linked items: ${current.failure.message}`;
    return null;
  };

  const toolbar = (
    <View class={cx("flex-row flex-wrap items-center gap-2", props.compact ? "px-3 pt-2" : "px-4 pt-3 pb-1 md:px-5")} testID="sessions-toolbar">
      <FolderFilter folders={folders()} compact={props.compact} multiHost={multiHost()} />
      <ShowUnlinked compact={props.compact} />
    </View>
  );

  return (
    <View class="min-h-0 flex-1 flex-col" testID="board-sessions">
      {toolbar}
      <If when={note()}>
        {(text) => (
          <UiText size="sm" color="foreground-muted" class={props.compact ? "px-4 pt-2" : "px-5 pt-2"} testID="sessions-note">
            {text()}
          </UiText>
        )}
      </If>
      <If
        when={total() > 0}
        else={
          <If when={!searchedOut()} else={<BoardNothingMatches view="sessions" />}>
            <View class="px-6 pt-6" testID="sessions-empty">
              <UiText size="sm" color="foreground-muted">
                No session links an issue or pull request yet. Start one from an item, or turn on Show unlinked.
              </UiText>
            </View>
          </If>
        }
      >
        <If
          when={props.compact}
          else={
            <ScrollArea horizontal class="min-h-0 flex-1" contentClass="h-full flex-row items-stretch gap-3 px-4 pt-2 pb-4 md:px-5" testID="sessions-board">
              <Each of={visible()}>
                {(column) => <SessionColumnView column={column()} cards={columns()[column()]} readerHostId={props.hostId} compact={false} />}
              </Each>
            </ScrollArea>
          }
        >
          <BoardChips
            chips={visible().map((column) => ({
              id: column,
              name: PHONE_NAMES[column],
              count: columns()[column].length,
              ...(CHIP_TONES[column] ? { tone: CHIP_TONES[column] } : {}),
              testID: `sessions-chip-${column}`,
            }))}
            selected={active()}
            onSelect={(id) => selected.set(id as SessionColumn)}
            testID="sessions-chips"
          />
          <SessionColumnView column={active()} cards={columns()[active()]} readerHostId={props.hostId} compact header={false} />
        </If>
      </If>
    </View>
  );
}
