// The window's layout geometry (window-layout/): the window's bounds, the vertical bar of a window
// beside the system's controls, the bottom bar's clearance and the display's divisions (a foldable's
// hinge). NSH reports divisions (`reservedRegions()`, kind "division"); it has no API for the
// vertical bar or the bottom bar clearance, so those stay at "none" and the safe area's own bottom
// (TODO(nsh): window controls geometry).
import { computed, reservedRegions, View, windowSize } from "nsh";
import { isCompact, isNative } from "./form-factor";
import { safeInsets } from "./safe-area";

interface WindowLayoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowLayout {
  bounds: WindowLayoutRect;
  verticalBarEdge: "none" | "leading" | "trailing";
  verticalBar: WindowLayoutRect | null;
  /** Points from the window's bottom edge to where a bottom bar rests, or null where the system has no bottom bar guide. */
  bottomClearance?: number | null;
  divisions: WindowLayoutRect[];
}

export interface DesktopDivisionLayout {
  sidebarWidth: number;
  gap: number;
  contentWidth: number;
}

/** One book-like partition owns allocation; horizontal folds retain the normal flow. */
export function resolveDesktopDivisionLayout(input: {
  geometry: WindowLayout | null;
  windowWidth: number;
  windowHeight: number;
  leftInset: number;
  rightInset: number;
}): DesktopDivisionLayout | null {
  const { geometry, windowWidth, windowHeight, leftInset, rightInset } = input;
  if (!geometry || Math.abs(geometry.bounds.width - windowWidth) > 0.5 || Math.abs(geometry.bounds.height - windowHeight) > 0.5)
    return null;
  const divisions = geometry.divisions.filter(
    (frame) => frame.width > 0 && frame.height > frame.width && frame.y < windowHeight && frame.y + frame.height > 0,
  );
  if (divisions.length !== 1) return null;
  const division = divisions[0]!;
  const sidebarWidth = division.x - leftInset;
  const contentWidth = windowWidth - rightInset - division.x - division.width;
  if (sidebarWidth <= 0 || contentWidth <= 0) return null;
  return { sidebarWidth, gap: division.width, contentWidth };
}

/** The window's geometry on iOS and Android (`useWindowLayout()`), null elsewhere. Reactive. */
export const windowLayout = computed<WindowLayout | null>((): WindowLayout | null => {
  if (!isNative) return null;
  const size = windowSize();
  return {
    bounds: { x: 0, y: 0, width: size.width, height: size.height },
    verticalBarEdge: "none",
    verticalBar: null,
    bottomClearance: null,
    divisions: reservedRegions()
      .filter((region) => region.kind === "division")
      .map((region) => ({
        x: region.bounds.origin.x,
        y: region.bounds.origin.y,
        width: region.bounds.size.width,
        height: region.bounds.size.height,
      })),
  };
});

/** The book-like split of a folded display the docked sidebar takes (`divisionLayout`), or null. Reactive. */
export const desktopDivisionLayout = computed<DesktopDivisionLayout | null>(() => {
  const size = windowSize();
  const insets = safeInsets();
  return resolveDesktopDivisionLayout({
    geometry: windowLayout(),
    windowWidth: size.width,
    windowHeight: size.height,
    leftInset: insets.left,
    rightInset: insets.right,
  });
});

/**
 * The gap over a fold between the sidebar and the content (WindowLayoutDivisionGap): `surface-sidebar`
 * with a right `border`, as wide as the division, plus the sidebar's width while the sidebar is hidden.
 */
export function WindowLayoutDivisionGap(props: { sidebarVisible: boolean }) {
  return (
    <If when={isCompact() ? null : desktopDivisionLayout()}>
      {(layout) => (
        <View
          class="shrink-0 border-r border-border bg-surface-sidebar"
          style={{ width: layout().gap + (props.sidebarVisible ? 0 : layout().sidebarWidth) }}
          testID="window-division-gap"
        />
      )}
    </If>
  );
}