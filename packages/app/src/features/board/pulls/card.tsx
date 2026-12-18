// A pipeline mini-card (mockup 06's pc): kind glyph, #n, the checks dot and the author's avatar; the title on two lines
// (book); one note line by stage (pulls/model.ts `pullNote`). Press opens the item.
import { View, type JSX } from "nsh";
import type { BoardPipelinePull } from "@hoorse/protocol/board";
import { nowMinute } from "../../../core";
import { cx, Icon, Pressable, StatusDot, StatusRing, UiText } from "../../../ui";
import { BoardAvatar, isViewer } from "../avatar";
import { TABULAR } from "../project/tab";
import { pullNote } from "./model";

function ChecksDot(props: { pull: BoardPipelinePull }): JSX.Element {
  const state = () => props.pull.item.checks?.state;
  return (
    <If when={state()}>
      {(value) => (
        <If when={value() !== "pending"} else={<StatusRing />}>
          <StatusDot color={value() === "pass" ? "status-dot-success" : "status-dot-danger"} size={6} />
        </If>
      )}
    </If>
  );
}

export function PullCard(props: { pull: BoardPipelinePull; login: string | null; compact: boolean; onOpen: (ref: string) => void }): JSX.Element {
  const item = () => props.pull.item;
  const draft = () => item().state === "draft";
  const note = () => pullNote(props.pull, nowMinute());
  // Your own mark is left out, as on Project cards.
  const other = () => {
    const author = item().author;
    return author && !isViewer(author, props.login) ? author : undefined;
  };
  return (
    <Pressable
      role="button"
      accessibilityLabel={`#${item().number} ${item().title}`}
      testID={`pulls-card-${item().ref}`}
      focusRing="inside"
      class={cx(
        "flex-col gap-1 rounded-(--radius-container) border border-border-over-page bg-surface1 hover:bg-surface2 active:bg-surface2",
        props.compact ? "min-h-[44px] px-3.5 py-3" : "px-2.5 py-2",
      )}
      onPress={() => props.onOpen(item().ref)}
    >
      <View class="min-h-[16px] flex-row items-center gap-[6px]">
        <Icon
          name={draft() ? "git-pull-request-draft" : "git-pull-request"}
          size={13}
          color={draft() ? "foreground-muted" : "status-dot-success"}
        />
        <UiText size="xs" color="foreground-muted" style={TABULAR} numberOfLines={1}>
          {`#${item().number}`}
        </UiText>
        <ChecksDot pull={props.pull} />
        <View class="min-w-0 flex-1" />
        <If when={other()}>
          {(login) => <BoardAvatar login={login()} size={16} small testID={`pulls-avatar-${item().number}`} />}
        </If>
      </View>
      <UiText
        size={props.compact ? "base" : "sm"}
        leading={props.compact ? "base" : "sm"}
        weight="book"
        color="foreground"
        numberOfLines={2}
      >
        {item().title}
      </UiText>
      <If when={note()}>
        {(value) => (
          <UiText
            size="xs"
            color={value().tone === "danger" ? "status-danger-text" : "foreground-muted"}
            numberOfLines={1}
            testID={`pulls-note-${item().number}`}
          >
            {value().text}
          </UiText>
        )}
      </If>
    </Pressable>
  );
}