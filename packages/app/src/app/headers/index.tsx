// Screen header pieces.
import { type JSX, Scroll, Text, View } from "nsh";
import { COMPACT_PHONE_HEADER_HEIGHT, HEADER_INNER_HEIGHT, HEADER_INNER_HEIGHT_MOBILE, NARROW_COLUMN_HEADER_TOP_PADDING } from "../constants";
import { focusModeActive, setFocusMode, sidebarOpen, toggleSidebar } from "../layout/panel-state";
import { isCompact, isNative } from "../platform/form-factor";
import { safeInset, safeInsets } from "../platform/safe-area";
import { back } from "../navigation/router";
import { shortcutOf } from "../actions/registry";
import {
  Button,
  cx,
  IconButton,
  IconButtonChromeProvider,
  type IconName,
  type TextRoleProps,
  textRole,
  textSize,
  TOOLTIP_DELAY,
  UiText,
} from "../../ui";
import { weightClass } from "../../ui/design/weights";
import { contentOwnsTopLeft, hasTopLeftWindowControls, headerLeadingInset } from "../window/chrome";
import { ownsWindowChromeCorner, WindowChromeRegion, type WindowChromeCorners } from "../window/region";

export interface ScreenHeaderProps {
  left?: JSX.Element;
  right?: JSX.Element;
  /** Extra classes of the left group (flex-1 row, gap 8). */
  leftClass?: string;
  /** Extra classes of the right group (row, gap 8). */
  rightClass?: string;
  /** No bottom border (the border stays, transparent, so the height does not change). */
  borderless?: boolean;
  testID?: string;
}

/**
 * The header row every screen starts with: `surface0`, a bottom `border`, below the safe area.
 * From 600 pt up it is `HEADER_INNER_HEIGHT` (44) tall with the mockup's 20 pt on the left and 12 on the right; when
 * the screen holds the window's top-left corner (and its `WindowChromeRegion` does) the left is the traffic
 * lights' 78 pt and 12 more, beside the window's sidebar toggle. The row drags the window. Compact: 56 pt, 8 pt
 * sides (and the lights' inset), and `compactHeaderTopPadding` above (8 pt in a narrow Mac column, none on a phone).
 */
export function ScreenHeader(props: ScreenHeaderProps) {
  const holdsTopLeft = ownsWindowChromeCorner("top-left");
  const inset = () => (holdsTopLeft ? headerLeadingInset() : 0);
  const paddingLeft = () => (isCompact() ? 8 + inset() : inset() > 0 ? inset() + 12 : 20);
  return (
    <View
      class="shrink-0 bg-surface0"
      style={{ paddingTop: safeInset("top", isCompact() ? compactHeaderTopPadding() : 0) }}
      testID={props.testID ?? "screen-header"}
    >
      <View
        desktop={{ windowDrag: true }}
        class={cx(
          "relative flex-row items-center justify-between border-b select-none",
          props.borderless ? "border-transparent" : "border-border",
        )}
        style={{
          height: isCompact() ? HEADER_INNER_HEIGHT_MOBILE : HEADER_INNER_HEIGHT,
          paddingLeft: paddingLeft(),
          paddingRight: isCompact() ? 8 : 12,
        }}
      >
        <View class={cx("min-w-0 flex-1 flex-row items-center gap-2", props.leftClass)}>{props.left}</View>
        <View class={cx("shrink-0 flex-row items-center gap-2", props.rightClass)}>{props.right}</View>
      </View>
    </View>
  );
}

/** A shortcut's keys for a tooltip (`["mod", "shift", "f"]`); none for a chord or no shortcut. */
export function tooltipKeys(actionId: string): string[] | undefined {
  const stroke = shortcutOf(actionId)[0];
  return stroke && !stroke.includes(" ") ? stroke.split("+") : undefined;
}

/**
 * WorkspaceFocusModeBar: focus mode hides the workspace header, and this strip keeps the way out and
 * the window's drag area. 44 pt, `surface0`, a bottom border; the traffic lights' inset when it holds
 * the window's top-left corner (WindowChromeSafeArea "inline": the inset alone, no side padding).
 * The strip pads the native top inset itself, as the header it replaces does:
 * on a tablet the status bar takes every touch above the inset.
 */
function FocusModeBar() {
  const holdsTopLeft = ownsWindowChromeCorner("top-left");
  return (
    <View class="shrink-0 bg-surface0" style={{ paddingTop: safeInsets().top }} testID="workspace-focus-mode-bar">
      <View
        desktop={{ windowDrag: true }}
        class="shrink-0 flex-row items-center border-b border-border select-none"
        style={{ height: HEADER_INNER_HEIGHT, paddingLeft: holdsTopLeft ? headerLeadingInset() : 0 }}
      >
        <View class="flex-row items-center self-stretch px-0.5">
          <IconButton
            icon="x"
            size="small"
            accessibilityLabel="Exit focus mode"
            tooltip="Exit focus mode"
            shortcut={tooltipKeys("folder.focus.toggle")}
            tooltipPlacement="bottom"
            tooltipDelay={TOOLTIP_DELAY.toolbar}
            testID="workspace-exit-focus-mode"
            onPress={() => setFocusMode(false)}
          />
        </View>
      </View>
    </View>
  );
}

/**
 * FocusModeHeader: the session and folder screens wrap their header in it. While focus mode is on
 * (`focusModeActive()`: the sidebar and side panel hidden on a session or folder route) it shows the
 * focus mode bar with "Exit focus mode" instead; otherwise its children.
 */
export function FocusModeHeader(props: { children?: JSX.Element }) {
  return (
    <If when={focusModeActive()} else={props.children}>
      <FocusModeBar />
    </If>
  );
}

/** The screen title in a header: the `title` role (`textRole`: base 550 snug on the Mac, lg 550 tight on touch), one line. */
export function ScreenTitle(props: { children?: JSX.Element; testID?: string }) {
  return (
    <UiText {...textRole("title")} class="min-w-0 shrink" numberOfLines={1} testID={props.testID ?? "screen-title"}>
      {props.children}
    </UiText>
  );
}

/** The sidebar's keys as the tooltip shows them (`["ctrl", "b"]`). */
function sidebarToggleKeys(): string[] {
  const stroke = shortcutOf("sidebar.toggle.left")[0];
  return stroke ? stroke.split("+") : [];
}

export interface SidebarToggleButtonProps {
  class?: string;
  testID?: string;
}

/** The `sidebar` toggle (SidebarMenuToggleButton, desktop): flips the sidebar. `foreground-muted`, `foreground` hovered. */
export function SidebarToggleButton(props: SidebarToggleButtonProps) {
  return (
    <IconButton
      icon="sidebar"
      size="large"
      accessibilityLabel={sidebarOpen() ? "Close menu" : "Open menu"}
      expanded={sidebarOpen()}
      tooltip="Toggle sidebar"
      shortcut={sidebarToggleKeys()}
      tooltipPlacement="right"
      class={props.class}
      testID={props.testID ?? "menu-button"}
      onPress={() => toggleSidebar()}
    />
  );
}

/**
 * The compact layout's menu glyph: three 1.5 pt lines, 14 pt
 * wide in a 14 × 10 box, the last 7 pt, rounded, `foreground-secondary` (the mockup's `.tbtn .i`).
 */
function MobileMenuIcon() {
  const line = "h-[1.5px] rounded-(--radius-round) bg-foreground-secondary";
  return (
    <View class="pointer-events-none h-[10px] w-[14px] items-start justify-between">
      <View class={cx(line, "w-[14px]")} />
      <View class={cx(line, "w-[14px]")} />
      <View class={cx(line, "w-[7px]")} />
    </View>
  );
}

/** The compact header's menu button: the hamburger (an island button inside `CompactHeader`), opening the drawer. */
function CompactMenuButton(props: { testID?: string }) {
  return (
    <IconButton
      icon="sidebar"
      accessibilityLabel={sidebarOpen() ? "Close menu" : "Open menu"}
      expanded={sidebarOpen()}
      testID={props.testID ?? "menu-button"}
      onPress={() => toggleSidebar()}
    >
      <MobileMenuIcon />
    </IconButton>
  );
}

/**
 * The X that closes the compact drawer (SidebarCloseButton): the compact header's round icon
 * button, so the drawer's close reads like the header it covers. The sidebar feature puts it at the
 * end of its first row, with `marginRight` 8 + the right inset.
 */
export function SidebarCloseButton(props: { onPress: () => void }) {
  return (
    <IconButtonChromeProvider value="header-island">
      <IconButton
        icon="x"
        accessibilityLabel="Close sidebar"
        style={{ marginRight: safeInset("right", 8) }}
        testID="sidebar-close"
        onPress={props.onPress}
      />
    </IconButtonChromeProvider>
  );
}

/**
 * The header's leading toggle slot (SidebarMenuToggle). Nothing while the sidebar holds the corner;
 * a 28 pt spacer under the window's own toggle while the traffic lights show; the toggle itself in
 * full screen. Nothing in a `WindowChromeRegion` without the top-left corner.
 */
export function SidebarMenuToggle() {
  const holdsTopLeft = ownsWindowChromeCorner("top-left");
  // Compact: always the hamburger, wherever the header is. (A component body runs once: the
  // breakpoint is read in `If`, so crossing 600 pt swaps the branch.)
  return (
    <If when={!isCompact()} else={<CompactMenuButton testID="header-menu-button" />}>
      <If when={holdsTopLeft && contentOwnsTopLeft()}>
        <If
          when={hasTopLeftWindowControls()}
          else={<SidebarToggleButton class="-ml-2" testID="header-menu-button" />}
        >
          <View class="pointer-events-none -ml-2 size-7 shrink-0 items-center justify-center">
            <View class="size-4" />
          </View>
        </If>
      </If>
    </If>
  );
}

export interface MenuHeaderProps {
  title?: string;
  titleTestID?: string;
  rightContent?: JSX.Element;
  borderless?: boolean;
}

export interface CompactHeaderProps {
  /** The leading island: the drawer's menu button, or a back arrow. */
  navigation: "menu" | "back";
  /** The back arrow's action. Default: the route history's back. */
  onBack?: () => void;
  title?: string;
  titleTestID?: string;
  /** A line under the title. */
  subtitle?: JSX.Element;
  /** A placeholder pill instead of the title while it loads. */
  loading?: boolean;
  /** The trailing island: the screen's icon actions (`IconButton`s take the island chrome from the header). */
  actions?: JSX.Element;
  /** Before the title: Trustme's agent icon (empty slot in Hoorse). */
  leading?: JSX.Element;
}

/**
 * The compact layout's header: the navigation button and the screen's actions
 * in islands, the title left-aligned between them, no background of its own. On the phone the row sits right
 * under the safe area (the mockup's `.ph-hd` has no padding; a narrow Mac column adds 8 pt above it): a 52 pt row,
 * 12 pt sides plus the left and right insets (landscape phones). Its icon
 * buttons, the actions' included, take the `header-island` chrome (IconButtonChromeProvider): large
 * and round.
 *
 * On the Mac (a narrow window, or a column narrower than a phone beside the docked side panel) it sits in the
 * window's title bar: `WindowChromeSafeArea placement="inline"`
 * keeps the traffic lights' inset while it holds the top-left corner, `TitlebarDragRegion` drags the window,
 * and the menu island is `SidebarMenuToggle` (the hamburger on compact; on a wide window the spacer under the
 * window's own toggle, or nothing while the docked sidebar holds the corner). iOS and Android have no inset.
 */
export function CompactHeader(props: CompactHeaderProps) {
  const holdsTopLeft = ownsWindowChromeCorner("top-left");
  // The `title` role (the phone's 16 bold, −.01em); over a subtitle, `base` bold so both lines fit.
  const titleText = (): TextRoleProps => (props.subtitle ? { size: "base", weight: "bold" } : textRole("title"));
  // The phone's insets (the mockup's `.ph-hd`) apply on the phone only; a narrow Mac column keeps its own.
  const phone = isNative && isCompact();
  return (
    <IconButtonChromeProvider value="header-island">
      <View
        desktop={{ windowDrag: true }}
        class={cx("relative shrink-0", phone ? "pl-[6px] pr-2" : "px-3")}
        style={{
          paddingTop: safeInset("top", compactHeaderTopPadding()),
          // The traffic lights' inset is 0 on iOS and Android (no window controls), where the safe area applies.
          marginLeft: safeInset("left", holdsTopLeft ? headerLeadingInset() : 0),
          marginRight: safeInset("right"),
        }}
        testID="compact-header"
      >
        <View class={cx("flex-row items-center", phone ? "gap-0.5" : "gap-2")} style={{ height: phone ? COMPACT_PHONE_HEADER_HEIGHT : HEADER_INNER_HEIGHT_MOBILE }}>
          <View class="flex-row items-center">
            <If when={props.navigation === "menu"} else={<CompactBackButton onBack={props.onBack} />}>
              <SidebarMenuToggle />
            </If>
          </View>
          <View class={cx("min-w-0 flex-1 items-stretch", phone && "px-1")}>
            <If
              when={!props.loading}
              else={<View class="h-[22px] w-[140px] max-w-full rounded-(--radius-control) bg-surface3 opacity-25" />}
            >
              <If when={props.leading} else={
                <>
                  <If when={props.title}>
                    <UiText {...titleText()} class="text-left" numberOfLines={1} testID={props.titleTestID ?? "screen-title"}>
                      {props.title}
                    </UiText>
                  </If>
                  {props.subtitle}
                </>
              }>
                <View class="min-w-0 flex-row items-center gap-2">
                  {props.leading}
                  <View class="min-w-0 flex-1">
                    <If when={props.title}>
                      <UiText {...titleText()} class="text-left" numberOfLines={1} testID={props.titleTestID ?? "screen-title"}>
                        {props.title}
                      </UiText>
                    </If>
                    {props.subtitle}
                  </View>
                </View>
              </If>
            </If>
          </View>
          <If when={props.actions}>
            <View class="flex-row items-center">{props.actions}</View>
          </If>
        </View>
      </View>
    </IconButtonChromeProvider>
  );
}

/** CompactHeader's padding above its row, after the safe area: none on the phone, 8 pt in a narrow Mac column. */
export function compactHeaderTopPadding(): number {
  return isNative && isCompact() ? 0 : NARROW_COLUMN_HEADER_TOP_PADDING;
}

/** The compact header's back arrow: an island button. */
function CompactBackButton(props: { onBack?: () => void }) {
  return (
    <IconButton
      icon="arrow-left"
      accessibilityLabel="Back"
      testID="header-back-button"
      onPress={() => (props.onBack ? props.onBack() : back())}
    />
  );
}

/** A header with the sidebar toggle slot and a title; the compact header with the menu button below 600 pt. */
export function MenuHeader(props: MenuHeaderProps) {
  return (
    <If
      when={!isCompact()}
      else={
        <CompactHeader
          navigation="menu"
          title={props.title}
          titleTestID={props.titleTestID}
          actions={props.rightContent}
        />
      }
    >
      <ScreenHeader
        left={
          <>
            <SidebarMenuToggle />
            <If when={props.title}>
              <ScreenTitle testID={props.titleTestID}>{props.title}</ScreenTitle>
            </If>
          </>
        }
        right={props.rightContent}
        borderless={props.borderless}
      />
    </If>
  );
}

export interface BackHeaderProps {
  title?: string;
  rightContent?: JSX.Element;
  /** Default: the route history's back. */
  onBack?: () => void;
}

/** A header with a back arrow (BackHeader); the compact header with its back island below 600 pt. */
export function BackHeader(props: BackHeaderProps) {
  return (
    <If
      when={!isCompact()}
      else={<CompactHeader navigation="back" title={props.title} onBack={props.onBack} actions={props.rightContent} />}
    >
      <ScreenHeader
        left={
          <>
            {/* Back button: padding 8, radius lg, no fill, the arrow at iconSize.lg. */}
            <Button
              variant="bare"
              leftIcon="arrow-left"
              accessibilityLabel="Back"
              testID="back-button"
              onPress={() => (props.onBack ? props.onBack() : back())}
            />
            <If when={props.title}>
              <ScreenTitle>{props.title}</ScreenTitle>
            </If>
          </>
        }
        right={props.rightContent}
      />
    </If>
  );
}

export interface HeaderToggleButtonProps {
  icon: IconName;
  onPress: () => void;
  tooltipLabel: string;
  /** Shortcut keys (`["mod", "l"]`). */
  tooltipKeys?: string[];
  tooltipSide?: "left" | "right" | "top" | "bottom";
  /** Rest before the tooltip shows, ms (`tooltipDelayDuration`; default 0). */
  tooltipDelay?: number;
  accessibilityLabel?: string;
  disabled?: boolean;
  testID?: string;
}

/** A 28 pt header icon toggle with a tooltip (HeaderToggleButton). */
export function HeaderToggleButton(props: HeaderToggleButtonProps) {
  return (
    <IconButton
      icon={props.icon}
      size="large"
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel ?? props.tooltipLabel}
      tooltip={props.tooltipLabel}
      shortcut={props.tooltipKeys}
      tooltipPlacement={props.tooltipSide ?? "bottom"}
      tooltipDelay={props.tooltipDelay}
      testID={props.testID}
      onPress={props.onPress}
    />
  );
}

export interface PageLayoutProps {
  title?: string;
  /** The compact header's back arrow. Default: the route history's back. */
  onBack?: () => void;
  testID?: string;
  titleTestID?: string;
  /** Right of the title. */
  actions?: JSX.Element;
  /**
   * The window corners the page holds (a `WindowChromeRegion` around it). `"top-right"` (or
   * `"none"`) drops the header's traffic lights inset and its sidebar toggle slot: a pane right of
   * one that holds the top-left corner, such as Settings' detail beside the settings sidebar.
   * Default: whatever the region it renders in holds (both corners outside any region).
   */
  corners?: WindowChromeCorners;
  children?: JSX.Element;
}

/**
 * A full-width page with a centered 720 pt column (PageLayout): from 600 pt up a borderless
 * MenuHeader, then the title as a heading (`4xl`, medium) above the content; compact, the title and
 * actions move into a BackHeader. The content keeps clear of the bottom safe area.
 */
export function PageLayout(props: PageLayoutProps) {
  const header = () =>
    isCompact() ? (
      <BackHeader title={props.title} onBack={props.onBack} rightContent={props.actions} />
    ) : (
      <MenuHeader borderless />
    );
  const titleRow = () =>
    !isCompact() && props.title !== undefined ? (
      <View class="mb-6 flex-row items-center justify-between gap-4" testID={props.titleTestID}>
        <Text class={cx("ml-1 text-foreground", weightClass("medium"), textSize["4xl"])} testID="page-title">
          {props.title}
        </Text>
        {props.actions}
      </View>
    ) : null;
  const page = () => (
    <View class="flex-1 bg-surface0">
      {header()}
      <Scroll class="flex-1" style={{ paddingBottom: safeInset("bottom") }} keyboardShouldPersistTaps="handled" testID={props.testID}>
        <View class="w-full max-w-[720px] self-center p-4 pt-6">
          {titleRow()}
          {props.children}
        </View>
      </Scroll>
    </View>
  );
  // "both" holds whatever the region around it holds.
  return <WindowChromeRegion corners={props.corners ?? "both"}>{page()}</WindowChromeRegion>;
}
