// Side chats: forks of the session shown as tabs in its folder's side panel. A subagent, or the way back to
// a parent, opens in the panel through the same slot; each tab shows the session's title, the OpenCode glyph
// and the marks.
//
// Core forks, names and lists them (`HostStore.openSideChat`, `sideChats`, `closeSideChat`); the side chat's
// own stream hides the history it inherited (`sideChatCreatedAt`). The panel scope is the
// session's (`{ hostId, folder, sessionId }`): each session's panel holds only its own tabs, and
// the sync below still drops tabs the owner's list no longer holds (archived elsewhere).
import { cleanup, Clipboard, computed, effect, type JSX, signal, untracked, View } from "nsh";
import {
  addSidePanelTabs,
  appActivelyVisible,
  appDataActive,
  closeSidePanelTabs,
  isCompact,
  openInSidePanel,
  registerAction,
  registerPanelTabKind,
  route,
  runSessionAction,
  scopeKey,
  SESSION_TAB_KIND,
  sessionActionState,
  sidePanel,
  sidePanelFocus,
  type ActionContext,
  type SessionTabTarget,
  type SidePanelScope,
} from "../../app";
import { type Core, type HostStore, type MessageInfo, SIDE_CHAT_TITLE, useCore } from "../../core";
import type { ChatStreamSnapshot } from "../../core/model/rows";
import { Button, confirmDialog, IconButton, toast, TOOLTIP_DELAY, UiText } from "../../ui";
import { draftForAttachment } from "../composer/draft";
import { inspectionArchiveQuestion, type ArchiveInspectionLike } from "../history/logic/archive-question";
import { SessionView } from "./SessionScreen";
import { sessionTabStatus, sideChatUnread } from "./tab-presentation";

export const SIDE_CHAT_KIND = "side-chat";
const SIDE_CHAT_ACTION = "session.side-chat";

/** A side chat's tab: the fork, on its host, listed by `ownerSessionID`'s annotation. */
export interface SideChatTarget {
  kind: typeof SIDE_CHAT_KIND;
  [field: string]: unknown;
  hostId: string;
  sessionID: string;
  ownerSessionID: string;
}

export function sideChatTarget(hostId: string, ownerSessionID: string, sessionID: string): SideChatTarget {
  return { kind: SIDE_CHAT_KIND, hostId, sessionID, ownerSessionID };
}

// The tab kinds' title and marks read the session's record; a tab kind sees only its target, so the session
// and folder screens hand it the Core they render with.
const tabCore = signal<Core | null>(null);

/** Hands the tab kinds the Core the screen renders with. Call in a screen's body. */
export function provideTabCore(core: Core): void {
  if (untracked(tabCore) !== core) tabCore.set(core);
}

/** `sessionHasFirstResponse`: metadata, reasoning and tools do not make the first Side chat fork available. */
export function hasFirstResponse(messages: readonly MessageInfo[]): boolean {
  return messages.some(
    (message) => message.type === "assistant" && message.content.some((part) => part.type === "text" && part.text.trim().length > 0),
  );
}

/** `clientArchiveQuestion` for one session: asks when work stops or subagents go with it. */
export async function confirmSessionArchive(sessionID: string, inspection: ArchiveInspectionLike | undefined): Promise<boolean> {
  const question = inspectionArchiveQuestion([sessionID], inspection);
  return question ? confirmDialog(question) : true;
}

/** The side chat tab kind (panel.tsx's `side-chat` case). Returns its remover. */
export function registerSideChatTabKind(): () => void {
  return registerPanelTabKind<SideChatTarget>({
    kind: SIDE_CHAT_KIND,
    // `showHiddenCharacters(info?.title || "Untitled session")`; the fork's title is "Side chat" until renamed.
    title: (target) => tabCore()?.host(target.hostId)?.session(target.sessionID)?.title || SIDE_CHAT_TITLE,
    icon: () => "opencode",
    resourceKey: (target) => target.sessionID,
    unread: (target) => {
      const host = tabCore()?.host(target.hostId);
      return !!host && sideChatUnread(host, target.sessionID);
    },
    status: (target) => {
      const host = tabCore()?.host(target.hostId);
      return host ? sessionTabStatus(host, target.sessionID) : null;
    },
    // The owner's annotation lists its side chats; its screen adds their tabs again (`SyncedSideChats`).
    persist: false,
    focusOnOpen: true,
    // frame.tsx `closeTab`: closing the tab archives the side chat and drops it from the list.
    beforeClose: async ({ target }) => {
      const host = untracked(tabCore)?.host(target.hostId);
      if (!host) throw new Error("The session folder is not available.");
      if (!host.connected()) throw new Error("This host is currently read only.");
      return host.closeSideChat(target.ownerSessionID, target.sessionID, (inspection) => confirmSessionArchive(target.sessionID, inspection));
    },
    render: (props) => (
      <SideChatPanel scope={props.scope} target={props.target} parentSessionId={untracked(() => props.target().ownerSessionID)} active={props.active} />
    ),
  });
}

/**
 * The session tab kind (panel.tsx's `session` case, frame.tsx `Session: SideChat`): a subagent, or the way back to
 * a parent, shown by the Side chat's panel. Its parent is the route's session (panel.tsx `parentSessionID`), none
 * when the session works in another folder (`independent`). Kept across launches; it closes without asking
 * (panel.tsx `closePanelTab`). No unread mark (the source's `hasUnreadCompletion` is the Side chat's). Returns its
 * remover.
 */
export function registerSessionTabKind(): () => void {
  return registerPanelTabKind<SessionTabTarget>({
    kind: SESSION_TAB_KIND,
    // `showHiddenCharacters(info?.title || "Untitled session")`.
    title: (target) => tabCore()?.host(target.hostId)?.session(target.sessionID)?.title || "Untitled session",
    icon: () => "opencode",
    resourceKey: (target) => target.sessionID,
    persist: true,
    status: (target) => {
      const host = tabCore()?.host(target.hostId);
      return host ? sessionTabStatus(host, target.sessionID) : null;
    },
    render: (props) => {
      const target = untracked(props.target);
      const current = untracked(route);
      const parent = !target.independent && current.kind === "session" && current.hostId === target.hostId ? current.sessionId : null;
      return <SideChatPanel scope={props.scope} target={props.target} parentSessionId={parent} active={props.active} />;
    },
  });
}

/** `createSideChatSlot` and `SideChatContent`: a Side chat's or a session tab's chat, read while its tab shows. */
function SideChatPanel(props: {
  scope: SidePanelScope;
  target: () => { hostId: string; sessionID: string };
  /** `parentSessionID`: the session the panel's chat belongs to; null for a session of another folder. */
  parentSessionId: string | null;
  active: () => boolean;
}) {
  const core = useCore();
  provideTabCore(core);
  const hostId = untracked(() => props.target().hostId);
  const host = core.host(hostId);
  return (
    <If
      when={host}
      else={
        <UiText size="base" color="destructive-text" class="p-4" testID="side-chat-unavailable">
          Host is unavailable
        </UiText>
      }
    >
      {(store) => (
        <Each of={[props.target().sessionID]} key={(id) => id}>
          {(id) => {
            const sessionId = untracked(id);
            return (
              <>
                <SideChatRead host={store()} sessionId={sessionId} active={props.active} />
                <SessionView
                  host={store()}
                  hostId={hostId}
                  sessionId={sessionId}
                  panel={{ scope: props.scope, parentSessionId: props.parentSessionId, active: props.active }}
                />
              </>
            );
          }}
        </Each>
      )}
    </If>
  );
}

/**
 * `SideChatRead`: while the side chat shows and the user works in the app, its completion is acknowledged
 * (only the completion watermark: not its parent, not a manual unread mark).
 */
function SideChatRead(props: { host: HostStore; sessionId: string; active: () => boolean }): JSX.Element {
  let viewing: number | undefined;
  effect(() => {
    const info = props.host.session(props.sessionId);
    const idle = info?.time.idle ?? 0;
    if (!props.active() || !props.host.connected() || !appActivelyVisible() || !info || idle <= (info.time.viewed ?? 0)) return;
    if (viewing === idle) return;
    viewing = idle;
    untracked(() =>
      props.host.api.view(props.sessionId, idle).catch((error: unknown) => {
        viewing = undefined;
        console.warn("Could not acknowledge the visible Side chat", error);
      }),
    );
  });
  return <></>;
}

export interface SessionSideChatsProps {
  host: HostStore;
  hostId: string;
  sessionId: string;
  /** The session's live folder: its side panel. */
  scope: () => SidePanelScope | null;
  /** The session takes writes (`writable`). */
  writable: () => boolean;
  archived: () => boolean;
  messages: () => readonly MessageInfo[];
}

/**
 * The session screen's side chats (frame.tsx): keeps the panel's side-chat tabs to the session's list
 * (`SyncedSideChats`), registers `session.side-chat` and returns the header's New Side chat state. Call in
 * the main session view's body.
 */
export function sessionSideChats(props: SessionSideChatsProps) {
  provideTabCore(useCore());
  const ref = { hostId: props.hostId, sessionId: props.sessionId };
  const pending = () => sessionActionState(ref).pending;
  // Once per change of the answer, not per streamed delta (messages change with each).
  const firstResponse = computed(() => hasFirstResponse(props.messages()));

  // `SyncedSideChats`: the annotation's list is the tabs' source of truth.
  effect(() => {
    const scope = props.scope();
    if (!scope || !appDataActive()) return;
    const state = props.host.sideChats(props.sessionId);
    if (state.phase === "error") {
      untracked(() => toast.error("Open Side chats could not be loaded."));
      return;
    }
    if (state.phase !== "ready") return;
    const ids = state.data.sessionIDs;
    untracked(() => {
      const stale = sidePanel(scope)
        .tabs.filter((tab) => {
          const target = tab.target as Partial<SideChatTarget>;
          if (target.kind !== SIDE_CHAT_KIND) return false;
          return target.hostId !== props.hostId || target.ownerSessionID !== props.sessionId || !ids.includes(target.sessionID ?? "");
        })
        .map((tab) => tab.id);
      if (stale.length) closeSidePanelTabs(scope, stale);
      addSidePanelTabs(
        scope,
        ids.map((id) => sideChatTarget(props.hostId, props.sessionId, id)),
      );
    });
  });

  /** Why a Side chat cannot start at all (scope, writable, an action running), before first-response. */
  const baseReason = (): string | null => {
    if (!props.scope()) return "Session folder is unavailable";
    if (!props.writable()) return "This session is read only";
    const action = pending();
    if (action) return `${action}…`;
    return null;
  };

  /**
   * `sideChatReason` (frame.tsx): why New Side chat from this session is unavailable, or null —
   * the header button's and the panel menu's reason, both route-based. The action's own gating
   * (below) follows the fork target instead, as the frame handler and palette do.
   */
  const reason = (): string | null =>
    baseReason() ?? (!firstResponse() ? "Available after the first response" : null);

  /** The focused panel session tab's first response, for the action's gating (`newSideChat` checks the target). */
  const panelTargetReady = (): boolean => {
    const scope = props.scope();
    if (!scope || sidePanelFocus(scope) !== "panel") return firstResponse();
    const panel = sidePanel(scope);
    const target = panel.tabs.find((tab) => tab.id === panel.activeTabId)?.target as
      | Partial<SessionTabTarget>
      | undefined;
    if (target?.kind !== SESSION_TAB_KIND || !target.sessionID) return firstResponse();
    const timeline = props.host.timeline(target.sessionID);
    if (timeline) return hasFirstResponse(timeline.messages());
    return !!props.host.session(target.sessionID)?.time.idle;
  };

  /** `newSideChat`: forks `parentSessionID` (the session by default) and shows the fork in the panel. */
  const start = (parentSessionID = props.sessionId) => {
    const scope = untracked(props.scope);
    if (!scope || untracked(baseReason) !== null) return;
    // Forking this session needs its first response; forking a panel session checks that
    // session's own history below (frame.tsx `newSideChat` checks the target, not the frame's).
    if (parentSessionID === props.sessionId && !hasFirstResponse(untracked(props.messages))) return;
    const parent = props.host.session(parentSessionID);
    if (parent?.time.archived) return;
    if (parentSessionID !== props.sessionId) {
      // A side chat forked from the panel: it too needs a first response.
      const timeline = props.host.openSession(parentSessionID);
      const ready = hasFirstResponse(untracked(timeline.messages));
      timeline.release();
      if (!ready) return;
    }
    void runSessionAction(ref, "Forking Side chat", async () => {
      const id = await props.host.openSideChat({ sessionID: props.sessionId, key: scopeKey(scope) }, parentSessionID);
      openInSidePanel({ scope, target: sideChatTarget(props.hostId, props.sessionId, id) });
      return id;
    });
  };

  // frame.tsx's `session.side-chat` handler: with the panel focused on a session tab (a managed
  // child), that session is forked; with the chat focused, the route session. On a Side chat tab the
  // row is hidden and the action does nothing. The panel's New tab menu starts one from the session.
  cleanup(
    registerAction({
      id: SIDE_CHAT_ACTION,
      // Gated on the fork target's readiness (the palette/shortcut path); the menu shows the
      // route-based reason through `reason` below (new-tab-menu.tsx reads the action's reason,
      // which is this target-aware one — the header button uses the route-based `reason`).
      reason: () => baseReason() ?? (panelTargetReady() ? null : "Available after the first response"),
      run: (context: ActionContext) => {
        const scope = untracked(props.scope);
        if (!scope) return;
        if (context.source === "menu") {
          // The "+" menu forks this session; say so when it cannot yet (the header button is
          // disabled with the same reason, the menu item is not gated on the route session).
          if (!hasFirstResponse(untracked(props.messages))) toast.error("Available after the first response");
          else start();
          return;
        }
        if (untracked(() => sidePanelFocus(scope)) === "chat") return start();
        const panel = untracked(() => sidePanel(scope));
        const target = panel.tabs.find((tab) => tab.id === panel.activeTabId)?.target as
          | Partial<SideChatTarget>
          | Partial<SessionTabTarget>
          | undefined;
        if (target?.kind === SESSION_TAB_KIND && target.sessionID) start(target.sessionID);
      },
    }),
  );

  return { reason, start, shown: () => !props.archived() };
}

/**
 * The header's New Side chat (frame.tsx `headerActions`): a header button like its neighbours (a round island button
 * in the compact header), disabled with its reason as the tooltip.
 */
export function NewSideChatButton(props: { reason: () => string | null; onPress: () => void }) {
  return (
    <IconButton
      icon="chat"
      size="large"
      round={isCompact()}
      accessibilityLabel="New Side chat"
      tooltip={props.reason() ?? "New Side chat"}
      // ToolbarButton's tooltip is `sm` (and so is frame.tsx's `disabledReason`), on the island's large frame too.
      tooltipSize="sm"
      tooltipDelay={TOOLTIP_DELAY.toolbar}
      disabled={props.reason() !== null}
      testID="side-chat-availability"
      onPress={props.onPress}
    />
  );
}

/** The last completed turn's answer in a managed Side chat, for its stream footer. */
export interface ManagedSideChatAnswer {
  answer: string | null;
  question: string;
  /** The native parent the answer goes back to (the fork's owner, or the panel's session). */
  parentSessionID: string;
  parentAvailable: boolean;
  source: string;
}

/**
 * ManagedSideChatActions' answer (side-sessions/managed-actions.tsx): null unless the owner
 * lists this session as a Side chat. The answer is the last assistant item outside the running
 * turn (the snapshot's items plus head, minus the running turn), with the user item before it
 * as its question; null answer until the Side chat has one (the subtitle still shows).
 */
export function managedSideChatAnswer(input: {
  host: HostStore;
  parentSessionID: string;
  sessionId: string;
  snapshot: ChatStreamSnapshot;
}): ManagedSideChatAnswer | null {
  const sideChats = input.host.sideChats(input.parentSessionID);
  if (sideChats.phase !== "ready" || !sideChats.data.sessionIDs.includes(input.sessionId)) return null;
  const session = input.host.session(input.sessionId);
  const nativeParentID = session?.fork?.sessionID ?? input.parentSessionID;
  const parent = input.host.session(nativeParentID);
  const snapshot = input.snapshot;
  const tail = [...snapshot.items, ...snapshot.head].filter(
    (item) => !snapshot.running || item.turnId !== snapshot.turnId,
  );
  const index = tail.findLastIndex((item) => item.kind === "assistant_message");
  const answerItem = index >= 0 ? tail[index] : undefined;
  const questionItem = tail.slice(0, Math.max(index, 0)).findLast((item) => item.kind === "user_message");
  return {
    answer: answerItem?.kind === "assistant_message" ? answerItem.text : null,
    question: questionItem?.kind === "user_message" ? questionItem.text : "",
    parentSessionID: nativeParentID,
    parentAvailable: !!parent && !parent.time.archived,
    source: session?.title ?? SIDE_CHAT_TITLE,
  };
}

/**
 * The managed Side chat footer's actions (side-chat/answer-actions.tsx SideAnswerActions, as
 * the /btw panel's): Send to main chat appends the question and answer to the parent composer's
 * draft; Copy puts the answer on the clipboard. Rendered at the stream's end by SessionView for
 * a panel session with a parent.
 */
export function ManagedSideChatActions(props: {
  host: HostStore;
  hostId: string;
  parentSessionID: string;
  sessionId: string;
  snapshot: () => ChatStreamSnapshot;
}) {
  // Read once per change: the footer's conditions all read it.
  const found = computed(() =>
    managedSideChatAnswer({
      host: props.host,
      parentSessionID: props.parentSessionID,
      sessionId: props.sessionId,
      snapshot: props.snapshot(),
    }),
  );
  const pending = signal(false);
  const error = signal<string | null>(null);
  const act = async (kind: "copy" | "insert") => {
    const current = untracked(found);
    pending.set(true);
    error.set(null);
    try {
      if (!current?.answer) return;
      if (kind === "insert" && !current.parentAvailable) {
        error.set("The main chat is archived or unavailable");
        return;
      }
      if (kind === "copy") await Clipboard.writeText(current.answer);
      else {
        const draft = draftForAttachment(props.hostId, current.parentSessionID);
        const previous = draft.text().trimEnd();
        const text = "From " + current.source + "\n\n" + current.question + "\n\n" + current.answer;
        draft.replaceText(previous ? previous + "\n\n" + text : text);
        toast.show("Added to main chat composer", { variant: "info" });
      }
    } catch (failure) {
      error.set(failure instanceof Error ? failure.message : String(failure));
    } finally {
      pending.set(false);
    }
  };
  return (
    <If when={found()}>
      {() => (
        <View class="px-4" testID="managed-side-chat-actions">
          <View class="border-b border-border px-3 py-1">
            <UiText size="sm" color="foreground-muted" numberOfLines={1}>
              From the last completed turn
            </UiText>
          </View>
          <If when={found()?.answer}>
            {() => (
              <View>
                <View class="flex-row flex-wrap gap-2 py-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending() || !found()?.parentAvailable}
                    onPress={() => void act("insert")}
                    testID="side-send-to-main"
                  >
                    Send to main chat
                  </Button>
                  <Button size="sm" variant="ghost" disabled={pending()} onPress={() => void act("copy")} testID="side-copy">
                    Copy
                  </Button>
                </View>
                <If when={found() && !found()!.parentAvailable}>
                <UiText size="base" color="destructive-text">
                  The main chat is archived or unavailable
                </UiText>
              </If>
              <If when={error()}>
                {(message) => (
                  <UiText size="base" color="destructive-text" role="alert">
                    {message()}
                  </UiText>
                )}
              </If>
              </View>
            )}
          </If>
        </View>
      )}
    </If>
  );
}

