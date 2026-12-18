import { type Accessor, type JSX, resource, signal, View, type ViewRef } from "nsh";
import { trustme } from "#trustme";
import {
  CompactHeader,
  FocusModeHeader,
  isCompact,
  isNative,
  panelState,
  ScreenHeader,
  ScreenTitle,
  setFocusMode,
  SidebarMenuToggle,
  SessionChatHeaderSlot,
  SidePanelToggle,
  type SidePanelScope,
  householdChrome,
  WorkspaceHeaderEditorSlot,
  WorkspaceHeaderLeadingSlot,
} from "../../app";
import { hostBadges, type HostStore, type SessionInfo, useCore } from "../../core";
import { CountBadge, cx, Icon, IconButton, Menu, MenuItem, MenuSeparator, Pressable, toast, TooltipContent, UiText } from "../../ui";
import { HostBadge } from "../hosts";
import { copyToClipboard } from "../timeline/markdown/copy";
import type { WorkPlacement } from "../work";

/**
 * The Work shell state SessionScreen derives for the header: the header's Work button (desktop and
 * tablet), the phone toggle's count, and the compact menu's Work item.
 */
export interface WorkHeaderChrome {
  /** Open needs of the session that block the agent (a pending question, form, permission or error). */
  count: () => number;
  hasContent: () => boolean;
  placement: () => WorkPlacement;
  /** The card is on screen: the column, the open popover, or the Work tab of a showing panel. */
  visible: () => boolean;
  /** A press of the header's Work button: select the tab, toggle the column, or open the popover. */
  press: () => void;
  /** The compact menu's Work item: open the side panel sheet on the Work tab. */
  openTab: () => void;
  /** The Work button's view, the popover's anchor. */
  anchor: (node: ViewRef | null) => void;
}

/**
 * The header's Work button: 28 pt (the existing header button frame), radius 8, the widget glyph; a
 * pressed fill (`surface2` + foreground glyph) while the card is on screen; the accent count while
 * it is not and the count is above zero. Its frame is the popover's anchor.
 */
export function WorkHeaderButton(props: { work: WorkHeaderChrome }): JSX.Element {
  const pressed = () => props.work.visible();
  const badge = () => (pressed() ? 0 : props.work.count());
  return (
    <View ref={(node) => props.work.anchor(node)} class="relative items-center justify-center" testID="header-work-anchor">
      <Pressable
        role="button"
        accessibilityLabel="Work"
        tooltip={<TooltipContent label="Work" placement="bottom" offset={8} delay={0} labelSize="base" />}
        testID="header-work-button"
        class={cx(
          "size-7 shrink-0 items-center justify-center rounded-(--radius-control) hover:bg-interaction-highlight active:bg-interaction-highlight focus-visible:outline-2 focus-visible:outline-accent-bright focus-visible:-outline-offset-2",
          pressed() && "bg-surface2",
        )}
        onPress={() => props.work.press()}
      >
        <Icon name="work" size={16} color={pressed() ? "foreground" : "foreground-muted"} hoverColor="foreground" testID="header-work-button-icon" />
      </Pressable>
      <If when={badge()}>{(count) => <CountBadge count={count} testID="header-work-badge" />}</If>
    </View>
  );
}

/** Trustme's agent title hook, read once at module load (null in Hoorse and the beta). */
const trustmeSessionTitle = trustme?.sessionTitle ?? null;

/**
 * `supportsStreamTopOverlay` in the compact layout: on iOS and Android the compact
 * header floats over the chat behind a fade, and the transcript starts under it and scrolls beneath it.
 */
export function compactHeaderFloats(): boolean {
  return isNative && isCompact();
}

/** `FADE_OVERHANG`: how far the floating header's fade runs past its bottom edge. */
export const FLOATING_HEADER_FADE_OVERHANG = 40;

/**
 * The floating header's fade (`EdgeFade edge="top" backdrop="surface0"`): solid under the header, so its
 * title and icons keep their contrast, then dissolving over the 40 pt past it. Unmeasured, it stays opaque.
 */
export function FloatingHeaderFade(props: { headerHeight: number }) {
  return (
    <View class="pointer-events-none absolute inset-0" accessibilityElementsHidden testID="floating-header-fade">
      <View class="bg-surface0" style={{ height: props.headerHeight > 0 ? props.headerHeight : FLOATING_HEADER_FADE_OVERHANG }} />
      <If when={props.headerHeight > 0}>
        <View class="bg-linear-to-b from-surface0 to-transparent" style={{ height: FLOATING_HEADER_FADE_OVERHANG }} />
      </If>
    </View>
  );
}

/** `COMPACT_CONTENT_WIDTH`: a column narrower than a phone takes the compact header (AdaptiveWorkspaceChrome). */
const COMPACT_CONTENT_WIDTH = 500;

/** `subtitle`: the folder's name; an archived session's own directory still names where it ran. */
export function sessionSubtitle(info: SessionInfo | undefined, folder: string | null | undefined): string {
  const directory = folder ?? (info?.time.archived ? info.location.directory : undefined);
  return directory?.replace(/\/+$/, "").split("/").at(-1) ?? "";
}

function copy(value: string, label: string) {
  void copyToClipboard(value)
    .then(() => toast.copied(label))
    .catch(() => toast.error("Copy failed"));
}

export interface WorkspaceHeaderMenuProps {
  /** The host the folder is on (the branch read). */
  hostId: string;
  /** The folder "Copy folder path" copies; the item is disabled without one. */
  directory: () => string | null | undefined;
  /** The copied toasts' labels: "path" and "branch name" on a session, "Folder path" and "Branch name" on a folder. */
  pathLabel: string;
  branchLabel: string;
  /** The session's copy items (`statusTarget`), after a separator; none on the folder screen. */
  session?: { hostId: string; sessionId: string };
  /** Compact: "Archive", after a separator, while the session can be archived (frame.tsx `canArchive`). */
  onArchive?: () => void;
  /** The archive is running ("Archiving..."). */
  archiving?: boolean;
  /** Compact: the Work item at the top of the sheet (the count and opening the side panel on Work). */
  work?: { count: () => number; hasContent: () => boolean; open: () => void };
}

/**
 * `useVcsInfo`: the folder's current branch from OpenCode's native `vcs.get`
 * (`host.git.info`), read while the host is connected; null until it answers, when it fails (`retry: false`) and
 * outside a repository. The session's menu also wants a git provider; the folder screen's takes any current branch.
 * Reactive.
 */
function folderBranch(hostId: string, directory: Accessor<string | null | undefined>, gitOnly: boolean): Accessor<string | null> {
  const core = useCore();
  // The answer carries its folder: another folder shows nothing until its own answer arrives; a reconnect keeps it.
  const read = resource(
    () => {
      const host = core.host(hostId);
      const dir = directory();
      if (host?.connected() && dir) return { host, dir };
    },
    async (target, { signal }) => {
      const info = await target.host.git.info(target.dir, signal);
      return { dir: target.dir, branch: gitOnly && info.provider !== "git" ? null : (info.branch.current ?? null) };
    },
  );
  return () => {
    const answer = read();
    return answer && answer.dir === directory() ? answer.branch : null;
  };
}

/**
 * `WorkspaceHeaderMenu`: copy the folder path, the branch name in a folder with a current branch and, on a
 * session, the session ID. Wide layouts open it as a dropdown (`WorkspaceHeaderMenuDesktop`); compact ones as a
 * sheet titled "Agent actions" (`WorkspaceHeaderMenuMobile`), which also ends focus mode (it hides the agent list
 * there too) and archives the session. The compact trigger is a round island button (`header-island` chrome).
 */
export function WorkspaceHeaderMenu(props: WorkspaceHeaderMenuProps) {
  const open = signal(false);
  const branch = folderBranch(props.hostId, props.directory, props.session !== undefined);
  return (
    <Menu
      open={open()}
      onOpenChange={(next) => open.set(next)}
      trigger={
        <IconButton
          icon="dots"
          size="large"
          round={isCompact()}
          active={open()}
          // The mockup's `.ibtn` (the compact header's island: `.tbtn`): brighter on hover; the fill shows the open state.
          accessibilityLabel="Agent actions"
          testID="workspace-header-menu-trigger"
        />
      }
      align="start"
      minWidth={isCompact() ? undefined : 220}
      width={isCompact() ? 220 : undefined}
      // `WorkspaceHeaderMenuMobile`'s sheet title; the wide menu (`WorkspaceHeaderMenuDesktop`) has none.
      sheetTitle={isCompact() ? "Agent actions" : undefined}
      testID="workspace-header-menu"
      compactMode="sheet"
    >
      <If when={isCompact() && props.work && props.work.hasContent()}>
        <MenuItem
          label="Work"
          leading={<Icon name="work" size={16} color="foreground-muted" testID="workspace-header-work-icon" />}
          trailing={
            <View class="flex-row items-center gap-1.5">
              <If when={(props.work?.count() ?? 0) > 0}>
                <UiText
                  control
                  size="xs"
                  leading="tight-xs"
                  weight="bold"
                  color="status-pill-neutral"
                  numberOfLines={1}
                  style={{ fontVariant: ["tabular-nums" as const] }}
                  testID="workspace-header-work-count"
                >
                  {`${props.work?.count() ?? 0} need you`}
                </UiText>
              </If>
              <Icon name="chevron-right" size={16} color="foreground-muted" testID="workspace-header-work-chevron" />
            </View>
          }
          testID="workspace-header-work"
          onSelect={() => props.work?.open()}
        />
      </If>
      <If when={isCompact() && panelState().focusModeEnabled}>
        <MenuItem label="Exit focus mode" testID="workspace-header-exit-focus-mode" onSelect={() => setFocusMode(false)} />
      </If>
      <If when={isCompact() && props.work && props.work.hasContent()}>
        <MenuSeparator />
      </If>
      <MenuItem
        label="Copy folder path"
        leading={<Icon name="folder" size={16} color="foreground-muted" testID="workspace-header-copy-path-folder-icon" />}
        disabled={!props.directory()}
        testID="workspace-header-copy-path"
        onSelect={() => {
          const directory = props.directory();
          if (directory) copy(directory, props.pathLabel);
        }}
      />
      <If when={branch()}>
        {(name) => (
          <MenuItem
            label="Copy branch name"
            leading={<Icon name="git-branch" size={16} color="foreground-muted" testID="workspace-header-copy-branch-name-git-branch-icon" />}
            testID="workspace-header-copy-branch-name"
            onSelect={() => copy(name(), props.branchLabel)}
          />
        )}
      </If>
      <If when={props.session}>
        {(session) => (
          <>
            <MenuSeparator />
            <MenuItem
              label="Copy session ID"
              leading={<Icon name="hash" size={16} color="foreground-muted" testID="workspace-header-copy-session-id-hash-icon" />}
              testID={`agent-copy-session-id-${session().hostId}:${session().sessionId}`}
              onSelect={() => copy(session().sessionId, "session ID")}
            />
          </>
        )}
      </If>
      <If when={isCompact() ? props.onArchive : undefined}>
        {(archive) => (
          <>
            <MenuSeparator />
            <MenuItem
              label={props.archiving ? "Archiving..." : "Archive"}
              icon="archive"
              destructive
              pending={props.archiving}
              disabled={props.archiving}
              testID="workspace-header-archive-session"
              onSelect={() => archive()()}
            />
          </>
        )}
      </If>
    </Menu>
  );
}

/**
 * `WorkspaceHeaderProjectRow`: which machine the workspace runs on, then the project, in that order. Compact
 * gets both on their own line under the title (the sidebar that carries the host badge is closed), following
 * the host's own badge setting; a project name that only repeats the title is dropped on wide layouts, where the
 * two sit side by side, and kept on compact. The project is `sm` on compact, `base` from 600 pt.
 */
export function WorkspaceHeaderProjectRow(props: { subtitle: string; distinct: boolean; hostId: string | null }) {
  const core = useCore();
  const badge = () => (isCompact() && props.hostId ? (hostBadges(core.hosts(), true).get(props.hostId) ?? null) : null);
  // No folder yet (still loading) names nothing, and leaves no "·" dangling after the badge.
  const showProject = () => (props.distinct || isCompact()) && props.subtitle.length > 0;
  return (
    <If when={showProject() || badge()}>
      <View class="min-w-0 shrink flex-row items-center gap-1.5" testID="workspace-header-project-row">
        <If when={badge()}>
          {(value) => <HostBadge hostId={value().hostId} label={value().label} color={value().color} showLabel={value().showLabel} />}
        </If>
        <If when={showProject() && badge()}>
          <UiText size="sm" weight="book" color="foreground-muted" class="shrink-0">
            ·
          </UiText>
        </If>
        <If when={showProject()}>
          <UiText size={isCompact() ? "sm" : "base"} weight="book" color="foreground-muted" class="min-w-0 shrink" numberOfLines={1} testID="workspace-header-subtitle">
            {props.subtitle}
          </UiText>
        </If>
      </View>
    </If>
  );
}

export interface WorkspaceHeaderProps {
  testID?: string;
  /** The host the workspace runs on: the compact project row's host badge. */
  hostId: string | null;
  title: string;
  /** Before the title: the agent icon in Trustme builds. */
  leading?: JSX.Element;
  /** The folder's name, shown after the title when it says something else. */
  subtitle: string;
  /** A skeleton in place of the title and menu. */
  loading?: boolean;
  menu?: JSX.Element;
  /** The folder the header is for (the side panel's scope); no editor or panel actions without one. */
  scope: SidePanelScope | null;
  /** The session on screen; null on the folder screen. */
  session: { hostId: string; sessionId: string } | null;
  /** Before the side panel toggle (`panelActions`): a session's New Side chat. */
  panelActions?: JSX.Element;
  /** The session's Work shell state: the header's Work button (desktop/tablet), the phone toggle's count and the compact menu's Work item. */
  work?: WorkHeaderChrome;
}

/**
 * The workspace header the session and folder screens share (`WorkspaceChatColumn`). In the compact layout it is
 * the compact header (`WorkspaceCompactHeader`); otherwise `WorkspaceDesktopHeader` inside the shell's
 * `FocusModeHeader` (while focus mode is on, the focus mode bar shows in its place). A column narrower than a
 * phone (the side panel docked beside it, on an iPad or the Mac) takes the compact header too
 * (`AdaptiveWorkspaceChrome`); on the Mac, `CompactHeader` keeps the traffic lights' room when the column has that corner.
 */
export function WorkspaceHeader(props: WorkspaceHeaderProps) {
  const columnWidth = signal(0);
  const narrowColumn = () => columnWidth() > 0 && columnWidth() < COMPACT_CONTENT_WIDTH;
  return (
    <If when={!isCompact()} else={<CompactWorkspaceHeader {...props} />}>
      <FocusModeHeader>
        <View
          onLayout={(event) => {
            const width = event.bounds.size.width;
            if (width > 0) columnWidth.set(width);
          }}
        >
          <If when={narrowColumn()} else={<DesktopHeader {...props} />}>
            <CompactWorkspaceHeader {...props} />
          </If>
        </View>
      </FocusModeHeader>
    </If>
  );
}

/**
 * `CompactWorkspaceHeader`: the compact header with the drawer's menu button, the title and the project row under
 * it, and the workspace menu and the panel actions (New Side chat, the side panel toggle) in the trailing island.
 */
function CompactWorkspaceHeader(props: WorkspaceHeaderProps) {
  const distinct = () => props.subtitle.trim().toLowerCase() !== props.title.trim().toLowerCase();
  return (
    <View testID={props.testID}>
      <CompactHeader
        navigation="menu"
        title={props.title}
        leading={props.leading}
        titleTestID="workspace-header-title"
        subtitle={<WorkspaceHeaderProjectRow subtitle={props.subtitle} distinct={distinct()} hostId={props.hostId} />}
        loading={props.loading}
        actions={
          <>
            {props.menu}
            {/* frame.tsx `styles.actions`: row, gap 4. On the phone the 44 pt buttons abut: the mockup's 42 pt buttons have a 2 pt gap. */}
            <View class={compactHeaderFloats() ? "flex-row items-center" : "flex-row items-center gap-1"}>
              {props.panelActions}
              {/* The compact header is the phone's; a narrow Mac column keeps the Work button beside the toggle. Trustme's
                  household chrome has no coding tools, so neither shows there. */}
              <If when={householdChrome().codingTools && !isCompact() && props.work && props.work.placement() !== "none" && props.work.placement() !== "phone"}>
                <WorkHeaderButton work={props.work!} />
              </If>
              <If when={householdChrome().codingTools ? props.scope : null}>{(scope) => <SidePanelToggle scope={scope()} count={props.work?.count} />}</If>
            </View>
          </>
        }
      />
    </View>
  );
}

/**
 * `WorkspaceDesktopHeader`: the sidebar toggle, the title bar (title, project row, menu) and, on the right, the
 * editor button and the panel actions (New Side chat, the side panel toggle).
 */
function DesktopHeader(props: WorkspaceHeaderProps) {
  const distinct = () => props.subtitle.trim().toLowerCase() !== props.title.trim().toLowerCase();
  return (
    <ScreenHeader
      testID={props.testID}
      left={
        <>
          <SidebarMenuToggle />
          <View class="min-w-0 flex-1 shrink flex-row items-center gap-2">
            <If
              when={!props.loading}
              else={
                <View class="min-w-0 shrink overflow-hidden">
                  <View class="h-[22px] w-[220px] max-w-full rounded-(--radius-control) bg-surface3 opacity-25" testID="workspace-header-skeleton" />
                </View>
              }
            >
              <View class="min-w-0 shrink flex-row items-center justify-start gap-2 overflow-hidden">
                <If when={props.leading}>
                  <View class="mr-1.5 shrink-0">{props.leading}</View>
                </If>
                <ScreenTitle testID="workspace-header-title">{props.title}</ScreenTitle>
                <WorkspaceHeaderProjectRow subtitle={props.subtitle} distinct={distinct()} hostId={props.hostId} />
              </View>
              <View class="flex-row items-center gap-2">{props.menu}</View>
            </If>
          </View>
        </>
      }
      right={
        <View class="flex-row items-center gap-2">
          <If when={props.scope}>
            {(scope) => (
              <>
                <WorkspaceHeaderEditorSlot.Outlet scope={scope()} session={props.session} />
                <If when={householdChrome().codingTools}>
                  {() => (
                    <>
                      {/* The mockup's `.vr`: a 1 × 16 hairline before the panel actions (12 pt each side of it). */}
                      <View class="mx-1 h-4 w-px bg-border-accent" />
                      {props.panelActions}
                      <If when={props.work}>
                        {(work) => (
                          <If when={work().placement() !== "none" && work().placement() !== "phone"}>
                            <WorkHeaderButton work={work()} />
                          </If>
                        )}
                      </If>
                      <SidePanelToggle scope={scope()} />
                    </>
                  )}
                </If>
              </>
            )}
          </If>
        </View>
      }
    />
  );
}

export interface SessionHeaderProps {
  host: HostStore;
  hostId: string;
  sessionId: string;
  info: () => SessionInfo | undefined;
  /** The session's live folder (the side panel's scope), when it has one. */
  scope: () => SidePanelScope | null;
  /** The session record is still on its way (a skeleton title); false once a read failed. */
  loading: () => boolean;
  /** frame.tsx `headerActions`: New Side chat. */
  panelActions?: JSX.Element;
  /** The compact menu's Archive (frame.tsx `archive` while `canArchive`). */
  onArchive?: () => void;
  /** The archive is running. */
  archiving?: () => boolean;
  /** The session's Work shell state (main session route only). */
  work?: WorkHeaderChrome;
}

/** The session's header: the household chat header when a build registers one (SessionChatHeaderSlot), else the workspace header. */
export function SessionHeader(props: SessionHeaderProps) {
  return (
    <If when={SessionChatHeaderSlot.current()} else={<WorkspaceSessionHeader {...props} />}>
      {() => (
        <SessionChatHeaderSlot.Outlet
          host={props.host}
          hostId={props.hostId}
          sessionId={props.sessionId}
          info={props.info}
          scope={props.scope}
          loading={props.loading}
        />
      )}
    </If>
  );
}

/** `WorkspaceHeader` over the session's header model. */
function WorkspaceSessionHeader(props: SessionHeaderProps) {
  const session = { hostId: props.hostId, sessionId: props.sessionId };
  const directory = props.scope()?.folder ?? props.info()?.location.directory;
  return (
    <WorkspaceHeader
      testID="session-header"
      hostId={props.hostId}
      title={trustmeSessionTitle?.(props.hostId, directory, props.sessionId) ?? (props.info()?.title || "Session")}
      leading={
        WorkspaceHeaderLeadingSlot.current() ? (
          <WorkspaceHeaderLeadingSlot.Outlet hostId={props.hostId} directory={directory} scope={props.scope()} />
        ) : undefined
      }
      subtitle={sessionSubtitle(props.info(), props.scope()?.folder)}
      loading={props.loading()}
      scope={props.scope()}
      session={session}
      panelActions={props.panelActions}
      work={props.work}
      menu={
        // `LoadingSession`: no menu until the session is known.
        <If when={props.info()}>
          <WorkspaceHeaderMenu
            hostId={props.hostId}
            directory={() => props.scope()?.folder ?? props.info()?.location.directory}
            pathLabel="path"
            branchLabel="branch name"
            session={session}
            onArchive={props.onArchive}
            archiving={props.archiving?.()}
            work={props.work ? { count: props.work.count, hasContent: props.work.hasContent, open: props.work.openTab } : undefined}
          />
        </If>
      }
    />
  );
}