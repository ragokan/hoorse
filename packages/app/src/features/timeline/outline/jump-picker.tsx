// "Jump to earlier prompt": search every prompt of the session and jump to one (`PromptJumpContents`): a 150 ms
// debounced search, the arrow keys and Enter. The rows are nsh's Command with the app's own search field, as the
// Command Center has it (searchable and filterable off): the list is virtualized and scrolls its highlighted row
// into view itself. A card on wide windows, a sheet on compact (`AdaptiveModalSheet`, through `Dialog`).
import { cleanup, computed, effect, keymap, signal, untracked, View } from "nsh";
import { Command, type CommandItem, type CommandRef } from "nsh/base";
import { isCompact, isNative, showMobileAgent } from "../../../app";
import { Button } from "../../../ui/controls/button";
import { Dialog } from "../../../ui/controls/dialog";
import { BareInput, editingTextEntry } from "../../../ui/controls/inline-input";
import { UiText } from "../../../ui/text";
import { useSheetHiddenBottom } from "../../../ui/mobile/bottom-sheet";
import { matchingPrompts, promptSnippet, type ChatPrompt, type ChatPromptIndex } from "./model";

export interface PromptJumpPickerProps {
  index: ChatPromptIndex | null;
  loading: boolean;
  failed: boolean;
  retry: () => void;
  jump: (messageID: string) => void;
  onClose: () => void;
}

function Note(props: { children: string }) {
  return (
    <UiText size="sm" color="foreground-muted">
      {props.children}
    </UiText>
  );
}

/** A row's text: the snippet around the query, drawn again as the query changes. */
function PromptRow(props: { prompt: ChatPrompt; query: () => string }) {
  return (
    <UiText size="base" numberOfLines={3} testID={`prompt-jump-${props.prompt.messageID}`}>
      {promptSnippet(props.prompt, props.query()) || "Attachment"}
    </UiText>
  );
}

const JUMP_PAD_ID = "__sheet-bottom-pad";

/** The prompt rows in NSH's Command, under the sheet's provider so the spacer knows the hidden bottom. */
function PromptJumpCommand(props: {
  rows: () => ChatPrompt[];
  query: () => string;
  loading: boolean;
  commandRef: (node: CommandRef | undefined) => void;
  onSelect: (messageID: string) => void;
  onHighlight: (messageID: string | null) => void;
}) {
  const hiddenBottom = useSheetHiddenBottom();
  const byID = computed(() => new Map(props.rows().map((prompt) => [prompt.messageID, prompt] as const)));
  const items = computed<CommandItem[]>(() => {
    const list: CommandItem[] = props.rows().map((prompt) => ({ id: prompt.messageID, label: prompt.text ?? prompt.preview }));
    // A trailing spacer row in the compact sheet: its panel is as tall as the largest snap point, so the part
    // below the visible bottom at a smaller detent is padded after the last prompt for the list to scroll into view.
    return hiddenBottom() > 0 && list.length > 0 ? [...list, { id: JUMP_PAD_ID, label: "", disabled: true }] : list;
  });
  return (
    <Command
      ref={(node) => props.commandRef(node)}
      items={items()}
      searchable={false}
      filterable={false}
      loading={props.loading}
      accessibilityLabel="Session prompts"
      testID="prompt-jump-results"
      class="min-h-0 flex-1"
      listClass="min-h-0 flex-1"
      itemClass="justify-center rounded-(--radius-small) px-3 focus:bg-surface2"
      empty={<Note>No matching prompts</Note>}
      renderItem={(entry) =>
        entry.id === JUMP_PAD_ID ? (
          <View testID="prompt-jump-bottom-pad" style={{ height: hiddenBottom() }} />
        ) : (
          <View class="min-h-11 justify-center">
            <If when={byID().get(entry.id)}>{(found) => <PromptRow prompt={found()} query={props.query} />}</If>
          </View>
        )
      }
      onSelect={(event) => props.onSelect(event.id)}
      onHighlightChange={(event) => props.onHighlight(event.highlighted)}
    />
  );
}

export function PromptJumpPicker(props: PromptJumpPickerProps) {
  const query = signal("");
  const debounced = signal("");
  const highlighted = signal<string | null>(null);
  let command: CommandRef | undefined;
  effect(() => {
    const value = query();
    const timer = setTimeout(() => debounced.set(value), 150);
    cleanup(() => clearTimeout(timer));
  });
  const rows = computed(() => matchingPrompts(props.index, debounced()));
  const choose = (messageID: string) => {
    // On compact the chat comes back over the drawer before it scrolls.
    if (isCompact()) showMobileAgent();
    props.jump(messageID);
    props.onClose();
  };
  // Up and Down move the highlight over the rows; the Command scrolls the highlighted row into view.
  const step = (by: number) => {
    const list = untracked(rows);
    if (!list.length) return;
    const at = list.findIndex((prompt) => prompt.messageID === untracked(highlighted));
    const next = Math.max(0, Math.min((at < 0 ? 0 : at) + by, list.length - 1));
    command?.highlight(list[next]!.messageID);
  };
  effect(() => {
    const off = keymap.bind(
      {
        down: () => step(1),
        up: () => step(-1),
        enter: () => {
          const id = untracked(highlighted);
          if (untracked(query) === untracked(debounced) && id) choose(id);
        },
      },
      { when: "always", overFocused: true, repeat: true },
    );
    cleanup(off);
  });
  return (
    <Dialog
      open
      onClose={props.onClose}
      title="Jump to earlier prompt"
      subtitle="Search all prompts in this session"
      maxWidth={640}
      height={560}
      scroll={false}
      flush
      keepsKeyboard
      testID="prompt-jump"
    >
      <View class="min-h-0 flex-1 gap-2 p-6">
        <BareInput
          {...editingTextEntry(isNative)}
          autoFocus
          accessibilityLabel="Search session prompts"
          placeholder="Search prompts…"
          class="rounded-(--radius-legacy-8) border border-border p-3"
          testID="prompt-jump-input"
          onChange={(event) => query.set(event.value)}
          onEscape={props.onClose}
        />
        <If when={props.loading}>
          <Note>Loading earlier prompts…</Note>
        </If>
        <If when={query() !== debounced()}>
          <Note>Searching…</Note>
        </If>
        <If when={props.failed}>
          <Button variant="outline" onPress={props.retry}>
            Could not load prompts · Retry
          </Button>
        </If>
        <PromptJumpCommand
          rows={rows}
          query={debounced}
          loading={props.loading}
          commandRef={(node) => (command = node)}
          onSelect={choose}
          onHighlight={(messageID) => highlighted.set(messageID)}
        />
      </View>
    </Dialog>
  );
}
