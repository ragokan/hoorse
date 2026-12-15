// Small marks shared by the sidebar's rows: the project icon with its status badge, the host badge,
// the diff stat and the trailing scrim.
import { View } from "nsh";
import { projectColorName, type HostBadgeModel, type StatusBucket } from "../../../core";
import { formatCompact } from "../../../core/ext/format";
import { projectInitial, type SidebarSurfaceBackdrop } from "../logic";
import {
  cx,
  Icon,
  ProjectIcon,
  sizedValue,
  sizingClass,
  STATUS_PRESENTATION,
  UiText,
} from "../../../ui";

/** The project badge: its icon or generated initial (half the badge tall), 22 pt, 26 on touch. */
const BADGE_SIZE = { touch: 26, pointer: 22 };

/** The badge's width: the rail "Show more" repeats so its label sits under the titles. */
export const LEADING_WIDTH_CLASS = cx("shrink-0", sizingClass("w", BADGE_SIZE));
/** The badge's slot in every session row, one px down from the title line's top. */
export const LEADING_SLOT_CLASS = cx(LEADING_WIDTH_CLASS, "mt-px", sizingClass("h", BADGE_SIZE));
/** A session row's left padding and its gap to the title. */
export const ROW_PAD_CLASS = sizingClass("pl", { touch: 10, pointer: 8 });
export const ROW_GAP_CLASS = sizingClass("gap", { touch: 12, pointer: 10 });

/**
 * The status dot: 9 pt (the drawer's 10, touch-sized) inside a 2 pt ring of the row's backdrop, its outer box 5 pt past
 * the badge's bottom-right corner (the mockup's `.badge .dot`).
 */
const dotStyle = () => {
  const size = sizedValue({ touch: 14, pointer: 13 });
  return { right: -5, bottom: -5, width: size, height: size };
};

/**
 * A session row's badge: the project's icon with its status as a dot at the bottom-right corner, ringed by the row's
 * backdrop: needs input and usage limited orange, failed red, ready to review green, working and waiting cyan, idle
 * yellow, done and unknown dim. No status, no dot.
 */
export function ProjectStatusIndicator(props: {
  name: string;
  iconDataUri: string | null;
  identityKey: string;
  color?: string;
  bucket: StatusBucket | null;
  backdrop: SidebarSurfaceBackdrop;
  loading?: boolean;
  testID?: string;
}) {
  const bucket = () => (props.loading ? "running" : props.bucket);
  const size = () => sizedValue(BADGE_SIZE);
  return (
    <View
      class="relative size-full"
      testID={props.testID ?? (props.bucket ? `project-status-indicator-${props.bucket}` : "project-icon-only")}
    >
      <ProjectIcon
        initial={projectInitial(props.name)}
        identityKey={props.identityKey}
        color={projectColorName(props.color)}
        iconDataUri={props.iconDataUri}
        size={size()}
        textSize={size() / 2}
      />
      <If when={bucket()}>
        {(current) => (
          <View
            accessibilityLabel={STATUS_PRESENTATION[current()].label}
            class={cx("absolute rounded-full border-2", `border-${props.backdrop} bg-${dotColor(current())}`)}
            style={dotStyle()}
            testID="project-status-badge"
          />
        )}
      </If>
    </View>
  );
}

/**
 * A status bucket's colour: its signal, else its glyph's (idle yellow, done and unknown dim). The session row's
 * status dot and its selected edge both take it.
 */
export function dotColor(bucket: StatusBucket) {
  const status = STATUS_PRESENTATION[bucket];
  return status.dot ?? status.glyphColor;
}

/**
 * The host a row lives on: its name, or a 12 pt server glyph when icon-only, in the identity foreground tone
 * (`identityForeground` in 0.8's host-badge.tsx; Settings' preview and the header badge use it too). Yields width first.
 */
export function HostBadge(props: { badge: HostBadgeModel }) {
  const color = () => (props.badge.color === "none" ? "foreground-muted" : (`identity-fg-${props.badge.color}` as const));
  return (
    <View
      class={cx("flex-row items-center", props.badge.showLabel ? "min-w-4 shrink-[10]" : "shrink-0")}
      testID={`host-badge-${props.badge.hostId}`}
      accessibilityLabel={props.badge.label}
    >
      <If when={props.badge.showLabel} else={<Icon name="server" size={12} color={color()} />}>
        <UiText size="sm" leading="sm" weight="book" color={color()} numberOfLines={1}>
          {props.badge.label}
        </UiText>
      </If>
    </View>
  );
}

/** `+12 −3` in the status colours, `meta` (the mockup's counts), at least one 20 pt line tall. */
export function DiffStat(props: { additions: number; deletions: number }) {
  return (
    <View class="min-h-5 shrink-0 flex-row items-center gap-1" testID="sidebar-workspace-diff">
      <UiText size="meta" color="status-success">{`+${formatCompact(props.additions).toLowerCase()}`}</UiText>
      <UiText size="meta" color="status-danger-text">{`−${formatCompact(props.deletions).toLowerCase()}`}</UiText>
    </View>
  );
}

/**
 * The trailing scrim's mask: the fade is only the scrim's left edge (20% of its 48 pt); past it the
 * scrim is solid, so the whole age slot under the resting kebab stays covered (no digit ghosts through).
 */
export const TRAILING_SCRIM_MASK = "linear-gradient(to right, transparent 0%, black 20%, black 100%)";

/**
 * Covers the trailing content under the kebab with the row's backdrop: 48 pt from the right edge,
 * fading in at its left edge only.
 */
export function TrailingScrim(props: { backdrop: SidebarSurfaceBackdrop }) {
  return (
    <View
      class={cx("absolute top-0 bottom-0 right-0", `bg-${props.backdrop}`)}
      style={{ width: 48, maskImage: TRAILING_SCRIM_MASK }}
      testID="sidebar-workspace-trailing-scrim"
    />
  );
}