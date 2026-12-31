// The Command Center's rows: result content, session result content, folder result icon, subtitle with
// timestamp, and query-highlighted text. Heights come from list-metrics; content centers in them.
import { computed, Text, View, type JSX } from "nsh";
import { ResultMarkSlot } from "../../../app/layout/slots";
import { describeTimeAgo, nowMinute, projectColorName, projectIdentityKey, type ActivityState, type Core } from "../../../core";
import {
  FileIcon,
  Icon,
  Kbd,
  ProjectIcon,
  StatusRing,
  STATUS_GEOMETRY,
  UiText,
  cx,
  type ColorToken,
} from "../../../ui";
import { folderActivity, sessionRowActivity } from "../built-in";
import type { CommandCenterIcon } from "../logic/contributions";
import { highlightSegments } from "../logic/highlight";
import { COMMAND_CENTER_LINE_HEIGHT } from "../logic/list-metrics";
import {
  isCommandCenterResultDisabled,
  type CommandCenterFileResult,
  type CommandCenterFolderResult,
  type CommandCenterResult,
  type CommandCenterSessionIdResult,
  type CommandCenterSessionResult,
} from "../logic/results";

const LINE = COMMAND_CENTER_LINE_HEIGHT;
/** The icon slot: 16 wide, one single line (20) tall, so the icon centers on the title. */
const ICON_SLOT = "w-4 items-center justify-center";
const ICON_SLOT_STYLE = { height: LINE.singleLine };

/**
 * Text with the query's terms marked: marks are `surface3` spans in
 * `foreground`, a quiet tint.
 */
export function HighlightedText(props: {
  query: string;
  text: string;
  size?: "sm" | "base";
  color?: ColorToken;
  lineHeight?: number;
  numberOfLines?: number;
  style?: { minWidth?: number; maxWidth?: number; width?: number; textAlign?: "left" | "right"; marginLeft?: number };
  class?: string;
  testID?: string;
  /** History's matches tolerate typos; the palette's match the query's terms exactly. */
  typoTolerant?: boolean;
}) {
  const segments = () => highlightSegments(props.query, props.text, { typoTolerant: props.typoTolerant });
  return (
    <UiText
      size={props.size ?? "base"}
      color={props.color ?? "foreground"}
      numberOfLines={props.numberOfLines}
      class={props.class}
      style={props.style ?? (props.lineHeight ? { lineHeight: props.lineHeight } : undefined)}
      testID={props.testID}
    >
      <Each of={segments()} key={(segment) => `${segment.start}:${segment.marked}:${segment.text}`}>
        {(segment) => (
          <If when={segment().marked} else={segment().text}>
            <Text class="bg-surface3 text-foreground">{segment().text}</Text>
          </If>
        )}
      </Each>
    </UiText>
  );
}

const STATUS_DOT_OFFSET = -2;
const STATUS_ALERT_OFFSET = -3;
const RING_OFFSET = STATUS_DOT_OFFSET - (STATUS_GEOMETRY.ringFrame - STATUS_GEOMETRY.dot) / 2;

const DOT_COLOR: Partial<Record<ActivityState, string>> = {
  failed: "bg-status-dot-danger",
  usage_limited: "bg-status-dot-warning",
  attention: "bg-status-dot-success",
};

/**
 * StatusIcon: the row's art with its activity in the corner. Running
 * is the ring, failed / usage limited / attention an 8 pt dot with a 1 pt knockout border in the
 * row's backdrop (`surface0`, `surface1` while highlighted), needs input the 12 pt alert.
 */
export function StatusIcon(props: { bucket: ActivityState | null; size: number; children: JSX.Element }) {
  const dot = () => (props.bucket ? DOT_COLOR[props.bucket] : undefined);
  return (
    <View class="relative shrink-0 items-center justify-center" style={{ width: props.size, height: props.size }}>
      {props.children}
      <If when={props.bucket === "running"}>
        <View
          class="absolute"
          style={{ right: RING_OFFSET, bottom: RING_OFFSET }}
          role="progressbar"
          accessibilityLabel="Agent running"
          testID="command-center-status-running"
        >
          {/* The ring's frame knocks out in the row's backdrop; it follows the highlight below. */}
          <View class="rounded-(--radius-round) bg-surface0 group-focus:bg-surface1">
            <StatusRing />
          </View>
        </View>
      </If>
      <If when={dot()}>
        {(color) => (
          <View
            class={cx("absolute rounded-(--radius-round) border border-surface0 group-focus:border-surface1", color())}
            style={{ right: STATUS_DOT_OFFSET, bottom: STATUS_DOT_OFFSET, width: STATUS_GEOMETRY.dot, height: STATUS_GEOMETRY.dot }}
            testID={`command-center-status-${props.bucket}`}
          />
        )}
      </If>
      <If when={props.bucket === "needs_input"}>
        <View
          class="absolute items-center justify-center rounded-(--radius-round) bg-status-dot-warning"
          style={{ right: STATUS_ALERT_OFFSET, bottom: STATUS_ALERT_OFFSET, width: STATUS_GEOMETRY.alert, height: STATUS_GEOMETRY.alert }}
          testID="command-center-status-needs_input"
        >
          <Icon name="circle-alert" size={STATUS_GEOMETRY.alert} color="surface0" />
        </View>
      </If>
    </View>
  );
}

/** A contribution's icon: 16 pt, `foreground-muted` (getCommandCenterIcon). */
export function ContributionIcon(props: { icon: CommandCenterIcon; size?: number }) {
  const size = () => props.size ?? 16;
  const icon = props.icon;
  if (typeof icon === "function") return icon({ size: size() });
  return <Icon name={icon.name} size={size()} strokeWidth={icon.strokeWidth} color="foreground-muted" />;
}

/**
 * The subtitle line of a folder or session row (SubtitleWithTimestamp): the timestamp is its own
 * text so a long subtitle truncates without pushing the time out of view.
 */
function SubtitleWithTimestamp(props: { query: string; subtitle: string; activityAt: Date | null; testID: string }) {
  const timeAgo = () => (props.activityAt ? describeTimeAgo(props.activityAt, nowMinute()).label : "");
  return (
    <View class="min-w-0 flex-row">
      <HighlightedText
        query={props.query}
        text={props.subtitle}
        size="sm"
        color="foreground-muted"
        lineHeight={LINE.subtitle}
        numberOfLines={1}
        class="min-w-0 shrink"
        testID={props.testID}
      />
      <If when={timeAgo()}>
        <UiText
          size="sm"
          color="foreground-muted"
          numberOfLines={1}
          style={{ lineHeight: LINE.subtitle }}
          class="shrink-0"
          testID="command-center-result-timestamp"
        >
          {props.subtitle ? `\u00a0· ${timeAgo()}` : timeAgo()}
        </UiText>
      </If>
    </View>
  );
}

function TwoLineText(props: { query: string; title: string; subtitle: string; activityAt: Date | null; subtitleTestID: string; titleTestID?: string }) {
  return (
    <View class="min-w-0 flex-1">
      <HighlightedText
        query={props.query}
        text={props.title}
        lineHeight={LINE.title}
        numberOfLines={1}
        class="shrink"
        testID={props.titleTestID}
      />
      <SubtitleWithTimestamp query={props.query} subtitle={props.subtitle} activityAt={props.activityAt} testID={props.subtitleTestID} />
    </View>
  );
}

function SessionContent(props: { core: Core; result: CommandCenterSessionResult; query: string }) {
  const bucket = () => sessionRowActivity(props.core, props.result.node);
  return (
    <View class="flex-row items-center justify-between gap-3" testID={`command-center-session-${props.result.serverId}:${props.result.session.id}`}>
      <View class="min-w-0 flex-1 flex-row items-start gap-3">
        <View class={ICON_SLOT} style={ICON_SLOT_STYLE}>
          <ResultMarkSlot.Outlet host={props.core.host(props.result.serverId)} directory={props.result.session.location.directory} sessionId={props.result.session.id}>
            <StatusIcon bucket={bucket()} size={16}>
              <View role="image" accessibilityLabel="OpenCode">
                <Icon name="opencode" size={16} color="foreground-muted" />
              </View>
            </StatusIcon>
          </ResultMarkSlot.Outlet>
        </View>
        <TwoLineText
          query={props.query}
          title={props.result.title}
          subtitle={props.result.subtitle}
          activityAt={props.result.activityAt}
          subtitleTestID="command-center-session-subtitle"
        />
      </View>
    </View>
  );
}

/** A session a pasted ID names (SessionIdResultContent): the OpenCode mark, its title and its host's line. */
function SessionIdContent(props: { result: CommandCenterSessionIdResult }) {
  return (
    <View class="flex-row items-center justify-between gap-3" testID={`command-center-session-id-${props.result.serverId}:${props.result.session.id}`}>
      <View class="min-w-0 flex-1 flex-row items-start gap-3">
        <View class={ICON_SLOT} style={ICON_SLOT_STYLE}>
          <View role="image" accessibilityLabel="OpenCode">
            <Icon name="opencode" size={16} color="foreground-muted" />
          </View>
        </View>
        <TwoLineText
          query=""
          title={props.result.title}
          subtitle={props.result.subtitle}
          activityAt={props.result.activityAt}
          subtitleTestID="command-center-session-subtitle"
        />
      </View>
    </View>
  );
}

function FolderContent(props: { core: Core; result: CommandCenterFolderResult; query: string }) {
  const project = () => props.result.project;
  // The row's own memo (owned by the row): one settled pass per change, however often the row reads it.
  const bucket = computed(() => folderActivity(props.core.host(props.result.serverId), props.result.directory));
  return (
    <View
      class="flex-row items-center justify-between gap-3"
      testID={`command-center-folder-${props.result.id.slice("folder:".length)}`}
    >
      <View class="min-w-0 flex-1 flex-row items-start gap-3">
        <View class={ICON_SLOT} style={ICON_SLOT_STYLE}>
          <ResultMarkSlot.Outlet host={props.core.host(props.result.serverId)} directory={props.result.directory}>
            <StatusIcon bucket={bucket()} size={16}>
              <View accessibilityElementsHidden>
                <ProjectIcon
                  initial={project().name.charAt(0).toUpperCase()}
                  identityKey={projectIdentityKey(project().name)}
                  color={projectColorName(project().iconColor)}
                  iconDataUri={project().iconDataUri}
                  size={16}
                />
              </View>
            </StatusIcon>
          </ResultMarkSlot.Outlet>
        </View>
        <TwoLineText
          query={props.query}
          title={props.result.title}
          subtitle={props.result.subtitle}
          activityAt={props.result.activityAt}
          subtitleTestID="command-center-folder-subtitle"
        />
      </View>
    </View>
  );
}

function FileContent(props: { result: CommandCenterFileResult; query: string }) {
  return (
    <View class="flex-row items-center justify-between gap-3">
      <View class="min-w-0 flex-1 flex-row items-start gap-3">
        <View class={ICON_SLOT} style={ICON_SLOT_STYLE} testID="command-center-file-icon">
          <FileIcon fileName={props.result.title} size={16} />
        </View>
        <UiText
          size="base"
          numberOfLines={1}
          class="min-w-0 flex-1"
          style={{ lineHeight: LINE.singleLine }}
          testID="command-center-file-line"
        >
          <Each of={highlightSegments(props.query, props.result.title)} key={(s) => `${s.start}:${s.marked}`}>
            {(segment) => (
              <Text class={segment().marked ? "bg-surface3 text-foreground" : "text-foreground"}>{segment().text}</Text>
            )}
          </Each>
          <If when={props.result.subtitle}>
            <Text class="text-foreground-muted" testID="command-center-file-path">
              {" "}
              <Each of={highlightSegments(props.query, props.result.subtitle)} key={(s) => `${s.start}:${s.marked}`}>
                {(segment) => (
                  <If when={segment().marked} else={segment().text}>
                    <Text class="bg-surface3 text-foreground">{segment().text}</Text>
                  </If>
                )}
              </Each>
            </Text>
          </If>
        </UiText>
      </View>
    </View>
  );
}

function ActionContent(props: { result: Extract<CommandCenterResult, { kind: "contribution" }>; query: string }) {
  const presentation = () => props.result.contribution.presentation as Extract<
    CommandCenterResult & { kind: "contribution" },
    { kind: "contribution" }
  >["contribution"]["presentation"] & { kind: "action" };
  const disabled = () => isCommandCenterResultDisabled(props.result);
  return (
    <View class="flex-row items-center justify-between gap-3">
      <View class="min-w-0 flex-1 flex-row items-start gap-3">
        <If when={presentation().icon}>
          {(icon) => (
            <View class={ICON_SLOT} style={[ICON_SLOT_STYLE, disabled() ? { opacity: 0.5 } : undefined]} testID={`command-center-action-icon-${props.result.id}`}>
              <ContributionIcon icon={icon()} />
            </View>
          )}
        </If>
        <View class="min-w-0 flex-1">
          <HighlightedText
            query={props.query}
            text={presentation().title}
            lineHeight={LINE.title}
            numberOfLines={1}
            class={cx("shrink", disabled() && "opacity-50")}
          />
          <If when={presentation().subtitle}>
            {(subtitle) => (
              <HighlightedText
                query={props.query}
                text={subtitle()}
                size="sm"
                color="foreground-muted"
                lineHeight={LINE.subtitle}
                numberOfLines={1}
              />
            )}
          </If>
        </View>
      </View>
      {/* Kbd draws nothing without a hardware keyboard (iOS, Android). */}
      <If when={presentation().shortcutKeys}>
        {(chord) => <Kbd chord={chord()} class="shrink-0" />}
      </If>
    </View>
  );
}

function ChoiceContent(props: { result: Extract<CommandCenterResult, { kind: "contribution" }>; query: string }) {
  const presentation = () =>
    props.result.contribution.presentation as { kind: "choice"; path: readonly string[]; icon?: CommandCenterIcon; selected: boolean };
  const parts = () => presentation().path.map((text, index) => ({ text, index, last: index === presentation().path.length - 1 }));
  return (
    <View class="flex-row items-center justify-between gap-3">
      <View class="min-w-0 flex-1 flex-row items-start gap-3">
        <If when={presentation().icon}>
          {(icon) => (
            <View class={ICON_SLOT} style={ICON_SLOT_STYLE}>
              <ContributionIcon icon={icon()} />
            </View>
          )}
        </If>
        <View class="min-w-0 flex-1 flex-row items-center gap-1">
          <Each of={parts()} key={(part) => `${part.index}:${part.text}`}>
            {(part) => (
              <View class="shrink flex-row items-center gap-1">
                <If when={part().index > 0}>
                  <Icon name="chevron-right" size={13} strokeWidth={2} color="foreground-muted" />
                </If>
                <HighlightedText
                  query={props.query}
                  text={part().text}
                  color={part().last ? "foreground" : "foreground-muted"}
                  lineHeight={part().last ? LINE.title : LINE.singleLine}
                  numberOfLines={1}
                  class={part().last ? "shrink" : "shrink-0"}
                />
              </View>
            )}
          </Each>
        </View>
      </View>
      <If when={presentation().selected}>
        <View class={ICON_SLOT} style={ICON_SLOT_STYLE}>
          <Icon name="check" size={16} strokeWidth={2.2} color="foreground" />
        </View>
      </If>
    </View>
  );
}

/** One row's content at its list-metrics height (ResultRow + ResultContent). */
export function ResultContent(props: { core: Core; result: CommandCenterResult; query: string; height: number }) {
  const result = () => props.result;
  const testID = () => {
    const r = result();
    if (r.kind === "file") return `command-center-file-row-${r.filePath}`;
    if (r.kind === "contribution" && r.contribution.presentation.kind === "choice" && r.contribution.presentation.testId)
      return r.contribution.presentation.testId;
    return `command-center-result-${r.id}`;
  };
  return (
    <View class="w-full justify-center" style={{ height: props.height }} testID={testID()}>
      {(() => {
        const r = result();
        if (r.kind === "file") return <FileContent result={r} query={props.query} />;
        if (r.kind === "session") return <SessionContent core={props.core} result={r} query={props.query} />;
        if (r.kind === "session-id") return <SessionIdContent result={r} />;
        if (r.kind === "folder") return <FolderContent core={props.core} result={r} query={props.query} />;
        if (r.contribution.presentation.kind === "action") return <ActionContent result={r} query={props.query} />;
        return <ChoiceContent result={r} query={props.query} />;
      })()}
    </View>
  );
}
