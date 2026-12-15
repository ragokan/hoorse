// The session details card beside a hovered row (components/workspace-hover-card.tsx over
// components/ui/hover-card.tsx): the title, the branch's diff totals, the host, the
// branch and the folder; the branch and the folder copy on press. It opens as the pointer comes
// onto the row, stays while the pointer crosses onto it, closes 100 ms after it leaves both, and
// stays closed while `disabled` (the row's menus are open, or it is being renamed). ui's HoverCard
// fades it in and out over 80 ms (hover-card.tsx FadeIn/FadeOut). It is a card that does not watch presses
// (`watchesPresses={false}`): on a desktop window a right click outside an overlay that does only closes it, even on
// the card's own row, so the row's menu took a second right click whenever the pointer had rested on the row.
// There is no card in the compact layout (workspace-hover-card.tsx returns the row) nor on iOS and Android
// (components/ui/hover-card.tsx: `if (!isWeb) return children`): NSH's HoverCard opens on a press of its
// trigger on a touch screen, and that press is the row's (a tap on the title must open the session).
import { Clipboard, signal, View, type JSX } from "nsh";
import { isCompact, isNative } from "../../../app";
import { shortenPath, type SessionNode } from "../../../core";
import { HoverCard, Icon, toast, UiText, type IconName } from "../../../ui";
import { sessionRowKey } from "../logic";
import { onRecycle, useSidebar } from "../state";
import { DiffStat } from "./marks";

/** CopyableInfoRow: how long the check mark stays after a copy. */
const COPIED_MS = 2000;

export function SessionHoverCard(props: { node: SessionNode; disabled: boolean; trigger: JSX.Element }) {
  const open = signal(false);
  onRecycle(
    () => sessionRowKey(props.node),
    () => open.set(false),
  );
  // A right-side card sits flush with the row's top (anchor.ts: alignSides off); 260 pt wide.
  return (
    <If when={!isNative && !isCompact()} else={props.trigger}>
    <HoverCard
      open={open()}
      onOpenChange={(next) => open.set(next)}
      disabled={props.disabled}
      watchesPresses={false}
      placement="right"
      align="start"
      offset={4}
      class="pt-2 w-[260px]"
      trigger={props.trigger}
    >
      <View role="menu" accessibilityLabel="Session details" testID="workspace-hover-card">
        <SessionHoverCardContent node={props.node} />
      </View>
    </HoverCard>
    </If>
  );
}

function SessionHoverCardContent(props: { node: SessionNode }) {
  const state = useSidebar();
  const directory = () => props.node.session.location.directory;
  // Made each time the card opens (useHistorySessionFields(node, true, true)): branch and diff.
  const branch = () => state.branch(props.node.serverId, directory(), props.node.session.projectID);
  const diffStat = () => state.diffStat(props.node.serverId, directory());
  const hostLabel = () => state.core.host(props.node.serverId)?.name() || props.node.serverId;
  return (
    <>
      <View class="flex-row items-center gap-2 px-3 pb-2">
        <UiText size="base" class="min-w-0 flex-1" testID="hover-card-workspace-name">
          {props.node.session.title ?? ""}
        </UiText>
      </View>
      <If when={diffStat()}>
        {(stat) => (
          <View class="flex-row items-center gap-1.5 px-3 pb-2">
            <Icon name="file-diff" size={12} color="foreground-muted" />
            <DiffStat additions={stat().additions} deletions={stat().deletions} />
          </View>
        )}
      </If>
      <View class="flex-row items-center gap-1.5 px-3 pb-2">
        <Icon name="server" size={12} color="foreground-muted" />
        <UiText size="sm" color="foreground-muted" numberOfLines={1} class="min-w-0 flex-1" testID="hover-card-workspace-host">
          {hostLabel()}
        </UiText>
      </View>
      <If when={branch()}>
        {(name) => (
          <CopyableInfoRow
            icon="git-branch"
            value={name()}
            copyValue={name()}
            copyLabel="Copy branch name"
            testID="hover-card-workspace-branch"
          />
        )}
      </If>
      <If when={directory()}>
        {(path) => (
          <CopyableInfoRow
            icon="folder"
            value={shortenPath(path())}
            copyValue={path()}
            copyLabel="Copy path"
            testID="hover-card-workspace-cwd"
          />
        )}
      </If>
    </>
  );
}

/** A detail that copies itself: the copy glyph while hovered, a check for 2 s after a copy. */
function CopyableInfoRow(props: { icon: IconName; value: string; copyValue: string; copyLabel: string; testID: string }) {
  const hovered = signal(false);
  const copied = signal(false);
  let timer = 0;
  const copy = async () => {
    copied.set(false);
    try {
      await Clipboard.writeText(props.copyValue);
    } catch {
      toast.error("Copy failed");
      return;
    }
    copied.set(true);
    toast.copied();
    clearTimeout(timer);
    timer = setTimeout(() => copied.set(false), COPIED_MS);
  };
  const lit = () => copied() || hovered();
  return (
    <View
      role="button"
      accessibilityLabel={props.copyLabel}
      hitSlop={4}
      class="flex-row items-center gap-1.5 px-3 pb-2"
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={() => void copy()}
    >
      <Icon
        name={copied() ? "check" : hovered() ? "copy" : props.icon}
        size={12}
        color={lit() ? "foreground" : "foreground-muted"}
      />
      <UiText
        size="sm"
        color={lit() ? "foreground" : "foreground-muted"}
        numberOfLines={1}
        class="min-w-0 flex-1"
        testID={props.testID}
      >
        {props.value}
      </UiText>
    </View>
  );
}