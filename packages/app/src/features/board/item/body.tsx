// The item page's text: the issue or pull request's Markdown description and its comments, drawn by the shared Markdown renderer
// at the content size, with initials for authors (no network images, PLAN §1.13) and a link to the comments GitHub holds back.
import { List, View, type JSX } from "nsh";
import type { BoardComment, BoardItem, BoardItemDetail } from "@hoorse/protocol/board";
import { describeTimeAgo, nowMinute } from "../../../core";
import { Icon, Pressable, UiText, cx } from "../../../ui";
import { openRepositoryUrl } from "../../work/actions";
import { Markdown } from "../../timeline";
import { diffWords, initial, kindWord, shortDate, stateWord, whoLine } from "./format";

/** An author's mark: an 18 pt square with the login's first letter, or the bot glyph. */
export function Avatar(props: { login: string; bot?: boolean; size?: number; testID?: string }): JSX.Element {
  const size = () => props.size ?? 18;
  return (
    <View
      class="shrink-0 items-center justify-center rounded-(--radius-small) bg-surface3"
      style={{ width: size(), height: size() }}
      accessibilityLabel={props.login}
      testID={props.testID}
    >
      <If when={props.bot} else={<UiText size="xs" weight="medium" color="foreground-secondary">{initial(props.login)}</UiText>}>
        <Icon name="bot" size={12} color="foreground-secondary" />
      </If>
    </View>
  );
}

/** A section's title row: a muted glyph, the label (medium) and a count. */
export function SectionTitle(props: { label: string; count?: number; icon?: "message-square"; testID?: string }): JSX.Element {
  return (
    <View class="flex-row items-center gap-[8px]" testID={props.testID}>
      <If when={props.icon}>{(name) => <Icon name={name()} size={13} color="foreground-muted" />}</If>
      <UiText size="xs" weight="medium" color="foreground-secondary">
        {props.label}
      </UiText>
      <If when={props.count !== undefined}>
        <UiText size="xs" color="foreground-muted" style={{ fontVariant: ["tabular-nums"] }}>
          {String(props.count)}
        </UiText>
      </If>
    </View>
  );
}

/** A quiet text link: underlined muted words that open a URL on GitHub. */
function GithubLink(props: { url: string; label: string; testID: string }): JSX.Element {
  return (
    <Pressable focusRing="inside" accessibilityLabel={props.label} testID={props.testID} onPress={() => openRepositoryUrl(props.url)} class="self-start py-[6px]">
      <View class="flex-row items-center gap-[4px]">
        <UiText size="sm" color="foreground-secondary" style={{ textDecorationLine: "underline", textUnderlineOffset: 3 }}>
          {props.label}
        </UiText>
        <Icon name="external-link" size={11} color="foreground-secondary" />
      </View>
    </Pressable>
  );
}

/** The description: the Markdown text, or a muted line for none; a cut one points at GitHub for the rest. */
export function Description(props: { item: BoardItemDetail }): JSX.Element {
  const text = () => props.item.body.trim();
  return (
    <View class="flex-col gap-[6px]" testID="board-item-body">
      <If when={text()} else={<UiText size="sm" color="foreground-muted">No description provided.</UiText>}>
        {(value) => <Markdown text={value()} selectable testID="board-item-markdown" />}
      </If>
      <If when={props.item.bodyClipped}>
        <GithubLink url={props.item.url} label="The description is cut here. Read the rest on GitHub" testID="board-item-body-clipped" />
      </If>
    </View>
  );
}

/** One comment: the author's mark, name and date, then the Markdown text. */
function CommentRow(props: { comment: BoardComment }): JSX.Element {
  const comment = () => props.comment;
  return (
    <View class="flex-row gap-[10px] pb-[12px]" testID="board-comment">
      <Avatar login={comment().author} bot={comment().bot} size={26} />
      <View class="min-w-0 flex-1 flex-col gap-[2px]">
        <View class="flex-row items-baseline gap-[6px]">
          <UiText size="sm" weight="medium" color="foreground-secondary" numberOfLines={1} class="shrink">
            {comment().author}
          </UiText>
          <UiText size="xs" color="foreground-muted" numberOfLines={1} class="shrink-0">
            {shortDate(comment().created)}
          </UiText>
        </View>
        <Markdown text={comment().body} selectable />
      </View>
    </View>
  );
}

/**
 * The comments GitHub gave (the newest 30, oldest first) in a virtualized list under the page's scroller, with the count and a
 * link to the ones before them.
 */
export function Comments(props: { item: BoardItemDetail; class?: string }): JSX.Element {
  const earlier = () => Math.max(0, props.item.comments - props.item.thread.length);
  return (
    <If when={props.item.thread.length > 0 || props.item.comments > 0}>
      <View class={cx("flex-col", props.class)} testID="board-item-comments">
        <List
          viewport="parent"
          each={props.item.thread}
          keyExtractor={(comment) => comment.url}
          estimatedItemSize={72}
          header={
            <View class="flex-col gap-[6px] pb-[10px]">
              <SectionTitle label="Comments" count={Math.max(props.item.comments, props.item.thread.length)} icon="message-square" />
              <If when={earlier() > 0}>
                <GithubLink
                  url={props.item.url}
                  label={`${earlier()} earlier ${earlier() === 1 ? "comment" : "comments"} on GitHub`}
                  testID="board-item-earlier-comments"
                />
              </If>
            </View>
          }
        >
          {(comment) => <CommentRow comment={comment()} />}
        </List>
      </View>
    </If>
  );
}

/** The kind glyph of an item in its state's colour: open green, merged purple, closed and draft muted. */
export function KindGlyph(props: { item: Pick<BoardItem, "kind" | "state">; size?: number }): JSX.Element {
  const color = () => (props.item.state === "open" ? "status-dot-success" : props.item.state === "merged" ? "status-merged" : "foreground-muted");
  const name = () => (props.item.kind === "issue" ? (props.item.state === "closed" ? "circle-check" : "circle-dot") : props.item.state === "merged" ? "git-branch" : "git-pull-request");
  return <Icon name={name()} size={props.size ?? 14} color={color()} />;
}

const LABELS_SHOWN = 3;

/** A label: a quiet chip with its name (colour is for status only, so labels carry none). */
function LabelChip(props: { name: string }): JSX.Element {
  return (
    <View class="min-h-[20px] justify-center rounded-(--radius-control) bg-surface2 px-[7px]">
      <UiText size="xs" color="foreground-secondary" numberOfLines={1}>
        {props.name}
      </UiText>
    </View>
  );
}

/** "updated 1h ago", or "merged 2d ago" / "closed 3d ago" for a finished one. */
function whenWords(item: Pick<BoardItem, "state" | "updated" | "closed">): string {
  const done = (item.state === "merged" || item.state === "closed") && item.closed !== undefined;
  return `${done ? stateWord(item.state).toLowerCase() : "updated"} ${describeTimeAgo(done ? item.closed! : item.updated, nowMinute()).label}`;
}

/**
 * The page's title and what sits under it. Wide: the title with its number, then the state, who has it, its labels, its project and
 * when it changed. Compact (the sheet): the kind glyph before the title, then "#702 · repository · +A −R".
 */
export function Headline(props: { item: BoardItemDetail; login: string | null; compact?: boolean }): JSX.Element {
  const item = () => props.item;
  const who = () => whoLine(item(), props.login);
  const diff = () => diffWords(item());
  const repoName = () => item().repo.slice(item().repo.lastIndexOf("/") + 1);
  return (
    <View class="flex-col gap-[8px]" testID="board-item-headline">
      <View class="flex-row items-start gap-[10px]">
        <If when={props.compact}>
          <View class="mt-[3px]">
            <KindGlyph item={item()} size={20} />
          </View>
        </If>
        <View class="min-w-0 flex-1 flex-col gap-[4px]">
          <View class="flex-row flex-wrap items-baseline gap-x-[8px]">
            <UiText size={props.compact ? "lg" : "2xl"} weight="semibold" tracking="tight" selectable class="min-w-0 shrink" testID="board-item-title">
              {item().title}
            </UiText>
            <If when={!props.compact}>
              <UiText size="2xl" weight="book" color="foreground-muted" testID="board-item-number">
                {`#${item().number}`}
              </UiText>
            </If>
          </View>
          <If when={props.compact}>
            <UiText size="sm" color="foreground-muted" numberOfLines={1} testID="board-item-subtitle">
              {[`#${item().number}`, repoName(), diff() ? `${diff()!.added} ${diff()!.removed}` : ""].filter(Boolean).join(" · ")}
            </UiText>
          </If>
        </View>
      </View>
      <If when={!props.compact}>
        <View class="flex-row flex-wrap items-center gap-x-[10px] gap-y-[6px]" testID="board-item-meta">
          <View class="flex-row items-center gap-[5px]">
            <KindGlyph item={item()} size={13} />
            <UiText size="sm" color="foreground-secondary" testID="board-item-state">
              {stateWord(item().state)}
            </UiText>
          </View>
          <If when={who()}>
            {(line) => (
              <View class="flex-row items-center gap-[6px]">
                <Avatar login={line().who} />
                <UiText size="sm" color="foreground-muted">
                  {line().text}
                </UiText>
              </View>
            )}
          </If>
          <Each of={item().labels.slice(0, LABELS_SHOWN)} key={(name) => name}>
            {(name) => <LabelChip name={name()} />}
          </Each>
          <If when={item().projects[0]?.title}>
            {(title) => (
              <UiText size="sm" color="foreground-muted" numberOfLines={1}>
                {title()}
              </UiText>
            )}
          </If>
          <UiText size="sm" color="foreground-muted">
            {whenWords(item())}
          </UiText>
        </View>
      </If>
    </View>
  );
}

/** The wide page's subtitle under the crumb: "rendair-ai/rendair-next-v1 · Issue". */
export function subtitleOf(item: Pick<BoardItem, "repo" | "kind">): string {
  return `${item.repo} · ${kindWord(item.kind)}`;
}
