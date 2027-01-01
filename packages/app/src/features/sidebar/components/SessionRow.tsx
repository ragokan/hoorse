// A session row: press opens the session; right click and the kebab open the session menu. A session with Work links
// has a third line of their numbers. The sidebar lists
// top-level sessions only: a subagent's status shows on its parent's row.
import { computed, type Edges, signal, View, type ViewRef } from "nsh";
import { isNative, shortcutBadgesVisible, shortcutOf } from "../../../app";
import { WORK_KEY, readWork, type WorkLink } from "@hoorse/protocol/work";
import { describeCompactTimeAgo, folderName, nowMinute, projectIdentityKey, type HostBadgeModel, type SessionInfo, type SessionNode } from "../../../core";
import {
  ContextMenu,
  Icon,
  type IconName,
  Menu,
  MenuItem,
  PRESSABLE_FOCUS_RING,
  STATUS_PRESENTATION,
  StatusBadge,
  UiText,
  cx,
  InlineTextField,
  controlSizing,
  sizedValue,
  sizingClass,
  sizingRadius,
  stepLineHeight,
  slopAtLeast,
  type ControlSizing,
} from "../../../ui";
import { touchLayout } from "../touch";
import { pressSessionRow, releaseSessionRowPress } from "../warm";
import {
  getSidebarRowBackdrop,
  resolveSidebarSessionAccessibilityLabel,
  selectMetaRowItems,
  sessionRowKey,
  type MetaRowItem,
} from "../logic";
import { commitRename, sessionActions, type SessionActions } from "../actions";
import { onRecycle, useSidebar } from "../state";
import { applyPickedProjectImage, applyProjectColor, ProjectColorDialog } from "../../project-colour";
import { dotColor, HostBadge, LEADING_SLOT_CLASS, ProjectStatusIndicator, ROW_GAP_CLASS, ROW_PAD_CLASS, TrailingScrim } from "./marks";
import { SessionHoverCard } from "./SessionHoverCard";
import { refNumber } from "../../work/link-row";

/**
 * The kebab's box (the mockup's `.rmenu`): 20 pt, radius 6, 4 pt past the row's padding on a pointer; 32 pt on touch,
 * centred on the 22 pt title line (-5 top).
 */
const KEBAB_BOX_CLASS = cx(
  "items-center justify-center rounded-(--radius-small) -mr-1",
  sizingClass("size", { touch: 32, pointer: 20 }),
  sizingClass("mt", { touch: -5, pointer: 0 }).replaceAll("mt-[-", "-mt-["),
);

/**
 * The kebab's press slop: 8 on top, bottom and right; 4 on the left, which is the pin's gap, so the kebab's press
 * never reaches into the pin's frame.
 */
export const sidebarKebabHitSlop: Partial<Edges> = { top: 8, bottom: 8, left: 4, right: 8 };

/** The live kebab (workspace menu trigger). */
const KEBAB_CLASS = cx("group ml-0.5 hover:bg-surface2", KEBAB_BOX_CLASS);

/** The kebab's glyph: 14 pt on a pointer, 18 on touch. */
const KEBAB_GLYPH = { touch: 18, pointer: 14 };

/**
 * A row (the mockup's `.srow`, its 7 pt raised for more room between sessions): 11.5 pt above and below the
 * two 21 pt lines (65 pt at 15), 8 pt at the right, radius 9; on touch 10.5 pt around two 22 pt lines (65 pt), 6 pt at
 * the right, radius 12. The badge sits on its left rail. Text, icons and fonts are unchanged: only the padding grows.
 */
const ROW_CLASS = cx(
  "justify-start active:bg-surface2",
  sizingClass("py", { touch: 10.5, pointer: 11.5 }),
  sizingClass("pr", { touch: 6, pointer: 8 }),
  sizingRadius({ touch: "container", pointer: "legacy-9" }),
  ROW_PAD_CLASS,
  PRESSABLE_FOCUS_RING.inside,
);

/** The selected edge's offset: the list's side padding (SessionList's `CONTENT_INSET`) out, to the sidebar's edge. */
const SELECTED_EDGE_CLASS = sizingClass("left", { touch: -10, pointer: -8 }).replaceAll("left-[-", "-left-[");

/**
 * The title and meta lines' height: the base step's line (20 at 14.5, 21 at 15), a point more on touch (22 at 15), so the
 * two lines open up as the text grows. The trailing slot sits on the title line.
 */
function rowLine(): number {
  return stepLineHeight("base") + (controlSizing() === "touch" ? 1 : 0);
}

/** A row's estimated height: its two lines and the row's padding (65 at 15 on a pointer, 65 on touch). */
export function sessionRowHeight(): number {
  return 2 * rowLine() + sizedValue({ touch: 21, pointer: 23 });
}

/** The trailing slot: the age's width at least on a pointer; the kebab's 28 (32 less its 4 pt overhang) on touch. */
const TRAILING_SLOT_CLASS = sizingClass("min-w", { touch: 28, pointer: 18 });

/** An action's first keystroke as Kbd keys (`"mod+shift+a"` → `["mod", "shift", "a"]`). */
export function keysOf(actionId: string): string[] | undefined {
  const first = shortcutOf(actionId)[0];
  return first ? first.split("+") : undefined;
}

/** A link on a row's links line: its kind and ref. */
export interface RowLink {
  ref: string;
  kind: WorkLink["kind"];
}

/** Links the line shows at most; with more, or where they don't all fit, the last place is "+N". */
const LINKS_MAX = 6;
/** Links shown before the line's width and the probe's widths are known. */
const LINKS_FIRST = 3;
const NO_LINKS: readonly RowLink[] = [];
/**
 * Each Work record's links, by the record object. A session that didn't change keeps its record object across list
 * updates, so only the changed session's record is parsed again.
 */
const linksByRecord = new WeakMap<object, readonly RowLink[]>();

/** The session's Work links, in the Work card's order: read from its metadata, which the session list already holds. */
export function sessionRowLinks(session: Pick<SessionInfo, "id" | "metadata">): readonly RowLink[] {
  const record = session.metadata?.[WORK_KEY];
  if (!record || typeof record !== "object") return NO_LINKS;
  let links = linksByRecord.get(record);
  if (!links) {
    const read = readWork(session)?.links ?? [];
    links = read.length ? read.map((link) => ({ ref: link.ref, kind: link.kind })) : NO_LINKS;
    linksByRecord.set(record, links);
  }
  return links;
}

/** Same refs and kinds in the same order: a record change that keeps them leaves the line untouched. */
const sameLinks = (a: readonly RowLink[], b: readonly RowLink[]) =>
  a === b || (a.length === b.length && a.every((link, index) => link.ref === b[index]!.ref && link.kind === b[index]!.kind));

/** A session's row. */
export function SessionRow(props: { node: SessionNode }) {
  const state = useSidebar();
  const node = () => props.node;
  const actions = sessionActions(state, node);
  const hovered = signal(false);
  const contextOpen = signal(false);
  const kebabOpen = signal(false);
  const colourOpen = signal(false);
  const imagePicking = signal(false);
  // The row itself, which takes the keyboard back when a rename ends by Enter or Escape.
  let rowRef: ViewRef | undefined;
  onRecycle(
    () => sessionRowKey(props.node),
    () => {
      hovered.set(false);
      contextOpen.set(false);
      kebabOpen.set(false);
      colourOpen.set(false);
      imagePicking.set(false);
    },
  );

  const id = () => props.node.session.id;
  const rowKey = () => sessionRowKey(props.node);
  const selected = computed(() => state.isSelected(props.node));
  const bucket = computed(() => state.model.bucket(props.node));
  const status = () => STATUS_PRESENTATION[bucket()];
  const project = () => state.projectOf(props.node);
  const directory = () => props.node.session.location.directory;
  const folder = () => project()?.name || folderName(directory());
  const branch = () => state.branch(props.node.serverId, directory(), props.node.session.projectID);
  const title = () => props.node.session.title ?? "Untitled session";
  const links = computed(() => sessionRowLinks(props.node.session), { equals: sameLinks });
  const hostBadge = () => state.hostBadge(props.node);
  // No shortcut badges on iOS and Android (the source shows hints only with a hardware keyboard it can detect).
  const shortcutNumber = computed(() => (!isNative && shortcutBadgesVisible() ? state.shortcutNumber(props.node) : null));
  const editing = () => {
    const rename = state.rename();
    // The rename sheet (touch layouts) edits no row.
    return rename && rename.rowKey === rowKey() && !rename.sheet ? rename : null;
  };
  const showHover = () => hovered() && !contextOpen() && !editing();
  const backdrop = () => getSidebarRowBackdrop({ selected: selected(), isHovered: showHover() });
  // Touch has no hover: the kebab always shows (useSessionRowMenus: `hovered || isTouchPlatform`).
  const showKebab = () => (showHover() || kebabOpen() || touchLayout()) && shortcutNumber() === null && !editing();
  // The selected row shows its kebab at rest (the mockup's `.srow.on .rmenu`), overlaid at the row's right over the
  // age's slot: it only draws, and reserving it nothing in flow, so the selected title keeps its full width.
  // Hovering brings the live one over the same spot.
  const restingKebab = () => selected() && !touchLayout() && !editing();

  // The age shows on every layout, left of the kebab; only hover's trailing scrim is pointer-only (touch has no hover).
  const hasTrailing = () => !touchLayout();

  const accessibilityLabel = () =>
    resolveSidebarSessionAccessibilityLabel({
      title: title(),
      leadingProjectName: folder(),
      hostLabel: hostBadge()?.label ?? null,
      statusLabel: status().label,
    });

  const rowClass = () => cx(ROW_CLASS, selected() ? "bg-surface-sidebar-selected" : showHover() && "bg-surface-sidebar-hover");

  return (
    <View>
      <SessionHoverCard
        node={props.node}
        disabled={contextOpen() || kebabOpen() || !!editing()}
        trigger={
          <View
            class="relative"
            testID={`sidebar-session-cell-${id()}`}
            onMouseEnter={() => {
              if (!contextOpen()) hovered.set(true);
            }}
            onMouseLeave={() => hovered.set(false)}
          >
            <ContextMenu
              testID={`sidebar-session-context-menu-${id()}`}
              closeOnPressOutside={false}
              onOpenChange={(open) => {
                contextOpen.set(open);
                if (open) hovered.set(false);
              }}
              // The context menu offers the folder; the kebab does not.
              items={<SessionMenuItems actions={actions} node={node} selected={selected} withFolder onProjectColour={() => colourOpen.set(true)} />}
            >
              <View
                ref={(node) => {
                  rowRef = node;
                }}
                role="link"
                focusable
                class={rowClass()}
                accessibilityLabel={accessibilityLabel()}
                accessibilityState={{ selected: selected() }}
                testID={`sidebar-session-row-${id()}`}
                onPressDown={() => {
                  // A press that rests starts the session before the tap opens it (warm.ts).
                  if (!editing() && !actions.archived()) pressSessionRow(state.host(props.node), id());
                }}
                onPressUp={releaseSessionRowPress}
                onPress={() => {
                  if (!editing()) actions.open();
                }}
              >
                <View class="relative">
                  <View class={cx("w-full flex-row items-start", ROW_GAP_CLASS)}>
                    <View
                      class={LEADING_SLOT_CLASS}
                      testID={`session-row-status-${id()}`}
                      accessibilityLabel={`Session status: ${status().label}`}
                    >
                      <ProjectStatusIndicator
                        name={folder()}
                        iconDataUri={project()?.iconDataUri ?? null}
                        identityKey={projectIdentityKey(folder())}
                        color={project()?.iconColor}
                        bucket={bucket()}
                        backdrop={backdrop()}
                        loading={actions.rowPending()}
                        testID={`sidebar-row-project-icon-${id()}`}
                      />
                    </View>
                    <View class="min-w-0 flex-1">
                      <View class="flex-row items-start justify-between gap-2">
                        <If
                          when={editing()}
                          else={
                            <UiText
                              size="base"
                              weight="book"
                              color={selected() ? "foreground" : "foreground-unselected"}
                              numberOfLines={1}
                              class="min-w-0 flex-1"
                              style={{ lineHeight: rowLine() }}
                              testID={`sidebar-session-title-${id()}`}
                            >
                              {title()}
                            </UiText>
                          }
                        >
                          {(rename) => (
                            <View class="min-w-0 flex-1" style={{ height: rowLine() }}>
                              <InlineTextField
                                initialValue={rename().initialValue}
                                readOnly={rename().phase === "saving"}
                                placeholder="Untitled session"
                                accessibilityLabel="Session title"
                                testID={`sidebar-session-rename-${id()}`}
                                onCommit={(text, via) => {
                                  // Enter keeps the keyboard on the row; a blur went elsewhere.
                                  if (via === "enter") rowRef?.focus();
                                  commitRename(state, props.node, text);
                                }}
                                onCancel={() => {
                                  rowRef?.focus();
                                  state.setRename(null);
                                }}
                              />
                            </View>
                          )}
                        </If>
                        <View class="shrink-0 flex-row items-start gap-2">
                          <View class={cx("relative shrink-0 flex-row items-start justify-end gap-2", TRAILING_SLOT_CLASS)} style={{ height: rowLine() }}>
                            {/* The age ends the title line on a pointer; on touch it ends the meta line, so the title has the line but the kebab. */}
                            <If when={!touchLayout()}>
                              <View class={cx(shortcutNumber() !== null && "opacity-0")}>
                                <Timestamp node={props.node} />
                              </View>
                            </If>
                            <If when={showKebab() || restingKebab()}>
                              <If when={(showHover() || restingKebab()) && hasTrailing()}>
                                <TrailingScrim backdrop={backdrop()} />
                              </If>
                              <View class="absolute top-0 right-0 flex-row items-center">
                                {/* The resting dots: painted only, over the age's end, until the live kebab replaces them. */}
                                <If when={restingKebab() && !showKebab()}>
                                  <View
                                    class={cx(KEBAB_BOX_CLASS, shortcutNumber() !== null && "opacity-0")}
                                    testID={`sidebar-session-resting-kebab-${id()}`}
                                  >
                                    <Icon name="dots" size={KEBAB_GLYPH.pointer} color="foreground-secondary" />
                                  </View>
                                </If>
                                <If when={showKebab()}>
                                  {/* Phones have no hover: the row's menu is their Pin action, and the slot stays the kebab's (cb7863397c). */}
                                  <If when={actions.canPin() && !touchLayout()}>
                                    <SessionPinButton actions={actions} />
                                  </If>
                                  <Menu
                                    align="end"
                                    minWidth={260}
                                    closeOnPressOutside={false}
                                    onOpenChange={(open) => kebabOpen.set(open)}
                                    sheetTitle="Session actions"
                                    testID={`sidebar-session-menu-${id()}`}
                                    compactMode="sheet"
                                    trigger={
                                      <View
                                        role="button"
                                        hitSlop={sidebarKebabHitSlop}
                                        accessibilityLabel="Session actions"
                                        testID={`sidebar-session-kebab-${id()}`}
                                        class={KEBAB_CLASS}
                                      >
                                        <Icon
                                          name={touchLayout() ? "dots-vertical" : "dots"}
                                          size={sizedValue(KEBAB_GLYPH)}
                                          color={touchLayout() ? "foreground-muted" : "foreground-secondary"}
                                          hoverColor="foreground"
                                        />
                                      </View>
                                    }
                                  >
                                    <SessionMenuItems actions={actions} node={node} selected={selected} onProjectColour={() => colourOpen.set(true)} />
                                  </Menu>
                                </If>
                              </View>
                            </If>
                          </View>
                        </View>
                      </View>
                      <View class="min-w-0 flex-row items-center gap-[5px]" style={{ height: rowLine() }} testID="sidebar-workspace-meta-line">
                        {/* The muted pin, ahead of what the row reports. */}
                        <If when={actions.pinned()}>
                          <View class="shrink-0 items-center justify-center" testID="sidebar-workspace-pinned-indicator" accessibilityLabel="Pinned">
                            <Icon name="pin" size={sizedValue(META_GLYPH)} color="foreground-muted" />
                          </View>
                        </If>
                        <MetaRow branch={branch()} projectName={folder()} hostBadge={hostBadge()} />
                        <View class="ml-auto shrink-0" testID="sidebar-workspace-status-chip">
                          <StatusBadge label={status().label} variant={status().badge} />
                        </View>
                        <If when={touchLayout()}>
                          <View class="shrink-0">
                            <Timestamp node={props.node} />
                          </View>
                        </If>
                      </View>
                      <If when={links().length > 0}>
                        <LinksLine id={id()} links={links()} />
                      </If>
                    </View>
                  </View>
                  <If when={shortcutNumber()}>
                    {(number) => (
                      <View class="absolute top-px right-0" testID={`sidebar-session-shortcut-${id()}`}>
                        <View class="min-w-[18px] h-[18px] px-1 shrink-0 items-center justify-center rounded-(--radius-legacy-2) border border-surface2 bg-surface0">
                          <UiText size="2xs" weight="medium" color="foreground-muted" style={{ lineHeight: 14 }}>
                            {String(number())}
                          </UiText>
                        </View>
                      </View>
                    )}
                  </If>
                </View>
              </View>
            </ContextMenu>
            {/* The selected row's edge: 2.5 pt of the session's status colour at the sidebar's inner edge (the list's inset out), inset 10 pt. */}
            <If when={selected()}>
              <View
                class={cx("absolute top-2.5 bottom-2.5 w-[2.5px] rounded-r-(--radius-legacy-3)", `bg-${dotColor(bucket())}`, SELECTED_EDGE_CLASS)}
                testID={`sidebar-session-selected-edge-${id()}`}
              />
            </If>
          </View>
        }
      />
      <If when={colourOpen()}>
        <ProjectColorDialog
          name={folder()}
          value={project()?.iconColor}
          image={project()?.iconOverride === true}
          onPick={(color) => {
            colourOpen.set(false);
            void applyProjectColor(state.core, folder(), color);
          }}
          onPickImage={() => {
            if (imagePicking()) return;
            imagePicking.set(true);
            void applyPickedProjectImage(state.core, folder()).then((override) => {
              imagePicking.set(false);
              if (override) colourOpen.set(false);
            });
          }}
          pickingImage={imagePicking()}
          onClose={() => colourOpen.set(false)}
        />
      </If>
    </View>
  );
}

/** "now", "5m", "2h": when the session last started work, else last changed (muted, tabular, book like the row's other text; the note size on touch, sm on a pointer). The shared minute clock moves it once a minute, in this binding alone. */
function Timestamp(props: { node: SessionNode }) {
  return (
    <UiText
      size={touchLayout() ? "note" : "sm"}
      weight="book"
      color="foreground-muted"
      numberOfLines={1}
      class="shrink-0"
      style={{ height: rowLine(), lineHeight: rowLine(), fontVariant: ["tabular-nums"] }}
      testID="sidebar-workspace-timestamp"
    >
      {describeCompactTimeAgo(props.node.session.time.busy ?? props.node.session.time.updated, nowMinute()).label}
    </UiText>
  );
}

/** The meta line's glyphs: 12 pt, 13 on touch. */
const META_GLYPH = { touch: 13, pointer: 12 };

/** The line's text widths, from `LinksProbe`: "#0", "#00"… by length, and "+0", "+00"… by length. */
interface LinkTextWidths {
  ref: readonly number[];
  more: readonly number[];
}
const PROBE_REFS = ["#0", "#00", "#000", "#0000", "#00000", "#000000"];
const PROBE_MORE = ["+0", "+00", "+000"];
const linkTextWidths = signal<LinkTextWidths | null>(null);
/** The last links line's width: a row the list mounts while scrolling fits to it before its own layout. */
const linksLineWidth = signal(0);

/** A text's width by its length, from widths measured at lengths 2, 3…; past the longest, each character adds the last step. */
function widthByLength(widths: readonly number[], length: number): number {
  const last = widths.length - 1;
  const index = Math.max(0, length - 2);
  return index <= last ? widths[index]! : widths[last]! + (index - last) * (widths[last]! - widths[last - 1]!);
}

/**
 * How many links the line shows: every link when they fit (six at most); otherwise as many as fit before "+N", at most
 * five, and at least one. A link is its glyph, 4 pt and its number, 8 pt after the link before; "+N" is 8 pt after the last.
 */
export function fitLinks(numbers: readonly string[], width: number, widths: LinkTextWidths | null, glyph: number): number {
  if (!widths || width <= 0) return Math.min(numbers.length, LINKS_FIRST);
  const room = width - 1;
  const linkWidth = (index: number) => (index > 0 ? 8 : 0) + glyph + 4 + widthByLength(widths.ref, numbers[index]!.length);
  let used = 0;
  const ends: number[] = [];
  for (let index = 0; index < Math.min(numbers.length, LINKS_MAX); index++) ends.push((used += linkWidth(index)));
  if (numbers.length <= LINKS_MAX && used <= room) return numbers.length;
  for (let shown = Math.min(ends.length, LINKS_MAX - 1, numbers.length - 1); shown > 1; shown--) {
    if (ends[shown - 1]! + 8 + widthByLength(widths.more, String(numbers.length - shown).length + 1) <= room) return shown;
  }
  return 1;
}

/**
 * Measures the links line's text once for the whole sidebar (and again when the text size changes): 0 is among the widest
 * digits, so a line fitted with these widths never runs past its edge. Hidden, and out of the layout.
 */
export function LinksProbe() {
  const measured = new Map<string, number>();
  const report = (text: string, width: number) => {
    measured.set(text, width);
    if (measured.size < PROBE_REFS.length + PROBE_MORE.length) return;
    linkTextWidths.set({ ref: PROBE_REFS.map((probe) => measured.get(probe)!), more: PROBE_MORE.map((probe) => measured.get(probe)!) });
  };
  return (
    <View class="pointer-events-none absolute left-0 top-0 items-start opacity-0" accessibilityElementsHidden>
      <Each of={[...PROBE_REFS, ...PROBE_MORE]} key={(probe) => probe}>
        {(probe) => (
          <View class="flex-row" onLayout={(e) => report(probe(), e.bounds.size.width)}>
            <UiText size="sm" leading="sm" weight="book" numberOfLines={1}>
              {probe()}
            </UiText>
          </View>
        )}
      </Each>
    </View>
  );
}

/**
 * The third line of a session with Work links: each link's kind glyph and #number, in the Work card's order, as many as
 * fit its width (six at most), then "+N" for the rest. On the meta line's rail, at its size and colour.
 */
function LinksLine(props: { id: string; links: readonly RowLink[] }) {
  const width = signal(0);
  const shown = computed(() =>
    fitLinks(
      props.links.map((link) => refNumber(link.ref)),
      width() || linksLineWidth(),
      linkTextWidths(),
      sizedValue(META_GLYPH),
    ),
  );
  const more = () => props.links.length - shown();
  return (
    <View
      class="min-w-0 flex-row items-center overflow-hidden"
      style={{ height: rowLine() }}
      onLayout={(e) => {
        width.set(e.bounds.size.width);
        linksLineWidth.set(e.bounds.size.width);
      }}
      testID={`sidebar-session-links-${props.id}`}
    >
      {/* No view per link: its glyph and number sit in the line itself, 4 pt apart and 8 pt from the link before. */}
      <Each of={props.links.slice(0, shown())} key={(link) => link.ref}>
        {(link, index) => (
          <>
            <Icon
              name={link().kind === "issue" ? "circle-dot" : "git-pull-request"}
              size={sizedValue(META_GLYPH)}
              color="foreground-muted"
              class={cx("shrink-0", index() > 0 && "ml-2")}
            />
            <UiText size="sm" leading="sm" weight="book" color="foreground-muted" numberOfLines={1} class="ml-1 shrink-0">
              {refNumber(link().ref)}
            </UiText>
          </>
        )}
      </Each>
      <If when={more() > 0}>
        <UiText size="sm" leading="sm" weight="book" color="foreground-muted" class="ml-2 shrink-0">
          {`+${more()}`}
        </UiText>
      </If>
    </View>
  );
}

/** The meta line's items (host, project folder, branch), peers separated by a dot at 60 % (the mockup's `.sep`). */
function MetaRow(props: { branch: string; projectName: string; hostBadge: HostBadgeModel | null }) {
  const items = () =>
    selectMetaRowItems({
      currentBranch: props.branch || null,
      projectName: props.projectName || null,
      hasHostBadge: props.hostBadge !== null,
    });
  return (
    <If when={items().length > 0}>
      <View class="min-w-0 flex-1 flex-row items-center gap-[5px] overflow-hidden" testID="sidebar-workspace-meta-items">
        <Each of={items()} key={(item) => item.kind}>
          {(item, index) => (
            <>
              <If when={index() > 0}>
                <UiText size="sm" leading="sm" weight="book" color="foreground-muted" class="shrink-0" style={{ opacity: 0.6 }}>
                  ·
                </UiText>
              </If>
              <MetaItem item={item()} hostBadge={props.hostBadge} />
            </>
          )}
        </Each>
      </View>
    </If>
  );
}

function MetaItem(props: { item: MetaRowItem; hostBadge: HostBadgeModel | null }) {
  const named = () => (props.item.kind === "host" ? null : props.item);
  return (
    <If when={named()} else={<If when={props.hostBadge}>{(badge) => <HostBadge badge={badge()} />}</If>}>
      {(item) => (
        <View
          class={cx("flex-row items-center gap-1", item().kind === "branch" ? "min-w-0 shrink-0 max-w-[144px]" : "min-w-0 shrink")}
          testID={`sidebar-workspace-${item().kind}`}
        >
          <Icon name={item().kind === "branch" ? "git-branch" : "folder"} size={sizedValue(META_GLYPH)} color="foreground-muted" class="shrink-0" />
          <UiText size="sm" leading="sm" weight="book" color="foreground-muted" numberOfLines={1} class="shrink">
            {item().name}
          </UiText>
        </View>
      )}
    </If>
  );
}

/**
 * The pin's press slop: its vertical sides reach 44 on touch (12 a side on the 20 pt box) and 32 on the pointer (6); sideways
 * it has none, because the kebab sits 4 pt away and the row's title is the row's own press.
 */
export function sidebarPinHitSlop(sizing: ControlSizing = controlSizing()): Partial<Edges> {
  const vertical = slopAtLeast(20, 6, sizing);
  return { top: vertical, bottom: vertical };
}

/**
 * Pin or unpin without opening the menu. It shares the kebab's
 * reveal, so a row's trailing slot keeps its width while hover changes; on touch it is always shown.
 */
function SessionPinButton(props: { actions: SessionActions }) {
  const a = props.actions;
  const hovered = signal(false);
  return (
    <View
      role="button"
      focusable
      accessibilityLabel={a.pinned() ? "Unpin chat" : "Pin chat"}
      // The painted box stays the kebab's 20; the slop lifts its height to the press floor without widening the slot (cb7863397c).
      hitSlop={sidebarPinHitSlop()}
      testID={a.pinned() ? "sidebar-session-unpin" : "sidebar-session-pin"}
      class={cx("size-5 items-center justify-center rounded-(--radius-small) mr-0.5", hovered() && "bg-surface2")}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={a.togglePin}
    >
      <Icon name="pin" size={14} color={hovered() || a.pinned() ? "foreground" : "foreground-muted"} />
    </View>
  );
}

/** The row menu (right click and kebab share it): copy, read, unread, done, rename, project colour, folder, pin, remove worktree, archive. */
function SessionMenuItems(props: {
  actions: SessionActions;
  node: () => SessionNode;
  selected: () => boolean;
  /** Offers Open in file manager: the context menu does, the kebab does not. */
  withFolder?: boolean;
  /** Opens "Project colour…" for the row's project (the dialog lives on SessionRow). */
  onProjectColour: () => void;
}) {
  const a = props.actions;
  const id = () => props.node().session.id;
  const keys = (actionId: string) => (props.selected() ? keysOf(actionId) : undefined);
  /** One menu row: its icon, its test id's `test` part, and the MenuItem props it passes on. */
  const Item = (item: { icon: IconName; test: string; label: string; onSelect: () => void; pending?: boolean; shortcut?: string[]; disabled?: boolean }) => (
    <MenuItem
      label={item.label}
      leading={<Icon name={item.icon} size={14} color="foreground-muted" />}
      pending={item.pending}
      disabled={item.disabled}
      shortcut={item.shortcut}
      testID={`sidebar-workspace-menu-${item.test}-${id()}`}
      onSelect={item.onSelect}
    />
  );
  return (
    <>
      <Item label="Copy session ID" icon="copy" test="copy-id" onSelect={a.copyId} />
      <If when={a.canMarkRead()}>
        <Item label="Mark as read" icon="circle-check" test="mark-as-read" onSelect={a.markRead} />
      </If>
      <If when={a.canMarkUnread()}>
        <Item label="Mark as unread" icon="circle" test="mark-as-unread" onSelect={a.markUnread} />
      </If>
      <If when={a.canMarkDone()}>
        <Item
          label={a.markingDone() ? "Marking as done..." : "Mark as done"}
          icon="circle-check"
          test="mark-as-done"
          pending={a.markingDone()}
          shortcut={keys("session.mark-done")}
          onSelect={a.markDone}
        />
      </If>
      <If when={a.canRename()}>
        <Item label="Rename" icon="pencil" test="rename" onSelect={a.beginRename} />
      </If>
      <Item label="Project colour…" icon="palette" test="project-colour" onSelect={props.onProjectColour} />
      <If when={props.withFolder && a.canOpenFolder()}>
        <Item label="Open in file manager" icon="folder-open" test="open-folder" onSelect={a.openFolder} />
      </If>
      <If when={a.canPin()}>
        <Item
          label={a.pinned() ? "Unpin" : "Pin"}
          icon={a.pinned() ? "pin-off" : "pin"}
          test={a.pinned() ? "unpin" : "pin"}
          pending={a.pinPending()}
          shortcut={keys("session.pin")}
          onSelect={a.togglePin}
        />
      </If>
      <If when={a.canMovePin("above")}>
        <Item label="Move above" icon="arrow-up" test="move-above" onSelect={() => a.movePin("above")} />
      </If>
      <If when={a.canMovePin("below")}>
        <Item label="Move below" icon="arrow-down" test="move-below" onSelect={() => a.movePin("below")} />
      </If>
      <If when={a.canRemoveWorktree()}>
        <Item label="Remove worktree…" icon="git-branch" test="remove-worktree" onSelect={a.removeWorktree} />
      </If>
      <Item
        label={a.archiving() ? "Archiving..." : "Archive"}
        icon="archive"
        test="archive"
        pending={a.archiving()}
        disabled={!a.online()}
        shortcut={keys("session.archive")}
        onSelect={a.archive}
      />
    </>
  );
}
