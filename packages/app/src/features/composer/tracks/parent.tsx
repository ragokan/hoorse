// The way back from a subagent to the agent that started it: the pill body with pl 8.4 and gap 6, a 14 pt
// chevron-left muted / foreground hovered, the parent's status mark, its title max 240, "Back to …".
// A press from a panel session opens the parent in the side panel, or its route when it is the
// route's own session (through the shell's `openSessionInSidePanel`);
// from a full-screen child it navigates to the parent's route.
import { batch, signal, View } from "nsh";
import { navigate, openSessionInSidePanel, setSidePanelFocus, setSidePanelSheetOpen, usePaneFocus } from "../../../app";
import type { HostStore } from "../../../core";
import { sessionActivity, sessionTitle } from "../../../core";
import { cx, Icon, UiText } from "../../../ui";
import { ComposerTrackMark, PILL_CLASS, PILL_HIT_SLOP, type TrackBucket } from "./bar";

export function parentBucket(host: HostStore, id: string): TrackBucket | null {
  const session = host.session(id);
  if (!session || !host.connected()) return null;
  const sources = host.statusSources(id);
  return sessionActivity({
    session,
    nested: Boolean(session.parentID),
    status: sources.status,
    permissions: sources.permissions,
    forms: sources.forms,
    questionAudience: sources.questionAudience,
    usageLimit: sources.usageLimit,
  });
}

export function ParentAgentPill(props: { host: HostStore; hostId: string; parentId: string }) {
  const hovered = signal(false);
  const pane = usePaneFocus();
  const parent = () => props.host.session(props.parentId) ?? props.host.archivedSessions()?.find((entry) => entry.id === props.parentId);
  const label = () => {
    const info = parent();
    return info ? sessionTitle(info) : "Back to parent";
  };
  return (
    <View
      role="button"
      class={cx(PILL_CLASS, "min-w-0 shrink gap-1.5 pl-[8.4px] active:bg-surface2", hovered() && "bg-surface2")}
      accessibilityLabel={`Back to ${label()}`}
      hitSlop={{ top: PILL_HIT_SLOP(), bottom: PILL_HIT_SLOP() }}
      testID="composer-parent-agent-pill"
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={() =>
        // use-parent-agent.ts `open`: from a full-screen child the pill navigates to the parent;
        // from a panel session it opens the parent in the panel (or its route when it is the
        // route's own session, through openSessionInSidePanel).
        pane.pane === "panel"
          ? openSessionInSidePanel({ hostId: props.hostId, sessionId: props.parentId })
          : (() => {
              // use-parent-agent.ts navigate branch: the parent's panel focus returns to chat and
              // its sheet goes down first; an archived parent opens read-only (archived: true),
              // as every other open path does, not into the archive exit.
              const info = parent();
              const archivedParent = !props.host.session(props.parentId) && !!info;
              if (info)
                batch(() => {
                  const scope = { hostId: props.hostId, folder: info.location.directory, sessionId: props.parentId };
                  setSidePanelFocus(scope, "chat");
                  setSidePanelSheetOpen(scope, false);
                });
              navigate({
                kind: "session",
                hostId: props.hostId,
                sessionId: props.parentId,
                ...(archivedParent ? { archived: true } : {}),
              });
            })()
      }
    >
      <Icon name="chevron-left" size={14} color={hovered() ? "foreground" : "foreground-muted"} />
      <ComposerTrackMark bucket={parentBucket(props.host, props.parentId)} />
      <UiText size="sm" color={hovered() ? "foreground" : "foreground-secondary"} numberOfLines={1} class="shrink" style={{ maxWidth: 240 }}>
        {label()}
      </UiText>
    </View>
  );
}
